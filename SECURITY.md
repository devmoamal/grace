# Security Policy

## Supported Versions

Only the latest tagged release receives security fixes.

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.

Report privately via GitHub Security Advisories ("Report a vulnerability" on the
repository Security tab) or contact the maintainer directly. Include:

- affected version / commit,
- a description of the issue and impact,
- reproduction steps or a proof of concept,
- any suggested remediation.

You can expect an acknowledgement within a few days. Please allow time for a fix
and coordinated disclosure before publishing details.

## Scope notes

- Grace is designed to be exposed behind an HTTPS reverse proxy (Traefik, Nginx,
  Caddy, Cloudflare Tunnel). Set `GRACE_COOKIE_SECURE=1` if your proxy does not
  send `X-Forwarded-Proto: https`, and configure `GRACE_ALLOWED_ORIGINS`.
- The desktop agent speaks plain `http://` and must be pointed at the server's
  internal address; terminate TLS at the proxy.
- Blood's built-in `std.crypto` (Argon2id / SHA-256) is marked pre-alpha and
  unaudited upstream. Review this before relying on it in high-assurance
  environments.
- The macOS and Windows desktop shims are compiled in GitHub Actions on macOS 15
  arm64 and Windows Server 2022; interactive permissions/injection behavior still
  needs manual validation on real machines before production use.
