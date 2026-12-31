import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  api,
  errorMessage,
  fallbackErrorMessage,
  setCsrfToken,
  setUnauthorizedHandler,
} from './api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function lastCall(fetchMock: ReturnType<typeof vi.fn>): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return { url: String(call[0]), init: call[1] as RequestInit };
}

function headerOf(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe('api client', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setCsrfToken(null);
    setUnauthorizedHandler(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
    setUnauthorizedHandler(null);
  });

  it('exposes only the single-login API surface (no register/invite functions)', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'changePassword',
        'createAdministrator',
        'createPairing',
        'deleteDevice',
        'fetchFrame',
        'getMe',
        'getStatus',
        'listAudit',
        'listDevices',
        'login',
        'logout',
        'sendInput',
      ].sort(),
    );
    expect('register' in api).toBe(false);
    expect('listInvites' in api).toBe(false);
    expect('createInvite' in api).toBe(false);
  });

  it('GET /api/status is public and returns the single-login status shape', async () => {
    const bootstrapStatus = {
      bootstrap: true,
      appName: 'Grace',
      version: '1.0.0',
      registration: 'bootstrap',
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(bootstrapStatus));
    await expect(api.getStatus()).resolves.toEqual(bootstrapStatus);

    const closedStatus = {
      bootstrap: false,
      appName: 'Grace',
      version: '1.0.0',
      registration: 'closed',
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(closedStatus));
    await expect(api.getStatus()).resolves.toEqual(closedStatus);

    const { url, init } = lastCall(fetchMock);
    expect(url).toBe('/api/status');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(headerOf(init, 'X-Grace-CSRF')).toBeNull();
    expect(headerOf(init, 'Accept')).toBe('application/json');
  });

  it('login posts JSON without CSRF and surfaces invalid_credentials without logging out', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    setCsrfToken('stale-token');
    fetchMock.mockResolvedValueOnce(errorResponse(401, 'invalid_credentials', 'Invalid username or password'));

    const error = await api.login({ username: 'alice', password: 'wrong-password-123!' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: 'invalid_credentials', message: 'Invalid username or password' });
    expect(errorMessage(error)).toBe('Invalid username or password');
    expect(handler).not.toHaveBeenCalled();

    const { url, init } = lastCall(fetchMock);
    expect(url).toBe('/api/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'alice', password: 'wrong-password-123!' });
    expect(headerOf(init, 'Content-Type')).toBe('application/json');
    expect(headerOf(init, 'X-Grace-CSRF')).toBeNull();
  });

  it('createAdministrator posts only username/password to /auth/register (bootstrap, first-run only)', async () => {
    const auth = { user: { id: 'u1', username: 'alice', role: 'admin' }, csrf: 'csrf-1' };
    setCsrfToken('should-not-be-sent');
    fetchMock.mockResolvedValueOnce(jsonResponse(auth, 201));
    await expect(api.createAdministrator({ username: 'alice', password: 'Abcdefgh1234' })).resolves.toEqual(auth);
    const { url, init } = lastCall(fetchMock);
    expect(url).toBe('/api/auth/register');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'alice', password: 'Abcdefgh1234' });
    expect(Object.keys(JSON.parse(String(init.body)))).toEqual(['username', 'password']);
    expect(headerOf(init, 'X-Grace-CSRF')).toBeNull();
  });

  it('surfaces registration_closed when a second account creation is attempted', async () => {
    fetchMock.mockResolvedValueOnce(
      errorResponse(403, 'registration_closed', 'Registration is closed'),
    );
    const error = await api.createAdministrator({ username: 'bob', password: 'Abcdefgh1234' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 403, code: 'registration_closed', message: 'Registration is closed' });
    expect(fallbackErrorMessage(403, 'registration_closed')).toContain('administrator account');
  });

  it('initial /auth/me 401 does not trigger the global logout handler', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValueOnce(errorResponse(401, 'unauthenticated', 'Authentication required'));
    await expect(api.getMe()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('auth-required 401 responses trigger the global handler and throw', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValueOnce(errorResponse(401, 'unauthenticated', 'Authentication required'));
    await expect(api.listDevices()).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('logout POSTs with CSRF and returns ok', async () => {
    setCsrfToken('csrf-out');
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await expect(api.logout()).resolves.toEqual({ ok: true });
    const call = lastCall(fetchMock);
    expect(call.url).toBe('/api/auth/logout');
    expect(call.init.method).toBe('POST');
    expect(headerOf(call.init, 'X-Grace-CSRF')).toBe('csrf-out');
    expect(call.init.credentials).toBe('same-origin');
  });

  it('attaches X-Grace-CSRF to authenticated POST and DELETE requests', async () => {
    setCsrfToken('csrf-abc');
    fetchMock.mockImplementation(async () => jsonResponse({ ok: true }));

    await api.deleteDevice('dev/1');
    let call = lastCall(fetchMock);
    expect(call.url).toBe('/api/devices/dev%2F1');
    expect(call.init.method).toBe('DELETE');
    expect(headerOf(call.init, 'X-Grace-CSRF')).toBe('csrf-abc');

    await api.createPairing();
    call = lastCall(fetchMock);
    expect(call.url).toBe('/api/devices/pairing');
    expect(call.init.method).toBe('POST');
    expect(call.init.body).toBeUndefined();
    expect(headerOf(call.init, 'X-Grace-CSRF')).toBe('csrf-abc');

    await api.changePassword({ currentPassword: 'old', newPassword: 'new' });
    call = lastCall(fetchMock);
    expect(call.url).toBe('/api/auth/password');
    expect(JSON.parse(String(call.init.body))).toEqual({ currentPassword: 'old', newPassword: 'new' });
    expect(headerOf(call.init, 'X-Grace-CSRF')).toBe('csrf-abc');
  });

  it('does not attach CSRF to GET requests', async () => {
    setCsrfToken('csrf-abc');
    fetchMock.mockResolvedValueOnce(jsonResponse({ devices: [] }));
    await api.listDevices();
    expect(headerOf(lastCall(fetchMock).init, 'X-Grace-CSRF')).toBeNull();
  });

  it('has no client method that touches the removed admin invite endpoints', () => {
    const source = Object.values(api).map((fn) => fn.toString()).join('\n');
    expect(source).not.toContain('/admin/invites');
    expect(source).not.toContain('listInvites');
    expect(source).not.toContain('createInvite');
  });

  it('uses a friendly fallback message when the error envelope is missing', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 500 }));
    await expect(api.listDevices()).rejects.toMatchObject({
      status: 500,
      code: 'http_error',
      message: expect.stringContaining('Grace server ran into a problem'),
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'forbidden', message: 'Admins only' } }, 403));
    await expect(api.listAudit()).rejects.toMatchObject({ status: 403, code: 'forbidden', message: 'Admins only' });
  });

  it('converts network failures into an ApiError and rethrows aborts', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const error = await api.getStatus().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: 'network_error' });

    const abort = new DOMException('Aborted', 'AbortError');
    fetchMock.mockRejectedValueOnce(abort);
    const thrown = await api.listDevices().catch((e: unknown) => e);
    expect(thrown).toBe(abort);
    expect(thrown).not.toBeInstanceOf(ApiError);
  });

  it('queries audit events with the requested limit', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ events: [] }));
    await api.listAudit(50);
    expect(lastCall(fetchMock).url).toBe('/api/admin/audit?limit=50');
  });

  it('sendInput POSTs events with CSRF and returns the queued count', async () => {
    setCsrfToken('csrf-input');
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, queued: 2 }));
    const events = [
      { t: 0 as const, a: 1 as const, x: 10, y: 20, b: 0 as const, d: 0 },
      { t: 1 as const, a: 0 as const, c: 65 },
    ];
    await expect(api.sendInput('dev-1', events)).resolves.toEqual({ ok: true, queued: 2 });
    const { url, init } = lastCall(fetchMock);
    expect(url).toBe('/api/devices/dev-1/input');
    expect(init.method).toBe('POST');
    expect(headerOf(init, 'X-Grace-CSRF')).toBe('csrf-input');
    expect(JSON.parse(String(init.body))).toEqual({ events });
  });
});

