import * as k8s from '@pulumi/kubernetes';
import { EG_API_GROUP } from '../common/k8s/gateway/consts/API.ts';
import { CAN_RUN_ON_SPOT } from '../common/k8s/tolerations.ts';
import { RUN_ON_SPOT, purposeAffinity } from '../common/k8s/affinities.ts';
import { cfg, clusterName } from '../common/k8s/coreRef.ts';
import { ENVOY_GATEWAY_VERSION, GATEWAY_API_VERSION } from './versions.ts';
import { GATEWAY_CLASS_ENVOY } from '../constants/internal.ts';
import { failIfGatewayApiTooOld } from './gatewayApiVersion.ts';

// Helm never upgrades a chart's crds/, so the Gateway API CRDs do not move when
// the controller does. Check before deploying rather than discovering it as a
// release that times out while the new controller crash-loops on a missing kind.
await failIfGatewayApiTooOld(GATEWAY_API_VERSION, ENVOY_GATEWAY_VERSION);

// ── Namespace ─────────────────────────────────────────────────────────────────

/** Dedicated namespace for the EG controller and the managed Envoy proxy fleet. */
export const ns = new k8s.core.v1.Namespace('envoy-gateway-system', {
  metadata: { name: 'envoy-gateway-system' },
});

// ── CRDs ──────────────────────────────────────────────────────────────────────
//
// Upstream ships the CRDs in the main chart's crds/ directory, which Helm
// installs once on first install and never touches again. Every controller
// upgrade then runs against whatever CRD bundle the cluster was built with, and
// fails on whichever kind or field the new version expects: 1.8 crash-looped on
// a missing ListenerSet, then rejected ClientTrafficPolicy's clientValidation
// .mode as "not declared in schema". Both surfaced far from their cause.
//
// So the CRDs get their own chart, where they are templates rather than crds/
// and therefore do upgrade. This is a helm.v4.Chart rather than a Release
// because Pulumi applies each resource itself, which lets patchForce adopt the
// CRDs already on these clusters; a Release would refuse them for want of Helm
// ownership metadata.
export const crds = new k8s.helm.v4.Chart(
  'gateway-crds',
  {
    chart: 'oci://docker.io/envoyproxy/gateway-crds-helm',
    version: ENVOY_GATEWAY_VERSION,
    namespace: ns.metadata.name,
    values: {
      crds: {
        // Superset of standard: adds TCPRoute, UDPRoute, BackendTLSPolicy,
        // ListenerSet.
        gatewayAPI: { enabled: true, channel: 'experimental' },
        // EnvoyProxy, ClientTrafficPolicy, BackendTrafficPolicy,
        // EnvoyPatchPolicy, SecurityPolicy, …
        envoyGateway: { enabled: true },
      },
    },
  },
  {
    transforms: [
      (args) => ({
        props: {
          ...args.props,
          metadata: {
            ...args.props.metadata,
            annotations: {
              ...args.props.metadata?.annotations,
              // These CRDs predate this chart on every existing cluster, applied
              // by the main chart's crds/ or by hand, so another field manager
              // owns fields this one sets.
              'pulumi.com/patchForce': 'true',
            },
          },
        },
        opts: {
          ...args.opts,
          // Deleting a CRD deletes every custom resource of that kind. Tearing
          // down this stack must not be able to take every Gateway, HTTPRoute
          // and policy on the cluster with it.
          retainOnDelete: true,
        },
      }),
    ],
  },
);

// ── Helm release ──────────────────────────────────────────────────────────────
//
// Envoy Gateway is distributed as an OCI helm chart.
//   Chart:  oci://docker.io/envoyproxy/gateway-helm
//   Docs:   https://gateway.envoyproxy.io/docs/install/install-helm/
//   Values: https://github.com/envoyproxy/gateway/tree/main/charts/gateway-helm
//
// skipCrds is TRUE: the CRDs are the `gateway-crds` chart above, so that they
// upgrade with the version rather than being frozen at first install.
//
// index.ts also skips the standalone gatewayApi.ts kustomize install when
// envoyGatewayEnabled=true, to avoid a third manager for the same CRDs.
// See: https://gateway.envoyproxy.io/docs/install/install-helm/#installing-crds-separately

