/**
 * Typed HTTP client for the Grace API (see API.md).
 *
 * - All requests are same-origin with `credentials: 'same-origin'`.
 * - The session cookie is HttpOnly and never touched from JS; the CSRF token
 *   lives in memory only and is attached to every authenticated mutation.
 * - A 401 on an auth-required call invokes a single global handler so the app
 *   can drop its in-memory session and return to the sign-in screen.
 */

const API_BASE = '/api';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Contract types
// ---------------------------------------------------------------------------

export type Role = 'admin' | 'member';

export interface User {
  id: string;
  username: string;
  role: Role;
  createdAt?: number | string;
}

export interface StatusResponse {
  bootstrap: boolean;
  appName: string;
  version: string;
  /** 'bootstrap' while no account exists; 'closed' once the single administrator exists. */
  registration: 'bootstrap' | 'closed';
}

export interface AuthResponse {
  user: User;
  csrf: string;
}

/** First-run administrator creation. The server rejects this once an account exists. */
export interface CreateAdministratorRequest {
  username: string;
  password: string;
}

export interface OkResponse {
  ok: true;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface Device {
  id: string;
  name: string;
  os: string;
  online: boolean;
  createdAt: number;
  lastSeen: number;
  width: number;
  height: number;
  seq: number;
}

export interface DevicesResponse {
  devices: Device[];
}

export interface PairingResponse {
  code: string;
  expiresAt: number;
}

export interface AuditEvent {
  at: number;
  username: string;
  action: string;
  detail: string;
}

export interface AuditResponse {
  events: AuditEvent[];
}

export type FrameResult =
  | { kind: 'frame'; blob: Blob; seq: number; width: number; height: number }
  | { kind: 'none' };

export type { RemoteInputEvent } from './input';
import type { RemoteInputEvent } from './input';

// ---------------------------------------------------------------------------
// In-memory session state
// ---------------------------------------------------------------------------

let csrfToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getCsrfToken(): string | null {
  return csrfToken;
}

/** Register the callback fired when an auth-required request returns 401. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function fallbackErrorMessage(status: number, code = ''): string {
  switch (code) {
    case 'invalid_credentials':
      return 'Invalid username or password.';
    case 'rate_limited':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'unauthenticated':
      return 'Your session has expired. Please sign in again.';
    case 'invalid_pairing':
      return 'That pairing code is invalid or has expired.';
    case 'registration_closed':
      return 'This server already has its administrator account. Sign in instead.';
    case 'network_error':
      return 'Unable to reach the Grace server. Check your connection and try again.';
    default:
      break;
  }
  switch (status) {
    case 400:
      return 'That request could not be completed. Check the details and try again.';
    case 401:
      return 'Your session has expired. Please sign in again.';
    case 403:
      return 'You do not have permission to do that.';
    case 404:
      return 'We could not find what you were looking for.';
    case 409:
      return 'That action conflicts with the current state. Please refresh and try again.';
    case 413:
      return 'That request is too large.';
    case 429:
      return 'Too many attempts. Please wait a few minutes and try again.';
    default:
      return status >= 500
        ? 'The Grace server ran into a problem. Please try again in a moment.'
        : 'Something went wrong. Please try again.';
  }
}

function extractError(parsed: unknown, status: number): { code: string; message: string } {
  let code = 'http_error';
  let message = '';
  if (typeof parsed === 'object' && parsed !== null) {
    const envelope = (parsed as { error?: unknown }).error;
    if (typeof envelope === 'object' && envelope !== null) {
      const rawCode = (envelope as { code?: unknown }).code;
      const rawMessage = (envelope as { message?: unknown }).message;
      if (typeof rawCode === 'string' && rawCode.trim()) code = rawCode;
      if (typeof rawMessage === 'string' && rawMessage.trim()) message = rawMessage.trim();
    }
  }
  if (!message) message = fallbackErrorMessage(status, code);
  return { code, message };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** Convert any thrown value into a friendly, user-presentable message. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Please try again.';
}

// ---------------------------------------------------------------------------
// JSON transport
// ---------------------------------------------------------------------------

type HttpMethod = 'GET' | 'POST' | 'DELETE' | 'PATCH';

interface RequestOptions {
  method?: HttpMethod;
  body?: unknown;
  /** Auth-required request (default true): adds CSRF to mutations, handles 401. */
  auth?: boolean;
  /** Set false for calls where a 401 is an expected outcome (initial /auth/me). */
  triggerUnauthorizedOn401?: boolean;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const auth = options.auth !== false;
  const mutating = method !== 'GET';

  const headers = new Headers();
  headers.set('Accept', 'application/json');
  if (auth && mutating) {
    headers.set('X-Grace-CSRF', csrfToken ?? '');
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError(0, 'network_error', fallbackErrorMessage(0, 'network_error'));
  }

