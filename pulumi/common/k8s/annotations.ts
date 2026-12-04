export function metricsScrape(port: number = 9090, path: string = '/metrics', slow: boolean = false) {
  return {
    'prometheus.io/scrape': 'true',
    'prometheus.io/path': path,
    'prometheus.io/port': port.toString(),
    'prometheus.io/scrape-slow': slow.toString(),
  };
}

/** cert-manager annotations requesting a Let's Encrypt certificate for a Gateway or Ingress. */
export function letsencryptCertificate() {
  // spec: K8SING#certificates
  return {
    'cert-manager.io/cluster-issuer': 'letsencrypt',
    'cert-manager.io/private-key-algorithm': 'ECDSA',
    'cert-manager.io/private-key-size': '384',
  };
}
