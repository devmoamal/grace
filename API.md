# Grace — HTTP API Contract (v1)

All endpoints are same-origin. JSON POST endpoints require `Content-Type: application/json` (otherwise `415`). Errors use:

```json
{ "error": { "code": "machine_code", "message": "Human readable message" } }
```

The browser session is an HttpOnly, SameSite=Strict cookie named `grace_session` (Secure behind HTTPS).
All authenticated mutating browser requests must include `X-Grace-CSRF: <csrf>`.
The UI never stores the session token in JS; it keeps `csrf` in memory only.

## Public

### `GET /api/health`
`200 { "ok": true, "service": "grace-server", "version": "1.0.0" }`

### `GET /api/status`
`200 { "bootstrap": true | false, "appName": "Grace", "version": "1.0.0", "registration": "bootstrap" | "closed" }`
`bootstrap` is true while no user exists. `registration` is `"closed"` once the single administrator account exists.

## Auth

### `POST /api/auth/register`
Body: `{ "username": "alice", "password": "...", "invite": "optional-code" }`
- Username: 3–32 chars, lowercase letters/digits/underscore/hyphen, starts with a letter.
- Password: 12–256 bytes, at least 3 of: lowercase, uppercase, digit, symbol.
- Single-login server: only allowed while there are zero users. The first account is the only administrator.
- Any later call → `403 { "error": { "code": "registration_closed", ... } }`.
`201 { "user": { "id", "username", "role", "createdAt" }, "csrf": "..." }` + `Set-Cookie: grace_session=...`

### `POST /api/auth/login`
Body: `{ "username", "password" }`
`200 { "user": {...}, "csrf": "..." }` + `Set-Cookie: grace_session=...`
`401 { "error": { "code": "invalid_credentials", "message": "Invalid username or password" } }`
Rate limited: 5 failures per username per 15 minutes → `429 { "error": { "code": "rate_limited", ... } }`.
All Argon2 work (login, register, password change, including dummy checks for unknown usernames) shares a global budget of 30 operations/minute → `429` when exhausted. Invalid usernames are rejected with the same generic `401` before hashing.

### `POST /api/auth/logout` (auth + CSRF)
`200 { "ok": true }` + clears cookie.

### `POST /api/auth/password` (auth + CSRF)
Body: `{ "currentPassword", "newPassword" }`
`200 { "ok": true }` — invalidates every other session for this user.

## Devices (browser, auth required; mutations need CSRF)

### `GET /api/devices`
`200 { "devices": [ { "id", "name", "os", "online": bool, "createdAt": number, "lastSeen": number, "width": number, "height": number, "seq": number } ] }`
Timestamps are epoch seconds.

### `POST /api/devices/pairing`
No body. Creates a one-time 8-character code valid 5 minutes.
`201 { "code": "ABCD-EFGH", "expiresAt": 1767... }` (uppercase letters/digits, sent as `XXXX-XXXX`; agent strips `-`).

### `DELETE /api/devices/{id}`
`200 { "ok": true }` — removes the device, its token, frames and pending input.

### `GET /api/devices/{id}/frame?after={seq}`
- If device missing → `404`.
- If no new frame (`seq <= after`) or no frame yet → `204` with empty body (no `Content-Length` header).
- Otherwise `200`, `Content-Type: image/jpeg`, headers:
  `X-Grace-Seq: <n>`, `X-Grace-Width: <w>`, `X-Grace-Height: <h>`, `Cache-Control: no-store`.
  Body is raw JPEG bytes.

### `POST /api/devices/{id}/input`
Body: `{ "events": [ ... ] }`
Mouse event: `{ "t": 0, "a": 0|1|2|4, "x": int, "y": int, "b": 0|1|2, "d": int }`
- `a`: 0 move, 1 button down, 2 button up, 4 wheel; `x`,`y` in remote screen pixels; `b` button; `d` wheel delta.
Key event: `{ "t": 1, "a": 0|1, "c": int }`
- `a`: 0 down, 1 up; `c`: printable ASCII 32..126 or special key code ≥ 0x100 (see `desktop/platform/grace_platform.h`).
Limits: max 64 events per request, coordinates clamped to 0..100000, queue max 256 events per device (oldest dropped).
`200 { "ok": true, "queued": <number currently queued> }` (queue max 256, oldest dropped).
`400` if events are malformed/out of range (including `d` outside -100..100); `404` if unknown device. UI splits large wheel deltas into multiple events within ±100.

## Admin (auth + admin role; mutations need CSRF)

### `/api/admin/invites` (disabled)
Single-login model: both `GET` and `POST` return `403 { "error": { "code": "single_user", ... } }`.

### `GET /api/admin/audit?limit=100`
`200 { "events": [ { "at": number, "username": "alice", "action": "auth.login", "detail": "..." } ] }` (max 200)

## Desktop agent (Bearer device token, no cookie)

### `POST /api/agent/pair`
Body: `{ "code": "ABCDEFGH", "name": "My Laptop", "os": "linux", "version": "1.0.0" }`
`200 { "deviceId": "...", "token": "...", "serverName": "Grace" }`
Pairing codes are single-use, expire in 5 minutes; dashes/spaces and lowercase accepted.
Invalid/expired code → `401 { "error": { "code": "invalid_pairing", ... } }`
30 failed pairing attempts per 5 minutes → `429` (valid codes still pair during a failure cool-down). Maximum 64 paired devices → `409 { "error": { "code": "device_limit", ... } }`.

### `POST /api/agent/frame`
Headers: `Authorization: Bearer <token>`, optional `X-Grace-Width: <w>`, `X-Grace-Height: <h>`, `Content-Type: image/jpeg`.
Body: raw JPEG bytes, max **2 MiB** (`413` if larger); 0 bytes allowed as heartbeat/no new frame.
`200 { "ok": true, "seq": <n>, "commands": [ ... ] }`
- Each frame POST updates `lastSeen` and drains the device's pending command queue into `commands`.
- `commands` are the exact mouse/key event objects from the input queue (numeric fields).
- `401` invalid token. Body limit 4 MiB.
- `online` for browsers is `lastSeen` within the last 10 seconds.

## Static UI
The Blood server serves the built React app (`ui/dist`) at `/` and `/assets/*`; all unknown non-`/api/` GET paths fall back to `/index.html`.