export const release = new k8s.helm.v3.Release(
  'envoy-gateway',
  {
    chart: 'oci://docker.io/envoyproxy/gateway-helm',
    version: ENVOY_GATEWAY_VERSION,
    namespace: ns.metadata.name,
    skipCrds: true,
    values: {
      // ── Controller deployment ─────────────────────────────────────────────
      deployment: {
        replicas: 2,
        pod: {
          tolerations: [CAN_RUN_ON_SPOT],
          affinity: {
            nodeAffinity: {
              preferredDuringSchedulingIgnoredDuringExecution: [
                { weight: 1, preference: RUN_ON_SPOT },
              ],
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [{ matchExpressions: [purposeAffinity('ingress')] }],
              },
            },
          },
          // Allow rolling updates to land on existing AZ nodes ([2,2] is fine),
          // while still guaranteeing spread across at least 2 AZs at steady state.
          topologySpreadConstraints: [
            {
              maxSkew: 1,
              minDomains: 2,
              topologyKey: 'topology.kubernetes.io/zone',
              whenUnsatisfiable: 'DoNotSchedule',
              labelSelector: {
                matchExpressions: [
                  { key: 'app.kubernetes.io/name', operator: 'In', values: ['envoy-gateway'] },
                ],
              },
            },
          ],
        },
        envoyGateway: {
          resources: {
            requests: { cpu: '100m', memory: '256Mi' },
            limits: { memory: '512Mi' },
          },
        },
      },

      // ── Controller PodDisruptionBudget ────────────────────────────────────
      podDisruptionBudget: { minAvailable: 1 },

      // ── Controller configuration ──────────────────────────────────────────
      // Full schema: https://gateway.envoyproxy.io/docs/api/extension_types/#envoygateway
      config: {
        envoyGateway: {
          gateway: {
            // Must match controllerName in the GatewayClass below.
            controllerName: 'gateway.envoyproxy.io/gatewayclass-controller',
          },
          logging: {
            level: { default: 'info' },
          },
          provider: {
            type: 'Kubernetes',
            kubernetes: {
              // Leader election is enabled by default; explicitly keep it on.
              leaderElection: { disable: false },
            },
          },
        },
      },
    },
  },
  // The controller reconciles the kinds these CRDs define, and refuses to start
  // if one is missing, so they go in first.
  { deleteBeforeReplace: true, dependsOn: [crds] },
);

// Envoy Gateway builds the shared Service from one listener per port: the first
// listener on port 443 across every merged Gateway, oldest Gateway first. It adds
// the UDP port for HTTP/3 only if that listener has HTTP/3. A Gateway that requests
// client certificates cannot (Envoy does not validate them over QUIC), and when it
// is the oldest, the Service has no UDP port although Envoy listens for QUIC on
// 10443. Setting `envoyServiceHttp3Patch` writes the Service's ports out in full.
// The list must therefore name every listener port of the cluster's Gateways.
const envoyServiceHttp3Patch = cfg.getBoolean('envoyServiceHttp3Patch') ?? false;
const envoyServicePorts = [
  { name: 'https-443', protocol: 'TCP', port: 443, targetPort: 10443 },
  { name: 'http-80', protocol: 'TCP', port: 80, targetPort: 10080 },
  { name: 'https-443-h3', protocol: 'UDP', port: 443, targetPort: 10443 },
];

export const envoyProxy = new k8s.apiextensions.CustomResource(
  'envoy-proxy',
  {
    apiVersion: 'gateway.envoyproxy.io/v1alpha1',
    kind: 'EnvoyProxy',
    metadata: {
      namespace: ns.metadata.name,
    },
    spec: {
      mergeGateways: true,
      ipFamily: 'IPv6',
      provider: {
        type: 'Kubernetes',
        kubernetes: {
          envoyDeployment: {
            replicas: 2,
            strategy: {
              type: 'RollingUpdate',
              rollingUpdate: { maxUnavailable: 1, maxSurge: 1 },
            },
            pod: {
              labels: { 'bes.gateway.role': 'proxy' },
              tolerations: [CAN_RUN_ON_SPOT],
              affinity: {
                nodeAffinity: {
                  preferredDuringSchedulingIgnoredDuringExecution: [
                    { weight: 1, preference: RUN_ON_SPOT },
                  ],
                  requiredDuringSchedulingIgnoredDuringExecution: {
                    nodeSelectorTerms: [{ matchExpressions: [purposeAffinity('ingress')] }],
                  },
                },
              },
              // Allow rolling updates to land on existing AZ nodes ([2,2] is fine),
              // while still guaranteeing spread across at least 2 AZs at steady state.
              topologySpreadConstraints: [
                {
                  maxSkew: 1,
                  minDomains: 2,
                  topologyKey: 'topology.kubernetes.io/zone',
                  whenUnsatisfiable: 'DoNotSchedule',
                  labelSelector: {
                    matchExpressions: [
                      { key: 'bes.gateway.role', operator: 'In', values: ['proxy'] },
                    ],
                  },
                },
              ],
            },
            container: {
              resources: {
                requests: { cpu: '100m', memory: '512Mi' },
                limits: { memory: '1Gi' },
              },
            },
          },

          envoyPDB: { minAvailable: 1 },

          envoyService: {
            type: 'LoadBalancer',
            loadBalancerClass: 'service.k8s.aws/nlb',
            annotations: {
              'service.beta.kubernetes.io/aws-load-balancer-nlb-target-type': 'ip',
              'service.beta.kubernetes.io/aws-load-balancer-ip-address-type': 'dualstack',
              'service.beta.kubernetes.io/aws-load-balancer-scheme': 'internet-facing',

              'service.beta.kubernetes.io/aws-load-balancer-enable-prefix-for-ipv6-source-nat':
                'on', // enable UDP
              // Create a TCP_UDP listener so the NLB forwards both TCP (HTTPS/HTTP2) and
              // UDP (QUIC/HTTP3) traffic to the same Envoy target group on port 10443.
              // Without this the LBC silently ignores the UDP service port and only
              // creates a TCP listener. Requires LBC >= v2.13.0.
              'service.beta.kubernetes.io/aws-load-balancer-enable-tcp-udp-listener': 'true',
              // Preserves IPv6 clients' addresses only: IPv4 clients reach these IPv6
              // targets as the NLB's address (spec: K8SING#envoy-proxy).
              'service.beta.kubernetes.io/aws-load-balancer-target-group-attributes':
                'preserve_client_ip.enabled=true',
              'service.beta.kubernetes.io/aws-load-balancer-attributes':
                'deletion_protection.enabled=true',
              'service.beta.kubernetes.io/aws-load-balancer-additional-resource-tags':
                clusterName.apply((name) =>
                  [
                    `Cluster=k8s-${name}`,
                    `EKSCluster=${name}`,
                    `Purpose=k8s-ingress`,
                    `k8s:cluster-name=${name}`,
                  ].join(','),
                ),
            },
            externalTrafficPolicy: 'Cluster',
            patch: {
              // Replaces `ports` wholesale when set, hence a JSON merge: a strategic
              // merge keys a Service's ports on the number alone, so UDP 443 would
              // overwrite TCP 443.
              type: 'JSONMerge',
              value: {
                spec: {
                  ipFamilyPolicy: 'SingleStack',
                  ipFamilies: ['IPv6'],
                  ...(envoyServiceHttp3Patch ? { ports: envoyServicePorts } : {}),
                },
              },
            },
          },
        },
      },
    },
  },
  { dependsOn: [release] },
);

