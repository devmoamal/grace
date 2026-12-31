# Grace — Web UI

Browser client for **Grace**, an open-source, private, self-hosted remote desktop. Built with React 19, Vite, and TypeScript using plain modern CSS (no Tailwind, no external fonts or CDNs), so it works fully offline inside a container.

`grace-server` serves the production bundle from `ui/dist` at `/` and proxies nothing — the UI talks to the same origin under `/api`.

## Single-login model

Grace has **one login for one administrator account**, handled entirely by the Grace server:

- While `GET /api/status` reports `bootstrap: true`, the auth screen shows the one-time **Create administrator account** form (username, password, confirm password) and creates the single admin login.
- Afterwards (`bootstrap: false`, `registration: "closed"`) the auth screen is **Sign in only** — username and password. There is no sign-up, invite flow, or second account.
- Signing out calls `POST /api/auth/logout` (`{ "ok": true }`), clears in-memory session state, refreshes `/api/status`, and returns to the local sign-in screen.
- There is no Access tab, no invite creation/listing, and the client has no functions for `/api/admin/invites`. The only call to `/api/auth/register` is the first-run administrator creation while `bootstrap` is true; the server rejects any later attempt with `403 registration_closed`.

## Commands

Run everything from `ui/`:

```bash
bun install        # install dependencies
bun run dev        # Vite dev server on :5173, proxies /api → http://127.0.0.1:8787
bun run build      # tsc --noEmit + vite build → ui/dist
bun run preview    # preview the production build locally
bun run typecheck  # tsc --noEmit
bun run test       # vitest run (unit + component tests)
bun run test:watch # vitest in watch mode
```

The API contract lives in [`../API.md`](../API.md); portable key codes mirror [`../desktop/platform/grace_platform.h`](../desktop/platform/grace_platform.h) and are implemented in `src/lib/keys.ts`.

## What is in the app

- **Auth** — one centered card with the Grace brand. `GET /api/status` + `GET /api/auth/me` run on load; a valid session restores the dashboard and in-memory CSRF token, otherwise the bootstrap form or the sign-in form is shown. Validation mirrors the server (username format, 12–256 byte password with 3 of 4 character classes, no control characters) with live requirement hints. Session expiry on any auth-required call returns to sign-in with a notice.
- **Dashboard** — top bar with the Grace wordmark, **Devices** tab for everyone and **Activity** tab for the administrator, account menu, and sign out.
  - **Devices**: cards with live preview thumbnails (online devices only, ~1.5s cadence), status, OS, relative last-seen, Connect, and confirmed Remove. The list polls every 3s and on window focus. Pending polls that predate a local add/remove are discarded and refetched.
  - **Pair device**: `POST /api/devices/pairing` gives a one-time code with countdown, copy button, and three steps. The dialog only opens once the device list has loaded, so the baseline is exact (including “no devices yet”), and closes with a success toast as soon as the new device appears on the first poll. The command is built from an editable **Agent server address** field (prefilled from the page origin) because the desktop agent only speaks plain HTTP; an on-page warning explains what to enter when the page is served over HTTPS or opened via a loopback host (`localhost`, `127.0.0.1`, `::1`).
  - **Activity** (admin): recent audit events (time, user, action, detail) with a guarded manual refresh and retry/empty states.
  - **Account**: role/member-since summary, change password form (signs out other sessions), sign out.
- **Remote viewer** — full-viewport dark stage:
  - Slim bar with back, device name, connection pill (`Live`, `Reconnecting`, `Stalled`, `Input interrupted`, `Offline`), live FPS and remote dimensions, Fullscreen and Disconnect.
  - Frame loop: `GET /api/devices/{id}/frame?after=<seq>` roughly every 100ms, never overlapping; pauses while the tab is hidden; revokes replaced object URLs; resets `after` to `0` when the server's sequence goes backwards. A device that is online but sends no new frame for 4s keeps its last frame and shows a **No new frames — device may be stalled** indicator.
  - Offline devices keep the last frame dimmed under **Device offline — waiting to reconnect** and resume automatically.
  - Mouse: move, left/middle/right buttons (with drag capture outside the frame), wheel (pointer moved to target first, notches split to ±100), context menu suppressed. Coordinates are scaled from the displayed rect to remote pixels and clamped.
  - Keyboard: click the screen to capture focus; keys map to portable codes in `src/lib/keys.ts` (printable ASCII by produced character, `GRACE_KEY_*` codes otherwise, left/right modifiers via `code`/`location`). Modifier auto-repeat is ignored; other repeats are forwarded. **Ctrl+Shift+Esc** is a local release chord: it releases held input, blurs the stage and moves focus to the Back button so keyboard users can reach the toolbar.
  - Input batching (`src/lib/input.ts`): ordered FIFO POSTs with `X-Grace-CSRF` every ~35ms, ≤64 events per request, mouse moves coalesced, queue capped at 200 (moves evicted first, terminal releases last). Transient failures retry with backoff; after retries are exhausted stale presses are dropped, but key-up/button-up releases are kept and retried until delivered. Disconnect/Back and going offline release held keys/buttons and flush pending input before leaving.