  if (response.status === 204) return undefined as T;

  let raw = '';
  try {
    raw = await response.text();
  } catch (error) {
    if (isAbortError(error)) throw error;
    raw = '';
  }

  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const { code, message } = extractError(parsed, response.status);
    if (response.status === 401 && auth && options.triggerUnauthorizedOn401 !== false) {
      unauthorizedHandler?.();
    }
    throw new ApiError(response.status, code, message);
  }

  if (parsed === null) {
    if (!raw) return undefined as T;
    throw new ApiError(response.status, 'invalid_response', 'The Grace server returned an unexpected response.');
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// Frames (binary transport)
// ---------------------------------------------------------------------------

async function fetchFrame(deviceId: string, after: number, signal?: AbortSignal): Promise<FrameResult> {
  const url = `${API_BASE}/devices/${encodeURIComponent(deviceId)}/frame?after=${encodeURIComponent(String(after))}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'image/jpeg' },
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError(0, 'network_error', fallbackErrorMessage(0, 'network_error'));
  }

  if (response.status === 204) return { kind: 'none' };

  if (!response.ok) {
    let parsed: unknown = null;
    try {
      const text = await response.text();
      if (text) parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
    const { code, message } = extractError(parsed, response.status);
    if (response.status === 401) unauthorizedHandler?.();
    throw new ApiError(response.status, code, message);
  }

  const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
  if (!contentType.startsWith('image/')) {
    throw new ApiError(502, 'invalid_frame', 'The Grace server returned an unexpected frame.');
  }

  const seqHeader = response.headers.get('X-Grace-Seq');
  const widthHeader = response.headers.get('X-Grace-Width');
  const heightHeader = response.headers.get('X-Grace-Height');
  const seq = seqHeader === null || seqHeader.trim() === '' ? NaN : Number(seqHeader);
  const width = widthHeader === null || widthHeader.trim() === '' ? NaN : Number(widthHeader);
  const height = heightHeader === null || heightHeader.trim() === '' ? NaN : Number(heightHeader);

  let blob: Blob;
  try {
    blob = await response.blob();
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError(0, 'network_error', fallbackErrorMessage(0, 'network_error'));
  }

  if (!Number.isFinite(seq) || seq < 0) {
    throw new ApiError(502, 'invalid_frame', 'The Grace server sent an invalid frame.');
  }
  if (blob.size === 0) {
    throw new ApiError(502, 'invalid_frame', 'The Grace server sent an empty frame.');
  }

  return {
    kind: 'frame',
    blob,
    seq,
    width: Number.isFinite(width) && width > 0 ? width : 0,
    height: Number.isFinite(height) && height > 0 ? height : 0,
  };
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

export const api = {
  // Public + auth lifecycle --------------------------------------------------
  getStatus(signal?: AbortSignal): Promise<StatusResponse> {
    return request<StatusResponse>('/status', { auth: false, signal });
  },

  getMe(): Promise<AuthResponse> {
    return request<AuthResponse>('/auth/me', { triggerUnauthorizedOn401: false });
  },

  login(body: { username: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>('/auth/login', { method: 'POST', body, auth: false });
  },

  /**
   * First-run only: creates the single administrator account. The UI only
   * calls this while `/api/status` reports `bootstrap: true`; the server
   * rejects any later call with 403 `registration_closed`.
   */
  createAdministrator(body: CreateAdministratorRequest): Promise<AuthResponse> {
    return request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: { username: body.username, password: body.password },
      auth: false,
    });
  },

  logout(): Promise<OkResponse> {
    return request<OkResponse>('/auth/logout', { method: 'POST' });
  },

  changePassword(body: ChangePasswordRequest): Promise<OkResponse> {
    return request<OkResponse>('/auth/password', { method: 'POST', body });
  },

  // Devices ------------------------------------------------------------------
  listDevices(signal?: AbortSignal): Promise<DevicesResponse> {
    return request<DevicesResponse>('/devices', { signal });
  },

  createPairing(): Promise<PairingResponse> {
    return request<PairingResponse>('/devices/pairing', { method: 'POST' });
  },

  deleteDevice(id: string): Promise<OkResponse> {
    return request<OkResponse>(`/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  fetchFrame,

  sendInput(id: string, events: RemoteInputEvent[], signal?: AbortSignal): Promise<{ ok: true; queued: number }> {
    return request<{ ok: true; queued: number }>(`/devices/${encodeURIComponent(id)}/input`, {
      method: 'POST',
      body: { events },
      signal,
    });
  },

  // Admin --------------------------------------------------------------------
  listAudit(limit = 100, signal?: AbortSignal): Promise<AuditResponse> {
    return request<AuditResponse>(`/admin/audit?limit=${encodeURIComponent(String(limit))}`, { signal });
  },
};