// ── Admission policy ──────────────────────────────────────────────────────────
//
// With mergeGateways=true, all gateways share a single Envoy deployment and
// Service. Envoy Gateway only adds the UDP port (needed for QUIC/HTTP3) to the
// Service when the first listener on port 443 has http3 enabled (see
// `envoyServiceHttp3Patch` above). A ClientTrafficPolicy without http3 on a
// Gateway that comes first would silently break HTTP/3 for every gateway.
//
// This ValidatingAdmissionPolicy (CEL, GA since k8s 1.28) rejects any
// ClientTrafficPolicy that is missing spec.http3 at create/update time, turning
// that silent runtime failure into a loud deploy-time error.

const http3Policy = new k8s.apiextensions.CustomResource('envoy-gateway-require-http3-policy', {
  apiVersion: 'admissionregistration.k8s.io/v1',
  kind: 'ValidatingAdmissionPolicy',
  metadata: {
    name: 'require-http3-clienttrafficpolicy.gateway.envoyproxy.io',
  },
  spec: {
    failurePolicy: 'Fail',
    matchConstraints: {
      resourceRules: [
        {
          apiGroups: [EG_API_GROUP],
          apiVersions: ['*'],
          operations: ['CREATE', 'UPDATE'],
          resources: ['clienttrafficpolicies'],
        },
      ],
    },
    validations: [
      {
        expression: 'has(object.spec.http3)',
        message:
          'ClientTrafficPolicy must set spec.http3 — Envoy Gateway only adds a UDP port to the ' +
          'shared Service when the first listener on port 443 has HTTP/3, and without the ' +
          'port HTTP/3 silently breaks for every gateway in the cluster.',
      },
      {
        // spec: K8SING#envoy-proxy
        expression:
          '!has(object.spec.enableProxyProtocol) || object.spec.enableProxyProtocol == false',
        message:
          'ClientTrafficPolicy must not set spec.enableProxyProtocol — the proxy_protocol ' +
          'listener filter is TCP-only and Envoy rejects any QUIC listener that has it attached, ' +
          'breaking HTTP/3. Client IP is preserved at the IP layer via preserve_client_ip.enabled ' +
          'on the NLB target group instead.',
      },
    ],
  },
});

new k8s.apiextensions.CustomResource(
  'envoy-gateway-require-http3-policy-binding',
  {
    apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingAdmissionPolicyBinding',
    metadata: {
      name: 'require-http3-clienttrafficpolicy.gateway.envoyproxy.io',
    },
    spec: {
      policyName: http3Policy.metadata.name,
      validationActions: ['Deny'],
    },
  },
  { dependsOn: [http3Policy] },
);

export const gatewayClass = new k8s.apiextensions.CustomResource('envoy-gateway-class', {
  apiVersion: 'gateway.networking.k8s.io/v1',
  kind: 'GatewayClass',
  metadata: { name: GATEWAY_CLASS_ENVOY },
  spec: {
    controllerName: 'gateway.envoyproxy.io/gatewayclass-controller',
    parametersRef: {
      group: 'gateway.envoyproxy.io',
      kind: 'EnvoyProxy',
      name: envoyProxy.metadata.name,
      namespace: ns.metadata.name,
    },
  },
});
