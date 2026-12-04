import * as k8s from '@pulumi/kubernetes';
import { CAN_RUN_ON_SPOT } from '../common/k8s/tolerations.ts';
import { RUN_ON_SPOT } from '../common/k8s/affinities.ts';
import { clusterName } from '../common/k8s/coreRef.ts';
import { NGINXINGRESS_VERSION } from './versions.ts';

const ns = new k8s.core.v1.Namespace('ingress-system', {
  metadata: {
    name: 'ingress-system',
  },
});

new k8s.helm.v3.Release(
  'nginx-ingress',
  {
    timeout: 900,
    chart: 'ingress-nginx',
    version: NGINXINGRESS_VERSION,
    repositoryOpts: {
      repo: 'https://kubernetes.github.io/ingress-nginx',
    },
    namespace: ns.metadata.name,
    values: {
      controller: {
        replicaCount: 2,
        tolerations: [CAN_RUN_ON_SPOT],
        affinity: {
          nodeAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              {
                weight: 1,
                preference: RUN_ON_SPOT,
              },
            ],
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: 'bes.node.purpose', operator: 'In', values: ['ingress'] },
                  ],
                },
              ],
            },
          },
        },
        config: {
          'allow-snippet-annotations': 'false',
          'enable-brotli': 'true',
          'enable-real-ip': 'true',
          'proxy-body-size': '50m',
          'proxy-real-ip-cidr': '0.0.0.0/0,::/0',
          // Take the client IP from the NLB's PROXY header. Forwarded headers
          // would make nginx believe a client-supplied X-Forwarded-For instead;
          // set explicitly so a value set out of band is overwritten.
          // plan: docs/plans/canopy-envoy-migration.md#migration-rules
          'use-forwarded-headers': 'false',
          'use-http2': 'true',
          'use-proxy-protocol': 'true',
        },
        topologySpreadConstraints: [
          {
            maxSkew: 1,
            minDomains: 2,
            topologyKey: 'topology.kubernetes.io/zone',
            whenUnsatisfiable: 'DoNotSchedule',
            labelSelector: {
              matchExpressions: [
                { key: 'app.kubernetes.io/name', operator: 'In', values: ['ingress-nginx'] },
              ],
            },
          },
        ],
        publishService: { enabled: true },
        admissionWebhooks: {
          certManager: {
            enabled: true,
          },
        },
        service: {
          annotations: {
            'service.beta.kubernetes.io/aws-load-balancer-type': 'external',
            'service.beta.kubernetes.io/aws-load-balancer-nlb-target-type': 'ip',
            'service.beta.kubernetes.io/aws-load-balancer-ip-address-type': 'dualstack',
            'service.beta.kubernetes.io/aws-load-balancer-scheme': 'internet-facing',
            // Zone 2a's NAT subnet is a /28 shared with the Envoy NLB, an ingress node
            // and the NAT gateway. ELB wants 8 free addresses there for any SetSubnets
            // call, and with nginx's node in it only 7 are free, so the load balancer
            // controller could not update the Envoy NLB. Leaving that zone frees one.
            // Remove once ingress-nginx is retired.
            'service.beta.kubernetes.io/aws-load-balancer-subnets':
              'core-network-nat-b,core-network-nat-c',
            'service.beta.kubernetes.io/aws-load-balancer-proxy-protocol': '*',
            'service.beta.kubernetes.io/aws-load-balancer-target-group-attributes':
              'preserve_client_ip.enabled=true',
            // Off ahead of retiring ingress-nginx: the load balancer controller cannot
            // delete a protected NLB, and the Service would be stuck terminating.
            'service.beta.kubernetes.io/aws-load-balancer-attributes':
              'deletion_protection.enabled=false',
            'service.beta.kubernetes.io/aws-load-balancer-additional-resource-tags':
              clusterName.apply((clusterName) =>
                Object.entries({
                  Cluster: `k8s-${clusterName}`,
                  EKSCluster: clusterName,
                  Purpose: 'k8s-ingress',
                  'k8s:cluster-name': clusterName,
                })
                  .map(([k, v]) => `${k}=${v}`)
                  .join(','),
              ),
          },
          ipFamilyPolicy: 'SingleStack',
          ipFamilies: ['IPv6'],
        },
      },
    },
  },
  { deleteBeforeReplace: true },
);
