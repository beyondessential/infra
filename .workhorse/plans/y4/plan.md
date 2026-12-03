# Y4: ECDSA P-384 for TLS keys

Let's Encrypt recommends that clients request 384-bit ECDSA certificates by default ([Let's Encrypt, 3 December 2026](https://letsencrypt.org/2026/12/03/crypto-algorithms)).
Every ECDSA key this repo generates for a certificate moves to P-384.

## Decisions

- Spec homes: K8SING (Certificates) for cert-manager's `letsencrypt` certificates, LNXTLS (Caddy issuer) for Caddy on Linux servers.
- The ACM default in `ValidCertificate` moves to `EC_secp384r1`. CloudFront and load balancers accept it. No spec covers ACM certificates, so the code is the only record.
- Canopy's self-signed root CA (`pulumi/canopy/src/ca.ts`) moves to 384 too. Nothing verifies against it: ingress-nginx needs a CA named to request a client certificate.
- Certificates Canopy issues to Linux servers through the bestool certificate endpoint are handled in the Canopy repo.
- RSA is unaffected: no Let's Encrypt certificate here uses RSA, and the HNC webhook's internal certificate is left as it is.

## Rollout

- cert-manager (1.20, rotation policy `Always`) re-issues each certificate on the deploy that changes its key size. A re-issue for the same names counts as a renewal for Let's Encrypt rate limits.
- Caddy applies the new key type at each certificate's next renewal.
- Pulumi replaces each ACM certificate, creating the new one before deleting the old. The DNS validation record is unchanged.

## Checklist

- [ ] `tamanu/on-k8s/renderer/src/gateway.rs`: add `cert-manager.io/private-key-size: "384"`, cite `spec: K8SING#certificates`, update snapshots
- [x] `pulumi/canopy/src/servers.ts` (Gateway and ingress), `pulumi/pollen/src/ingress.ts`, `pulumi/tamanu/dhis2/src/servers.ts`: same annotation, through a shared `letsencryptCertificate()` in `pulumi/common/k8s/annotations.ts`
- [x] `pulumi/canopy/src/ca.ts`: `size: 384`
- [x] `pulumi/common/ValidCertificate.ts`: default `EC_secp384r1`
- [x] `ansible/roles/caddy/templates/issuer.j2`: global `key_type p384`, cite `spec: LNXTLS#caddy-issuer`
- [x] `node scripts/check-spec-links.mjs`
