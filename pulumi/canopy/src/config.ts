import { getStack } from '@pulumi/pulumi';
import { billingTags } from '../../common/billing.ts';
import { cfg } from '../../common/k8s/coreRef.ts';
import type { Architecture } from '../../common/k8s/affinities.ts';
import { truncateDomainIfNeeded } from '../../common/dns.ts';

// Kept as `tamanu-meta-<stack>` even though the project is now `canopy`: this
// string is the live k8s namespace (and derived tailscale/service hostnames),
// so changing it would recreate the whole control plane. Renaming the project
// is a Pulumi/CrossStack-ref concern only; the in-cluster identity is pinned.
// spec: K8SCNP#instance
export const normalizedStack = `tamanu-meta-${getStack()}`
  .toLowerCase()
  .replace(/[^a-z0-9-]+/g, '-')
  .replace(/-+$/, '')
  .slice(0, 63) // 63 is the max length of a k8s namespace
  .replace(/^-+|-+$/g, '');

// spec: K8SCNP#public-hostnames
export const domains: string[] = cfg.getObject('domains') ?? [
  truncateDomainIfNeeded(normalizedStack.replace(/^tamanu-/, ''), 'cd.tamanu.app'),
];

/**
 * Alias prefix for a name that always addresses the Gateway. It stayed after the
 * move from ingress-nginx, as a way to reach Envoy regardless of what the bare
 * domains resolve to.
 */
export const gatewayAlias = (domain: string) => `gw.${domain}`;

/**
 * Listeners the Gateway terminates TLS for.
 *
 * Names are derived from the bare domain rather than the hostname served, so the
 * alias listeners keep the names they were deployed under: renaming a listener
 * removes and re-adds it, for no gain.
 */
export const gatewayListeners: Array<{ name: string; hostname: string }> = [
  ...domains.map((domain) => ({ name: `${domain}-public`, hostname: gatewayAlias(domain) })),
  ...domains.map((domain) => ({ name: `${domain}-primary`, hostname: domain })),
];

/** Maximum request body size (spec: K8SING#envoy-proxy). */
export const maxRequestBody = '50Mi';

/**
 * Request timeout. Envoy's own route default is 15s, which is far shorter than
 * this workload needs.
 */
export const requestTimeout = '60s';

export const dbStorage = cfg.get('dbStorage') ?? '10Gi';
export const dbInstances = cfg.getNumber('dbInstances') ?? 2;
export const dbMemoryRequest = cfg.get('dbMemoryRequest') ?? '8Gi';

/**
 * How long Barman keeps base backups and the WAL behind them.
 *
 * Longer than the demo clusters' week: this is the control plane's own database,
 * and the window has to cover a problem noticed late rather than a bad deploy
 * noticed immediately.
 */
export const backupRetentionDays = cfg.getNumber('backupRetentionDays') ?? 30;
export const replicas = cfg.getNumber('replicas') ?? 2;

export const architecture: Architecture = cfg.get('architecture') ?? 'arm64';
if (!['amd64', 'arm64'].includes(architecture)) {
  throw new Error(`Invalid architecture: ${architecture}`);
}

export const dbExpose = cfg.getBoolean('dbExpose') ?? false;
export const publicServerVersionsSecret = cfg.requireSecret('publicServerVersionsSecret');

// spec: CTLS#certificate-authority-account
// spec: CTLS#staging-and-production
/**
 * Canopy's account at the certificate authority: a PKCS#8 PEM private key.
 *
 * The account is found-or-created from the key at every start, so this is the
 * whole of it and there is no state written back. Optional: without it the
 * domains pod still publishes addresses and issues nothing, which is how a
 * deployment that has zones but no authority is configured.
 */
export const acmeAccountKey = cfg.getSecret('acmeAccountKey');

/** Authority directory URL. Canopy defaults to Let's Encrypt production. */
export const acmeDirectory = cfg.get('acmeDirectory');

/** Contact URI (`mailto:…`) the authority can reach an operator at. */
export const acmeContact = cfg.get('acmeContact');

// spec: K8SCNP#workloads
/**
 * Where the slacker delivers notifications. Without `slackerOpenUrl` the stack
 * runs no slacker at all, so a test instance never posts to the channels the
 * production one notifies; with it, the close and self-alert URLs are required.
 */
export const slacker = cfg.get('slackerOpenUrl')
  ? {
      openUrl: cfg.require('slackerOpenUrl'),
      closeUrl: cfg.require('slackerCloseUrl'),
      selfAlertUrl: cfg.require('slackerSelfAlertUrl'),
      // Optional: canopy suspends on windows whether or not it can announce them.
      maintenanceDeclaredUrl: cfg.get('slackerMaintenanceDeclaredUrl'),
      maintenanceEndedUrl: cfg.get('slackerMaintenanceEndedUrl'),
    }
  : undefined;

// spec: K8SCNP#workloads
/**
 * The model provider the AI worker triages vulnerabilities with. Without
 * `openrouterModel` the stack runs no AI worker at all, so a test instance makes
 * no calls to a provider and every vulnerability stays open for an operator; with
 * it, the key is required, because a worker holding a model and no key would only
 * idle.
 *
 * `openrouterModel` is an OpenRouter model id. The worker asks for structured
 * output and falls back to JSON in the reply where the model refuses it, so
 * prefer a model that supports `response_format`. The key should carry a spend
 * limit set at OpenRouter.
 */
export const ai = cfg.get('openrouterModel')
  ? {
      model: cfg.require('openrouterModel'),
      apiKey: cfg.requireSecret('openrouterApiKey'),
      // Optional: the worker defaults to OpenRouter's own endpoint.
      baseUrl: cfg.get('openrouterBaseUrl'),
    }
  : undefined;

/**
 * Read access to the contents of the repositories Canopy reads from GitHub: the
 * Ansible catalogue in infra, and the lockfiles of each repository it tracks for
 * vulnerabilities. Optional: without it only public repositories can be read.
 */
export const githubToken = cfg.getSecret('githubToken');

export const tailscaleClientId = cfg.require('tailscaleClientId');
export const tailscaleClientSecret = cfg.requireSecret('tailscaleClientSecret');
export const tailscaleHostname = cfg.require('tailscaleHostname');

export const deployment = cfg.get('deployment') ?? 'canopy';
export const stage = cfg.get('stage') ?? 'prod';
export const costLabels = billingTags({
  product: 'tamanu',
  stage,
  deployment,
});