describe('api.fetchFrame', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setUnauthorizedHandler(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setUnauthorizedHandler(null);
  });

  it('returns kind none for 204 and requests the right after sequence', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(api.fetchFrame('dev-1', 42)).resolves.toEqual({ kind: 'none' });
    const { url, init } = lastCall(fetchMock);
    expect(url).toBe('/api/devices/dev-1/frame?after=42');
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(headerOf(init, 'X-Grace-CSRF')).toBeNull();
  });

  it('parses JPEG bytes and frame headers', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob([bytes], { type: 'image/jpeg' }), {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'X-Grace-Seq': '7',
          'X-Grace-Width': '1920',
          'X-Grace-Height': '1080',
          'Cache-Control': 'no-store',
        },
      }),
    );
    const result = await api.fetchFrame('dev-1', 6);
    expect(result.kind).toBe('frame');
    if (result.kind !== 'frame') throw new Error('expected frame');
    expect(result.seq).toBe(7);
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.blob.size).toBe(bytes.length);
    expect(result.blob.type).toBe('image/jpeg');
  });

  it('throws 404 without triggering the unauthorized handler', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValueOnce(errorResponse(404, 'not_found', 'Device not found'));
    await expect(api.fetchFrame('missing', 0)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('triggers the unauthorized handler on 401', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    fetchMock.mockResolvedValueOnce(errorResponse(401, 'unauthenticated', 'Authentication required'));
    await expect(api.fetchFrame('dev-1', 0)).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('rejects frames with missing sequence headers or non-image bodies', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg', 'X-Grace-Width': '800', 'X-Grace-Height': '600' },
      }),
    );
    await expect(api.fetchFrame('dev-1', 0)).rejects.toMatchObject({ status: 502, code: 'invalid_frame' });

    fetchMock.mockResolvedValueOnce(
      new Response('{"nope":true}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(api.fetchFrame('dev-1', 0)).rejects.toMatchObject({ status: 502, code: 'invalid_frame' });
  });
});
