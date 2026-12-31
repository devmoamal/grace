#!/usr/bin/env python3
"""Read-only smoke checks against a running Grace deployment.

Usage: python3 tests/live_smoke.py http://moamalserver.local:8790
Does not register users, pair devices, or modify state.
"""
import http.client
import json
import re
import sys
import urllib.parse


def request(base, method, path, body=None, headers=None):
    u = urllib.parse.urlsplit(base)
    conn = http.client.HTTPConnection(u.hostname, u.port or (443 if u.scheme == "https" else 80), timeout=10)
    h = dict(headers or {})
    conn.request(method, path, body=body, headers=h)
    r = conn.getresponse()
    data = r.read()
    hdrs = {k.lower(): v for k, v in r.getheaders()}
    st = r.status
    conn.close()
    return st, data, hdrs


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def main():
    base = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8790").rstrip("/")
    st, data, hdrs = request(base, "GET", "/api/health")
    js = json.loads(data)
    expect(st == 200 and js.get("ok") is True and js.get("service") == "grace-server", "health")
    expect(hdrs.get("x-content-type-options") == "nosniff" and hdrs.get("x-frame-options") == "DENY", "security headers")
    expect(hdrs.get("cache-control") == "no-store", "no-store api")

    st, data, hdrs = request(base, "GET", "/api/status")
    js = json.loads(data)
    expect(st == 200 and isinstance(js.get("bootstrap"), bool), "status")
   

    st, data, hdrs = request(base, "GET", "/")
    expect(st == 200 and b"Grace" in data, "UI index")
    csp = hdrs.get("content-security-policy", "")
    expect("default-src 'self'" in csp and "script-src 'self'" in csp, "UI CSP")
    expect(b"script" in data, "UI loads JS")
    m = re.search(rb'src="(/assets/[^"]+\.js)"', data)
    if m:
        st2, jsdata, h2 = request(base, "GET", m.group(1).decode())
        expect(st2 == 200 and len(jsdata) > 1000, "UI JS asset")
        expect("javascript" in h2.get("content-type", ""), "JS content type")
    m = re.search(rb'href="(/assets/[^"]+\.css)"', data)
    if m:
        st3, css, h3 = request(base, "GET", m.group(1).decode())
        expect(st3 == 200 and len(css) > 1000, "UI CSS asset")

    st, data, hdrs = request(base, "GET", "/api/devices")
    expect(st == 401 and json.loads(data)["error"]["code"] == "unauthenticated", "devices requires auth")

    # Form/CSRF login attempt without JSON content type must be refused without side effects.
    body = b'{"username":"nobody","password":"Not-A-Real-Password-1!"}'
    st, data, hdrs = request(base, "POST", "/api/auth/login", body=body, headers={"Content-Type": "text/plain"})
    expect(st == 415, "text/plain login refused (CSRF defense)")
    expect("set-cookie" not in hdrs, "no cookie on refused login")

    print("LIVE SMOKE OK:", base)


if __name__ == "__main__":
    main()
