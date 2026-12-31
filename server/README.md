# Grace — Blood Server

Native HTTP/1.1 + JSON API server written in **Blood** (no C server framework, no runtime dependencies beyond libc). It serves the built React UI and exposes the API in [`../API.md`](../API.md).

## Files

| File | Purpose |
| --- | --- |
| `package.blood` | Blood package manifest (`server`, entry `server.main`) |
| `main.blood` | Environment config, state loading, listener entry point |
| `http.blood` | Non-blocking poll-loop HTTP/1.1 parser, connection state machine, response writer |
| `routes.blood` | Auth, devices, pairing, frames, input queue, admin, agent endpoints, static UI |
| `model.blood` | State types, JSON persistence, Argon2id password hashing, token hashing, validation, rate limiter |
| `server_tests.blood` | Unit / handler tests (`blood test`) |
| `build/grace-server` | Built native binary (Linux x86-64, links only libc) |

## Run locally

```sh
# from the workspace root (grace/)
GRACE_DATA_DIR=./dev-data GRACE_UI_DIR=./ui/dist GRACE_PORT=8787 ./server/build/grace-server
# open http://127.0.0.1:8787
```

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `GRACE_PORT` (or `PORT`) | `8787` | TCP listen port on `0.0.0.0` |
| `GRACE_DATA_DIR` | `data` | Directory for `state.json` (atomic writes, hashes only) |
| `GRACE_UI_DIR` | `ui/dist` | Built React UI directory |
| `GRACE_COOKIE_SECURE` | unset | `1`/`true` forces `Secure` cookies; also auto-set when `X-Forwarded-Proto: https` is present |
| `GRACE_ALLOWED_ORIGINS` | empty | Comma-separated exact origins allowed on mutating browser requests when an `Origin` header is present |

## Build & test

```sh
cd server
blood check
blood test
blood build server.main --dev -o build/grace-server        # fast local build
# Production build:
blood build server.main --release -o build/grace-server
```

End-to-end HTTP + security tests live in [`../tests/e2e.py`](../tests/e2e.py):

```sh
python3 ../tests/e2e.py build/grace-server
```

## Security model (implemented)

- **Passwords**: Argon2id (`m=19456 KiB, t=2, p=1`) with a 16-byte random salt per password, fixed-time verification; minimum 12 chars / 3 character classes; max 256 bytes; never logged or returned.
- **Sessions**: 32 random bytes (64 hex chars), only SHA-256 hash stored in state; HttpOnly, SameSite=Strict cookie, `Secure` behind HTTPS; 12 h absolute and 30 min idle expiry; session rotated on login; CSRF token (24 random bytes per session) required on every browser mutation. The CSRF token is stored alongside the hashed session record (it is useless without the HttpOnly session cookie).
- **Single login**: the first account bootstraps the only administrator (Argon2id password); all later registration returns `403 registration_closed`, invites return `403 single_user`. Sessions use HttpOnly/SameSite=Strict cookies with hashed tokens and per-session CSRF tokens.
- **Rate limits / DoS controls**: 5 failed logins per username / 15 min → 429; all Argon2 work (login, register, password change, including dummy work for unknown users) shares a global budget of 30 operations/min → 429; login rejects malformed usernames before hashing; 30 failed device pairings / 5 min → 429, but valid one-time pairing codes are never locked out by failed guesses; 64 paired devices max.
- **Device tokens**: 32 random bytes, shown once at pairing, stored only as SHA-256 hash; pairing codes are 40-bit random, single-use, 5 min TTL.
- **Transport / browser hardening**: JSON POST endpoints require `Content-Type: application/json` (blocks form-based login CSRF); CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cache-Control: no-store` on API responses; no CORS headers; path traversal and `..` rejected on static files; duplicate or non-numeric `Content-Length` rejected, chunked bodies refused; bounded headers (16 KiB), bodies (64 KiB API / 2 MiB frames), 64 events/request, 256-event device queues, 128 connections, 15 s idle timeout and 30 s absolute per-request/connection deadline; `204` responses omit `Content-Length`.
- **State**: `state.json` never contains raw passwords, session tokens, device tokens, invite or pairing codes (only Argon2id hashes, SHA-256 token/code hashes, and per-session CSRF tokens). Writes use an atomic 0600 temp file + durable rename (`std.sys.AtomicFile...`), so the state file is owner-only on Unix. Keep `GRACE_DATA_DIR` on a private volume/directory. If a write fails, the server logs a warning to stderr; provision writable persistent storage.
- **Known limits**: the server is single-threaded (one event loop; Argon2 blocks briefly), has no per-source-IP limiter (global/per-account budgets are used), and `save_state` reports persistence failures only on stderr rather than rolling back the in-memory mutation. It is designed to sit behind an HTTPS reverse proxy on a trusted LAN/server.
- **Honest caveat**: Blood's `std.crypto` (including Argon2id/SHA-256) is marked pre-alpha and unaudited by the Blood project. The design avoids custom cryptographic constructions, but for high-assurance production you may want an audited FFI crypto library once available.
