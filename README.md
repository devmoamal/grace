# Grace

[![CI](https://github.com/devmoamal/grace/actions/workflows/ci.yml/badge.svg)](https://github.com/devmoamal/grace/actions/workflows/ci.yml)
[![Release](https://github.com/devmoamal/grace/actions/workflows/release.yml/badge.svg)](https://github.com/devmoamal/grace/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

**Grace** is a private, self-hosted remote desktop app built for production:

- **`/server`** — native HTTP/1.1 + JSON API server written in **Blood**: single administrator login with Argon2id passwords, hashed sessions, CSRF, rate limits, device pairing, JPEG frame relay, input queue, audit log, and static UI hosting.
- **`/desktop`** — native **Blood** desktop agent (`grace-agent`) for **Linux, macOS and Windows**, with small C platform shims for screen capture (JPEG) and mouse/keyboard injection.
- **`/ui`** — **React 19 + TypeScript + Vite** web client: one clean login, device dashboard with live previews, one-time pairing modal, full remote viewer with mouse/keyboard control, Devices + Activity tabs.

```
grace/
├── server/          Blood backend (main.blood, http.blood, routes.blood, model.blood, tests)
├── desktop/         Blood desktop agent + native platform shims (Linux X11/XTest/libjpeg, macOS CG/ImageIO, Windows GDI/WIC/SendInput)
├── ui/              React + TypeScript + Vite frontend
├── tests/           HTTP/security e2e, full-stack browser+agent test, live smoke, X11 target
├── .github/         GitHub Actions CI, release and Docker image workflows
├── API.md           Exact HTTP API contract
├── Dockerfile       Multi-stage production image (Bun UI build + Blood server build + non-root runtime)
├── Dockerfile.prebuilt  Fast runtime image from locally built artifacts
├── docker-compose.yml
└── scripts/         build-all.sh / test-all.sh
```

## Quick start (Linux)

Prerequisites: [Blood](https://github.com/anomalyco/blood) 0.0.28, Clang 16+, Bun/Node, and X11 dev libraries for the desktop agent (`libx11-dev libxtst-dev libjpeg-turbo8-dev`).

```sh
# Build everything
scripts/build-all.sh

# Run
GRACE_DATA_DIR=./data GRACE_UI_DIR=./ui/dist GRACE_PORT=8790 ./server/build/grace-server
# open http://127.0.0.1:8790 and create the single administrator account
```

Pair a computer (from the UI **Pair device** modal):

```sh
./desktop/dist/grace-agent-linux pair --server http://<server>:8790 --code XXXX-XXXX --name "My Laptop"
./desktop/dist/grace-agent-linux run --fps 8 --max-width 1280 --quality 70
```

The desktop agent connects **outbound only** — no inbound ports on the remote computer.

## Docker

Prebuilt image published by the release workflow:

```sh
docker run -d --name grace --restart unless-stopped \
  -p 8790:8080 -v grace-data:/data \
  ghcr.io/devmoamal/grace:latest
```

Build from source:

```sh
docker build -t grace .
# or on hosts without an x86-64-v3 CPU (Blood toolchain needs it):
scripts/build-all.sh && docker build -f Dockerfile.prebuilt -t grace .

docker run --rm -p 8790:8080 -v grace-data:/data grace
# or: docker compose up -d --build
```

The image runs as non-root UID/GID `1000`, uses a read-only friendly runtime, has a `/api/health` `HEALTHCHECK`, and keeps persistent state on `/data` (mode `700`).

## Desktop apps

Installers on the [Releases](https://github.com/devmoamal/grace/releases) page:

- **macOS (arm64):** open `grace-agent-macos-arm64.dmg` and drag **Grace** into the **Applications** folder. `grace-agent-macos-arm64.pkg` is also provided and installs **Grace.app** directly into `/Applications`. Open Grace from Applications, click **Pair** with your server URL and pairing code, then grant **Screen Recording** and **Accessibility** in System Settings.
  - The app is ad-hoc signed (not notarized yet). On first launch, right-click **Grace** in Applications and choose **Open** if Gatekeeper blocks it.
- **Windows (x64):** run `grace-agent-windows-x64-setup.exe`. It installs into `C:\Program Files\Grace`, adds `grace-agent` to the system PATH, and adds a **Grace Agent Help** shortcut to the Start Menu.
- **Linux (x64):** `grace-agent-linux-x64` binary (or build with the script below).

After installing you can also pair/run from a terminal: `grace-agent pair --server http://<server>:8790 --code XXXX-XXXX` then `grace-agent run`.

| OS | Build | Notes |
|---|---|---|
| Linux | `desktop/scripts/build-linux.sh` | Built and tested here (X11 / XTest / libjpeg) |
| macOS arm64 | Download `grace-agent-macos-arm64.dmg` from Releases, or `desktop/scripts/build-macos.sh` on a Mac | Drag **Grace.app** to Applications; CoreGraphics + ImageIO + ApplicationServices; needs Screen Recording + Accessibility permissions |
| Windows x64 | Download `grace-agent-windows-x64-setup.exe` from Releases, or `desktop/scripts/build-windows.ps1` on Windows (PowerShell 7) | Installs to `Program Files\Grace`, adds `grace-agent` to PATH; GDI + WIC + SendInput |

## Security

- **Single login**: first-run bootstrap creates the only administrator account; all later registration returns `403 registration_closed` and invites are disabled (`403 single_user`).
- **Passwords**: Argon2id (`19 MiB, t=2, p=1`) + 16-byte random salt; 12–256 chars with 3+ character classes; global Argon2 work budget (`30/min`) against CPU DoS; timing-equalised unknown-user checks.
- **Sessions**: 32-byte random token, HttpOnly + SameSite=Strict cookie (`Secure` behind HTTPS / `GRACE_COOKIE_SECURE`), only SHA-256 stored, 12 h absolute / 30 min idle expiry, rotated on login; CSRF token (`X-Grace-CSRF`) required for browser mutations; JSON `Content-Type` required on JSON POSTs (blocks form login-CSRF); exact `Origin` validation when `GRACE_ALLOWED_ORIGINS` is set.
- **Pairing / devices**: 40-bit one-time pairing codes (5 min TTL, single-use); 32-byte device tokens shown once and stored as SHA-256; valid codes are never locked out by failed guesses; 64 paired devices max; 256-event input queues.
- **HTTP hardening**: strict header/body bounds (16 KiB headers, 64 KiB API bodies, 2 MiB frames), duplicate/signed `Content-Length` rejected, chunked bodies refused, 128 connections, 15 s idle + 30 s absolute deadline, `204` without `Content-Length`, CSP and security headers, static traversal rejected, no CORS.
- **State**: `state.json` stores only hashes (plus per-session CSRF tokens) and is written atomically with mode `0600` via durable temp-file rename.
- **Caveat**: Blood's built-in `std.crypto` is marked pre-alpha/unaudited upstream; the construction here is conservative but independent audit is recommended for high-assurance use.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and deployment hardening notes.

## Testing

```sh
scripts/test-all.sh
```

Individually on Linux:

```sh
cd server && blood test                        # 6 Blood unit/handler tests
python3 tests/e2e.py server/build/grace-server # HTTP + security/attack-path e2e
cd ui && bun run test && bun run typecheck     # 259 Vitest tests + TypeScript
cd desktop && blood test                       # 54 desktop agent tests
cd desktop/platform && clang -O2 -Wall -Wextra -Werror linux_smoke.c linux.c -o /tmp/linux_smoke -lX11 -lXtst -ljpeg
xvfb-run -a -s "-screen 0 640x480x24" /tmp/linux_smoke                   # 496 X11/JPEG/XTest checks
node tests/fullstack.js                        # Chromium UI + Blood server + Blood agent + Xvfb
python3 tests/live_smoke.py http://127.0.0.1:8790  # read-only check of a running deployment
```

GitHub Actions runs the same suites in `.github/workflows/ci.yml` (UI, server, desktop, full-stack, Docker build) on every push/PR.

## Releases (GitHub Actions)

Pushing a version tag triggers `.github/workflows/release.yml`:

```sh
git tag v1.0.0
git push origin v1.0.0
```

The workflow:
1. Runs tests and builds release artifacts: `grace-server-linux-x64`, `grace-agent-linux-x64`, **`grace-agent-macos-arm64.dmg`** (macOS drag-to-Applications app) and **`grace-agent-macos-arm64.pkg`** (installs Grace.app into `/Applications`), **`grace-agent-windows-x64-setup.exe`** (Windows installer), `grace-ui-vX.Y.Z.tar.gz`, `SHA256SUMS.txt`.
2. Builds and pushes the Docker image to `ghcr.io/devmoamal/grace:vX.Y.Z` and `:latest`.
3. Creates a GitHub Release with generated notes and all assets attached.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `GRACE_PORT` (or `PORT`) | `8787` | TCP listen port on `0.0.0.0` |
| `GRACE_DATA_DIR` | `data` | Directory for `state.json` (`/data` in Docker) |
| `GRACE_UI_DIR` | `ui/dist` | Built React UI directory (`/app/ui/dist` in Docker) |
| `GRACE_COOKIE_SECURE` | unset | `1`/`true` forces `Secure` cookies; `X-Forwarded-Proto: https` also enables it |
| `GRACE_ALLOWED_ORIGINS` | empty | Comma-separated exact origins accepted on mutating browser requests |

See [`.env.example`](.env.example) and [`API.md`](API.md).

## License

[MIT](LICENSE) © 2026 Moamal Hussin
