# Y4: ECDSA P-384 for TLS keys

## Kubernetes

- [x] Renderer snapshots show `cert-manager.io/private-key-size: "384"` on every Gateway (verifies spec: K8SING)
- [ ] After a deploy, the Certificate generated for a Tamanu Gateway has `spec.privateKey.size: 384` and is re-issued Ready (verifies spec: K8SING)
- [ ] The served leaf of a Canopy, Pollen and DHIS2 hostname has a P-384 key (verifies spec: K8SING)
- [ ] Canopy's `ca-root` secret holds a P-384 key, and devices still reach tamanu-meta through the nginx ingress

## Linux servers

- [ ] `/etc/caddy/config/issuer` carries `key_type p384` after a `caddy` tag run, and Caddy restarts cleanly (verifies spec: LNXTLS)
- [ ] A certificate Caddy renews after the change has a P-384 key, by DNS-01 and by HTTP-01 (verifies spec: LNXTLS)

## AWS

- [ ] `pulumi preview` on a stack with a `ValidCertificate` replaces the ACM certificate with an `EC_secp384r1` one, created before the old one is deleted
- [ ] A CloudFront redirect site or bucket website serves the new certificate after `up`
