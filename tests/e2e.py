#!/usr/bin/env python3
"""End-to-end HTTP tests for the Grace Blood server.

Usage: python3 tests/e2e.py [path-to-grace-server]
Starts an isolated server on an ephemeral port with a temporary data directory
and a minimal static UI directory, exercises the full API and attacker paths,
and shuts it down.
"""
import http.client
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "server", "build", "grace-server")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Client:
    def __init__(self, port):
        self.port = port

    def raw(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request(method, path, body=body, headers=headers or {})
        r = conn.getresponse()
        data = r.read()
        hdrs = {k.lower(): v for k, v in r.getheaders()}
        set_cookies = r.headers.get_all("Set-Cookie") or []
        status = r.status
        conn.close()
        return status, data, hdrs, set_cookies

    def json(self, method, path, body=None, headers=None):
        h = dict(headers or {})
        payload = None
        if body is not None:
            payload = json.dumps(body).encode() if not isinstance(body, (bytes, str)) else (body.encode() if isinstance(body, str) else body)
            h.setdefault("Content-Type", "application/json")
        st, data, hdrs, cookies = self.raw(method, path, payload, h)
        try:
            js = json.loads(data.decode()) if data else None
        except Exception:
            js = None
        return st, js, data, hdrs, cookies


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def start_server(data_dir, ui_dir, port, extra_env=None):
    env = os.environ.copy()
    env.update({
        "GRACE_DATA_DIR": data_dir,
        "GRACE_UI_DIR": ui_dir,
        "GRACE_PORT": str(port),
    })
    if extra_env:
        env.update(extra_env)
    proc = subprocess.Popen([SERVER], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    c = Client(port)
    for _ in range(100):
        try:
            st, _, _, _ = c.raw("GET", "/api/health")
            if st == 200:
                return proc
        except Exception:
            pass
        if proc.poll() is not None:
            out, err = proc.communicate()
            raise RuntimeError(f"server exited early: {out!r} {err!r}")
        time.sleep(0.05)
    proc.kill()
    raise RuntimeError("server did not become healthy")


def auth_headers(cookie, csrf=None):
    h = {"Cookie": f"grace_session={cookie}"}
    if csrf:
        h["X-Grace-CSRF"] = csrf
    return h


def cookie_from(set_cookies):
    for sc in set_cookies:
        if sc.startswith("grace_session="):
            return sc.split(";", 1)[0].split("=", 1)[1]
    return None


def run():
    tmp = tempfile.mkdtemp(prefix="grace-e2e-")
    data_dir = os.path.join(tmp, "data")
    ui_dir = os.path.join(tmp, "ui")
    os.makedirs(os.path.join(ui_dir, "assets"), exist_ok=True)
    with open(os.path.join(ui_dir, "index.html"), "w") as f:
        f.write("<!doctype html><title>Grace</title><div id=root></div>")
    with open(os.path.join(ui_dir, "assets", "app.js"), "w") as f:
        f.write("console.log('ok')")
    port = free_port()
    proc = start_server(data_dir, ui_dir, port)
    c = Client(port)
    state_file = os.path.join(data_dir, "state.json")
    def read_state():
        try:
            return open(state_file, "rb").read()
        except FileNotFoundError:
            return b""
    try:
        # ---------- public + static ----------
        st, js, _, hdrs, _ = c.json("GET", "/api/health")
        expect(st == 200 and js["ok"] and js["service"] == "grace-server", "health")
        expect(hdrs.get("x-content-type-options") == "nosniff", "nosniff header")
        expect(hdrs.get("x-frame-options") == "DENY", "frame options")
        st, js, _, _, _ = c.json("GET", "/api/status")
        expect(st == 200 and js["bootstrap"] is True and js["registration"] == "bootstrap", "bootstrap status")
        st, data, hdrs, _ = c.raw("GET", "/")
        expect(st == 200 and b"id=root" in data and "content-security-policy" in hdrs, "static index + CSP")
        expect("script-src 'self'" in hdrs["content-security-policy"], "CSP script-src")
        st, data, hdrs, _ = c.raw("GET", "/assets/app.js")
        expect(st == 200 and data.startswith(b"console.log") and "immutable" in hdrs.get("cache-control", ""), "static asset caching")
        st, data, _, _ = c.raw("GET", "/some/spa/route")
        expect(st == 200 and b"id=root" in data, "SPA fallback")
        st, _, _, _ = c.raw("GET", "/api/nope")
        expect(st == 404, "unknown api 404")
        st, _, _, _ = c.raw("PUT", "/api/health")
        expect(st == 404 or st == 405, "wrong method rejected")
        st, _, _, _ = c.raw("GET", "/..%2f..%2fetc/passwd")
        expect(st == 404 or st == 400, "encoded traversal rejected")
        # direct raw traversal (http.client normalizes? send raw socket)
        s = socket.create_connection(("127.0.0.1", port), timeout=5)
        s.sendall(b"GET /../server/main.blood HTTP/1.1\r\nHost: x\r\n\r\n")
        resp = s.recv(4096)
        s.close()
        expect(b"400" in resp.split(b"\r\n", 1)[0], "raw traversal rejected")

        # ---------- oversized / malformed HTTP ----------
        big_header = "X-A: " + ("a" * 20000) + "\r\n"
        s = socket.create_connection(("127.0.0.1", port), timeout=5)
        s.sendall(("GET /api/health HTTP/1.1\r\nHost: x\r\n" + big_header + "\r\n").encode())
        resp = s.recv(4096)
        s.close()
        expect(b"431" in resp.split(b"\r\n", 1)[0], "oversized head 431")
        st, _, _, _ = c.raw("POST", "/api/auth/login", b"x" * 70000, {"Content-Type": "application/json"})
        expect(st == 413, "oversized body 413")
        s = socket.create_connection(("127.0.0.1", port), timeout=5)
        s.sendall(b"POST /api/auth/login HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n")
        resp = s.recv(4096)
        s.close()
        expect(b"501" in resp.split(b"\r\n", 1)[0], "chunked rejected 501")
        st, js, _, _, _ = c.json("POST", "/api/auth/login", "{not-json")
        expect(st == 400, "invalid JSON 400")
        # duplicate / non-digit Content-Length rejected
        s = socket.create_connection(("127.0.0.1", port), timeout=5)
        s.sendall(b"POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\n{}")
        resp = s.recv(4096); s.close()
        expect(b"400" in resp.split(b"\r\n", 1)[0], "duplicate Content-Length 400")
        s = socket.create_connection(("127.0.0.1", port), timeout=5)
        s.sendall(b"POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: +2\r\n\r\n{}")
        resp = s.recv(4096); s.close()
        expect(b"400" in resp.split(b"\r\n", 1)[0], "signed Content-Length 400")
        # login CSRF / form-style content types rejected
        st, _, _, _ = c.raw("POST", "/api/auth/login", b'{"username":"alice","password":"x"}', {"Content-Type": "text/plain"})
        expect(st == 415, "login requires application/json")
        st, _, _, _ = c.raw("POST", "/api/auth/register", b'{"username":"alice","password":"x"}', {"Content-Type": "application/x-www-form-urlencoded"})
        expect(st == 415, "register requires application/json")
        st, _, _, _ = c.raw("POST", "/api/agent/pair", b'{"code":"AAAA"}', {"Content-Type": "text/plain"})
        expect(st == 415, "agent pair requires application/json")

        # ---------- auth: bootstrap ----------
        st, js, _, _, _ = c.json("POST", "/api/auth/register", {"username": "alice", "password": "weak"})
        expect(st == 400 and js["error"]["code"] == "weak_password", "weak password rejected")
        st, js, _, _, sc = c.json("POST", "/api/auth/register", {"username": "alice", "password": "Correct-Horse-9!"})
        expect(st == 201 and js["user"]["username"] == "alice" and js["user"]["role"] == "admin", "bootstrap admin")
        alice_cookie = cookie_from(sc)
        alice_csrf = js["csrf"]
        expect(alice_cookie and len(alice_csrf) == 48, "cookie + csrf")
        state = read_state()
        expect(state != b"" and b"argon2id" in state, "state persisted")
        expect(alice_cookie.encode() not in state, "raw session token never persisted")
        expect(b"Correct-Horse-9!" not in state, "plaintext password never persisted")
        expect(os.stat(state_file).st_mode & 0o777 == 0o600, "state file mode 0600")
        sc_line = [x for x in sc if x.startswith("grace_session=")][0]
        expect("HttpOnly" in sc_line and "SameSite=Strict" in sc_line and "Path=/" in sc_line, "cookie flags")
        st, js, _, _, _ = c.json("GET", "/api/auth/me", headers=auth_headers(alice_cookie))
        expect(st == 200 and js["user"]["username"] == "alice" and js["csrf"] == alice_csrf, "me")
        st, js, _, _, _ = c.json("POST", "/api/auth/register", {"username": "bob", "password": "Another-Good-9!"})
        expect(st == 403 and js["error"]["code"] == "registration_closed", "single login closes registration")
        st, js, _, _, _ = c.json("GET", "/api/status")
        expect(st == 200 and js["registration"] == "closed" and "authMode" not in js and "loginUrl" not in js, "closed single-login status")
        st, js, _, _, _ = c.json("POST", "/api/auth/login", {"username": "alice", "password": "Wrong-Horse-9!"})
        expect(st == 401 and js["error"]["code"] == "invalid_credentials", "wrong password generic")
        st, js, _, _, sc = c.json("POST", "/api/auth/login", {"username": "alice", "password": "Correct-Horse-9!"})
        expect(st == 200, "login ok")
        alice2_cookie = cookie_from(sc)
        alice_csrf2 = js["csrf"]
        expect(alice2_cookie != alice_cookie and alice_csrf2 != alice_csrf, "session rotated")

        # CSRF checks
        st, js, _, _, _ = c.json("POST", "/api/devices/pairing", headers=auth_headers(alice2_cookie))
        expect(st == 403 and js["error"]["code"] == "csrf_failed", "missing csrf")
        st, js, _, _, _ = c.json("POST", "/api/devices/pairing", headers=auth_headers(alice2_cookie, "bad"))
        expect(st == 403, "wrong csrf")

        # ---------- single-login: invites are disabled ----------
        st, js, _, _, _ = c.json("GET", "/api/admin/invites", headers=auth_headers(alice2_cookie))
        expect(st == 403 and js["error"]["code"] == "single_user", "invites disabled (list)")
        st, js, _, _, _ = c.json("POST", "/api/admin/invites", {"expiresInHours": 24}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 403 and js["error"]["code"] == "single_user", "invites disabled (create)")
        st, js, _, _, _ = c.json("POST", "/api/devices/pairing", headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 201, "admin can pair device")
        pair_code = js["code"]
        expect(pair_code.encode() not in read_state(), "raw pairing code never persisted")
        st, js, _, _, _ = c.json("GET", "/api/admin/audit?limit=100", headers=auth_headers(alice2_cookie))
        expect(st == 200 and len(js["events"]) > 0, "audit list")
        expect(any(e["action"] == "device.pairing_created" for e in js["events"]), "audit pairing")

        # ---------- agent pairing + frames + input ----------
        st, js, _, _, _ = c.json("POST", "/api/agent/pair", {"code": "ZZZZ-ZZZZ", "name": "Evil", "os": "linux"})
        expect(st == 401 and js["error"]["code"] == "invalid_pairing", "bad pairing code")
        st, js, _, _, _ = c.json("POST", "/api/agent/pair", {"code": pair_code.lower(), "name": "Test <Laptop>", "os": "linux", "version": "1"})
        expect(st == 200 and len(js["token"]) == 64 and len(js["deviceId"]) == 24, "agent pair")
        agent_token, device_id = js["token"], js["deviceId"]
        expect(agent_token.encode() not in read_state(), "raw device token never persisted")
        st, js, _, _, _ = c.json("POST", "/api/agent/pair", {"code": pair_code, "name": "Again", "os": "linux"})
        expect(st == 401, "pairing code single use")
        st, js, _, _, _ = c.json("GET", "/api/devices", headers=auth_headers(alice2_cookie))
        expect(st == 200 and len(js["devices"]) == 1 and js["devices"][0]["online"] is True, "device listed online")
        dev = js["devices"][0]
        expect(dev["id"] == device_id and "Laptop" in dev["name"], "device fields")
        jpeg = b"\xff\xd8\xff\xe0TESTJPEGDATA\xff\xd9"
        st, js, data, _, _ = c.json("POST", "/api/agent/frame", jpeg, {"Authorization": "Bearer " + agent_token, "Content-Type": "image/jpeg", "X-Grace-Width": "800", "X-Grace-Height": "600"})
        expect(st == 200 and js["seq"] == 1 and js["commands"] == [], "frame upload")
        st, js, _, _, _ = c.json("POST", "/api/agent/frame", b"", {"Authorization": "Bearer bad"})
        expect(st == 401, "bad bearer")
        st, data, hdrs, _ = c.raw("GET", f"/api/devices/{device_id}/frame?after=0", headers=auth_headers(alice2_cookie))
        expect(st == 200 and data == jpeg and hdrs.get("content-type") == "image/jpeg", "frame fetch")
        expect(hdrs.get("x-grace-seq") == "1" and hdrs.get("x-grace-width") == "800" and hdrs.get("x-grace-height") == "600", "frame headers")
        st, data, hdrs, _ = c.raw("GET", f"/api/devices/{device_id}/frame?after=1", headers=auth_headers(alice2_cookie))
        expect(st == 204 and data == b"" and "content-length" not in hdrs, "no new frame 204 without Content-Length")
        st, data, _, _ = c.raw("GET", f"/api/devices/{device_id}/frame", headers=auth_headers(alice2_cookie))
        expect(st == 200 and data == jpeg, "frame fetch without after")

        st, _, _, _, _ = c.json("POST", f"/api/devices/{device_id}/input", {"events": [{"t": 0, "a": 1, "x": 100, "y": 50, "b": 0, "d": 0}, {"t": 1, "a": 0, "c": 65}]}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 200, "input queued")
        st, js, _, _, _ = c.json("POST", "/api/agent/frame", b"", {"Authorization": "Bearer " + agent_token})
        expect(st == 200 and len(js["commands"]) == 2, "commands drained")
        expect(js["commands"][0] == {"t": 0, "a": 1, "x": 100, "y": 50, "b": 0, "d": 0}, "mouse command")
        expect(js["commands"][1] == {"t": 1, "a": 0, "c": 65}, "key command")
        st, js, _, _, _ = c.json("POST", "/api/agent/frame", b"", {"Authorization": "Bearer " + agent_token})
        expect(js["commands"] == [], "queue drained")
        st, js, _, _, _ = c.json("POST", f"/api/devices/{device_id}/input", {"events": [{"t": 0, "a": 3, "x": 0, "y": 0}]}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 400, "invalid mouse action")
        st, js, _, _, _ = c.json("POST", f"/api/devices/{device_id}/input", {"events": [{"t": 1, "a": 0, "c": 999}]}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 400, "invalid key code")
        st, js, _, _, _ = c.json("POST", f"/api/devices/{device_id}/input", {"events": [{"t": 1, "a": 0, "c": 65}] * 65}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 400, "too many events rejected")
        # queue cap 256: send 5 batches of 64 = 320 -> 256 remain
        batch = [{"t": 1, "a": 0, "c": 65}]
        for i in range(5):
            st, js, _, _, _ = c.json("POST", f"/api/devices/{device_id}/input", {"events": batch * 64}, headers=auth_headers(alice2_cookie, alice_csrf2))
            expect(st == 200, "batch queued")
        st, js, _, _, _ = c.json("POST", "/api/agent/frame", b"", {"Authorization": "Bearer " + agent_token})
        expect(st == 200 and len(js["commands"]) == 256, f"queue capped at 256 (got {len(js.get('commands', []))})")
        st, js, _, _, _ = c.json("POST", f"/api/devices/nope/input", {"events": []}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 404, "unknown device input 404")
        st, js, _, _, _ = c.json("DELETE", f"/api/devices/{device_id}", headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 200, "admin can delete device")
        st, _, _, _ = c.raw("GET", f"/api/devices/{device_id}/frame", headers=auth_headers(alice2_cookie))
        expect(st == 404, "deleted device 404")
        st, js, _, _, _ = c.json("POST", "/api/agent/frame", jpeg, {"Authorization": "Bearer " + agent_token, "X-Grace-Width": "10", "X-Grace-Height": "10"})
        expect(st == 401, "deleted device token rejected")

        # ---------- rate limit on a username ----------
        for i in range(5):
            st, _, _, _, _ = c.json("POST", "/api/auth/login", {"username": "bob", "password": "wrong-password-1!"})
            expect(st == 401, f"bob failure {i}")
        st, js, _, _, _ = c.json("POST", "/api/auth/login", {"username": "bob", "password": "Another-Good-9!"})
        expect(st == 429 and js["error"]["code"] == "rate_limited", "rate limited after 5")

        # ---------- pairing rate limit cannot lock out a valid code ----------
        st, js, _, _, _ = c.json("POST", "/api/devices/pairing", headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 201, "fresh pairing code")
        valid_pair_code = js["code"]
        # Two invalid attempts already happened above (bad code + reused code); 27 more makes 29 failures.
        for i in range(27):
            st, _, _, _, _ = c.json("POST", "/api/agent/pair", {"code": "AAAA-AAAA", "name": "x", "os": "linux"})
            expect(st == 401, f"invalid pairing {i} is 401")
        st, js, _, _, _ = c.json("POST", "/api/agent/pair", {"code": "AAAA-AAAA", "name": "x", "os": "linux"})
        expect(st == 429 and js["error"]["code"] == "rate_limited", "30th invalid pairing is 429")
        st, js, _, _, _ = c.json("POST", "/api/agent/pair", {"code": valid_pair_code, "name": "Resilient", "os": "linux"})
        expect(st == 200 and len(js["token"]) == 64, "valid pairing code bypasses failure throttle")
        extra_dev, extra_tok = js["deviceId"], js["token"]
        expect(extra_tok.encode() not in read_state(), "extra device token not persisted")
        st, js, _, _, _ = c.json("DELETE", f"/api/devices/{extra_dev}", headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 200, "cleanup extra device")

        # ---------- password change ----------
        st, js, _, _, _ = c.json("POST", "/api/auth/password", {"currentPassword": "wrong", "newPassword": "New-Correct-9!"}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 403, "password change wrong current")
        st, js, _, _, _ = c.json("POST", "/api/auth/password", {"currentPassword": "Correct-Horse-9!", "newPassword": "New-Correct-9!"}, headers=auth_headers(alice2_cookie, alice_csrf2))
        expect(st == 200, "password changed")
        # old session alice_cookie invalidated; current alice2 session survives
        st, _, _, _, _ = c.json("GET", "/api/auth/me", headers=auth_headers(alice_cookie))
        expect(st == 401, "other session invalidated")
        st, _, _, _, _ = c.json("GET", "/api/auth/me", headers=auth_headers(alice2_cookie))
        expect(st == 200, "current session survives password change")
        st, js, _, _, _ = c.json("POST", "/api/auth/login", {"username": "alice", "password": "Correct-Horse-9!"})
        expect(st == 401, "old password rejected")
        st, js, _, _, sc = c.json("POST", "/api/auth/login", {"username": "alice", "password": "New-Correct-9!"})
        expect(st == 200, "new password login")
        alice3_cookie, alice3_csrf = cookie_from(sc), js["csrf"]

        # ---------- logout ----------
        st, js, _, _, sc = c.json("POST", "/api/auth/logout", headers=auth_headers(alice3_cookie, alice3_csrf))
        expect(st == 200 and any("Max-Age=0" in x for x in sc), "logout clears cookie")
        st, _, _, _, _ = c.json("GET", "/api/auth/me", headers=auth_headers(alice3_cookie))
        expect(st == 401, "logged out session invalid")

        # ---------- persistence across restart ----------
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        proc = start_server(data_dir, ui_dir, port)
        st, js, _, _, _ = c.json("GET", "/api/status")
        expect(st == 200 and js["bootstrap"] is False, "persisted users after restart")
        st, js, _, _, sc = c.json("POST", "/api/auth/login", {"username": "alice", "password": "New-Correct-9!"})
        expect(st == 200 and js["user"]["role"] == "admin", "login after restart")
        persisted_cookie, persisted_csrf = cookie_from(sc), js["csrf"]
        st, js, _, _, _ = c.json("GET", "/api/devices", headers=auth_headers(persisted_cookie))
        expect(st == 200, "devices endpoint after restart")
        # ensure secrets (password hash, token) never leak in device/me/invite responses
        st, data, _, _ = c.raw("GET", "/api/devices", headers=auth_headers(persisted_cookie))
        expect(b"argon2" not in data and b"token_hash" not in data and b"password" not in data, "no secret fields leaked")
        # state file stores no raw tokens
        state = read_state()
        expect(b"argon2id" in state and b"token_hash" in state, "state has hashes")
        expect(agent_token.encode() not in state, "raw device token not persisted")
        expect(alice3_cookie.encode() not in state, "raw logged-out session token not persisted")
        expect(persisted_cookie.encode() not in state, "raw active session token not persisted")
        expect(b"New-Correct-9!" not in state, "new plaintext password not persisted")

        print("E2E OK: all assertions passed")
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    run()
