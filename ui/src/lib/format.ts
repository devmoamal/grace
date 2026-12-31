/**
 * Pure formatting helpers used across the dashboard, admin tables and viewer.
 * Everything that depends on "now" accepts it explicitly so the helpers are
 * deterministic and easy to unit test.
 */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const DATE_TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Grace timestamps are epoch seconds (devices, audit events). Some endpoints
 * leave the unit unspecified, so accept epoch milliseconds as well.
 */
export function epochToMillis(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1e11 ? value : value * 1000;
}

function shortDate(ms: number, nowMs: number): string {
  const date = new Date(ms);
  const now = new Date(nowMs);
  const label = `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === now.getFullYear() ? label : `${label}, ${date.getFullYear()}`;
}

/** "just now", "12s ago", "3m ago", "2h ago", "4d ago", then "Dec 12". */
export function formatRelativeTime(epochSeconds: number, nowMs: number = Date.now()): string {
  const ms = epochToMillis(epochSeconds);
  if (ms === 0) return 'Never';
  const diffMs = Math.max(0, nowMs - ms);
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return shortDate(ms, nowMs);
}

/** "Dec 31, 2026" in the viewer's local timezone, or "—" for missing values. */
export function formatDate(epochSeconds: number): string {
  const ms = epochToMillis(epochSeconds);
  if (ms === 0) return '—';
  return DATE_FORMAT.format(new Date(ms));
}

/** "Dec 31, 2026, 14:05" in the viewer's local timezone, or "—". */
export function formatDateTime(epochSeconds: number): string {
  const ms = epochToMillis(epochSeconds);
  if (ms === 0) return '—';
  return DATE_TIME_FORMAT.format(new Date(ms));
}

/** "Member since" label for the account dialog; accepts epoch or ISO strings. */
export function formatMemberSince(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    const ms = epochToMillis(value);
    return ms === 0 ? null : formatDate(ms);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const ms = epochToMillis(Number(trimmed));
    return ms === 0 ? null : formatDate(ms);
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : formatDate(parsed);
}

/** Countdown as m:ss using ceiling seconds, clamped at 0:00. */
export function formatCountdown(msRemaining: number): string {
  if (!Number.isFinite(msRemaining) || msRemaining <= 0) return '0:00';
  const totalSeconds = Math.ceil(msRemaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Human friendly operating system name for device cards. */
export function formatOs(os: string | null | undefined): string {
  const raw = (os ?? '').trim().toLowerCase();
  if (!raw) return 'Unknown OS';
  switch (raw) {
    case 'linux':
    case 'gnu/linux':
      return 'Linux';
    case 'macos':
    case 'mac':
    case 'darwin':
    case 'osx':
    case 'mac os x':
      return 'macOS';
    case 'windows':
    case 'win':
    case 'win32':
    case 'windows_nt':
      return 'Windows';
    case 'freebsd':
      return 'FreeBSD';
    case 'chromeos':
    case 'chrome os':
      return 'ChromeOS';
    default:
      return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
}

/** "1920 × 1080" or "—" when the remote dimensions are not known yet. */
export function formatDimensions(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return '—';
  return `${Math.round(width)} × ${Math.round(height)}`;
}

/**
 * Estimate live frames per second from frame arrival timestamps (ms).
 * Frames older than `windowMs` are ignored so the rate decays to 0 when
 * frames stop arriving.
 */
export function estimateFps(timestamps: readonly number[], nowMs: number, windowMs = 2000): number {
  if (!(windowMs > 0) || timestamps.length === 0) return 0;
  let count = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const timestamp of timestamps) {
    if (!Number.isFinite(timestamp)) continue;
    if (timestamp <= nowMs && nowMs - timestamp <= windowMs) {
      count += 1;
      if (timestamp < first) first = timestamp;
      if (timestamp > last) last = timestamp;
    }
  }
  if (count < 2) return 0;
  if (nowMs - first >= windowMs) {
    // count - 1 intervals fit inside the window span.
    return Math.round(((count - 1) * 1000) / windowMs);
  }
  const gap = last - first;
  if (gap <= 0) return 0;
  return Math.round(((count - 1) * 1000) / gap);
}

export function roleLabel(role: string): string {
  switch (role) {
    case 'admin':
      return 'Admin';
    case 'member':
      return 'Member';
    default:
      return role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Member';
  }
}

export function roleDescription(role: string): string {
  if (role === 'admin') {
    return 'Administrator — can pair devices, connect to them, and view activity.';
  }
  return 'Member — can view and connect to paired devices.';
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