- **Toasts** for success/error feedback. Dialogs are portal-based with focus trap, Escape/backdrop close, scroll lock and focus restore.

## Project structure

```
src/
  main.tsx, App.tsx          session bootstrap, global 401 handling, sign-out, auth/dashboard/viewer routing
  styles.css                 design tokens + all component styles
  components/
    AuthScreen.tsx           first-run administrator creation or local single-admin sign-in
    Dashboard.tsx            top bar, Devices + Activity tabs, device list (polling + race guard), modals
    DeviceCard.tsx           device card + live thumbnail hook
    PairModal.tsx            pairing code, countdown, server address, auto-detect
    AdminPanel.tsx           ActivityTab (audit list)
    AccountModal.tsx         profile, change password, sign out
    Viewer.tsx               remote viewer (frames, input, fullscreen, states)
    ConfirmDialog.tsx, Modal.tsx, PasswordField.tsx, PasswordHints.tsx, Toast.tsx, Brand.tsx, Icons.tsx
  lib/
    api.ts                   typed API client (single-login surface), in-memory CSRF, global 401 hook
    keys.ts                  portable key mapping (grace_platform.h)
    input.ts                 coordinate mapping, wheel helpers, InputBatcher
    validation.ts            username/password rules and wording
    serverAddress.ts         agent address validation + HTTPS/loopback hints
    pairing.ts               new-device detection for the pair dialog
    format.ts                relative times, dates, countdown, FPS estimate, OS labels
    clipboard.ts             clipboard copy with non-secure-context fallback
    *.test.ts                pure helper + batcher + API tests
  App.test.tsx, components/*.test.tsx   jsdom component tests (single-login screens, sign out, pairing, dashboard guard)
```

## Design notes

- Calm, premium minimal look: light paper background (`#f3f6f4`), white surfaces, deep ink/navy (`#0f1c26`, `#0e1b26`), a single jade accent (`#0c8570` for text/buttons with AA contrast, `#38d6b2` on dark surfaces).
- System font stack only; inline SVG icons and brand mark; no external requests.
- Generous spacing, subtle borders/shadows, visible `:focus-visible` rings, labelled controls, `role="alert"`/`role="status"` announcements, reduced-motion support.
- Responsive down to ~380px: top bar wraps with a scrollable tab row, cards stack, the audit table turns into labelled cards, the pair modal scrolls, the viewer top bar becomes two rows.

## Security notes

- The session token lives only in the HttpOnly, `SameSite=Strict` `grace_session` cookie and is never read by JavaScript. The CSRF token is kept in memory only (`setCsrfToken`) and sent as `X-Grace-CSRF` on every authenticated `POST`/`DELETE`/`PATCH` (device input, pairing, logout, password change). It is restored from `GET /api/auth/me` on reload.
- All API requests use `credentials: 'same-origin'` against relative `/api` paths. Any `401` on an auth-required call (except the initial `/auth/me` probe) triggers one global handler that drops the in-memory session and returns to sign-in with a notice.
- The client never calls `/api/admin/invites` or a general registration endpoint; `/api/auth/register` is only used by `createAdministrator` during first-run bootstrap (no invite field).
- Error messages from the API are shown as-is when present, with friendly status-based fallbacks; password rules and messages mirror the server's.
- Frame blobs are converted to object URLs that are revoked when replaced or when leaving; no frame data is persisted.
- Passwords are never stored client-side; password inputs use `autoComplete` hints for password managers and clear after a successful change.

## Tests

`bun run test` runs **12 files / 259 tests**:

- `src/lib/*.test.ts`: key mapping (printable ASCII, every `GRACE_KEY_*`, numpad, modifiers by code/location, repeats), formatting/FPS, validation (username, password classes, control characters, server wording), server-address validation/warnings, pairing detection, wheel splitting/move-before-wheel, clipboard fallback cleanup, and `InputBatcher` ordering, coalescing, caps, retries, sticky terminal releases, status transitions and `flushNow`.
- `src/lib/api.test.ts`: exact single-login API surface (no `register`/invite methods, no `/admin/invites`), `createAdministrator` bootstrap body, `registration_closed`, logout, CSRF, 401 handling, frame parsing.
- `src/components/AuthScreen.test.tsx`: bootstrap create-administrator form (validation, hints, single submit path), closed sign-in-only form with no register/invite switch, server errors, session notice.
- `src/App.test.tsx`: bootstrap boot screen, closed sign-in-only boot screen, local sign-out refreshing `/api/status` back to the sign-in screen.
- `src/components/PairModal.test.tsx`, `Dashboard.test.tsx`: pairing baseline detection (including empty baseline under StrictMode), server-address editing/validation, pairing guard while devices load.
