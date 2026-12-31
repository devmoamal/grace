import { describe, expect, it } from 'vitest';
import {
  epochToMillis,
  estimateFps,
  formatCountdown,
  formatDate,
  formatDateTime,
  formatDimensions,
  formatMemberSince,
  formatOs,
  formatRelativeTime,
  pluralize,
  roleDescription,
  roleLabel,
} from './format';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOW_MS = 1_800_000_000_000; // 2027-01-15T08:00:00Z
const NOW_SECONDS = NOW_MS / 1000;

describe('epochToMillis', () => {
  it('treats 10-digit timestamps as seconds and 13-digit ones as milliseconds', () => {
    expect(epochToMillis(1_767_000_000)).toBe(1_767_000_000_000);
    expect(epochToMillis(1_767_000_000_000)).toBe(1_767_000_000_000);
  });

  it('returns 0 for missing or invalid values', () => {
    expect(epochToMillis(0)).toBe(0);
    expect(epochToMillis(-5)).toBe(0);
    expect(epochToMillis(Number.NaN)).toBe(0);
    expect(epochToMillis(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('formatRelativeTime', () => {
  it.each([
    [0, 'just now'],
    [4, 'just now'],
    [5, '5s ago'],
    [59, '59s ago'],
    [60, '1m ago'],
    [125, '2m ago'],
    [3599, '59m ago'],
    [3600, '1h ago'],
    [86_399, '23h ago'],
    [86_400, '1d ago'],
    [6 * 86_400 + 10, '6d ago'],
  ])('formats an age of %is as %s', (ageSeconds, expected) => {
    expect(formatRelativeTime(NOW_SECONDS - ageSeconds, NOW_MS)).toBe(expected);
  });

  it('treats future timestamps as just now (clock skew)', () => {
    expect(formatRelativeTime(NOW_SECONDS + 30, NOW_MS)).toBe('just now');
  });

  it('returns Never for missing timestamps', () => {
    expect(formatRelativeTime(0, NOW_MS)).toBe('Never');
    expect(formatRelativeTime(Number.NaN, NOW_MS)).toBe('Never');
  });

  it('shows a short date after a week', () => {
    const ts = Date.UTC(2026, 2, 15, 12, 0, 0) / 1000;
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const local = new Date(ts * 1000);
    const expected = `${MONTHS[local.getMonth()]} ${local.getDate()}`;
    expect(formatRelativeTime(ts, now)).toBe(expected);
  });

  it('includes the year for dates from another year', () => {
    const ts = Date.UTC(2024, 2, 15, 12, 0, 0) / 1000;
    const now = Date.UTC(2026, 11, 31, 12, 0, 0);
    const local = new Date(ts * 1000);
    const expected = `${MONTHS[local.getMonth()]} ${local.getDate()}, ${local.getFullYear()}`;
    expect(formatRelativeTime(ts, now)).toBe(expected);
  });
});

describe('formatCountdown', () => {
  it.each([
    [-500, '0:00'],
    [0, '0:00'],
    [1, '0:01'],
    [999, '0:01'],
    [59_000, '0:59'],
    [60_000, '1:00'],
    [299_000, '4:59'],
    [300_000, '5:00'],
    [3_600_000, '60:00'],
  ])('formats %ims as %s', (ms, expected) => {
    expect(formatCountdown(ms)).toBe(expected);
  });

  it('handles invalid input', () => {
    expect(formatCountdown(Number.NaN)).toBe('0:00');
    expect(formatCountdown(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('formatOs', () => {
  it.each([
    ['linux', 'Linux'],
    ['Linux', 'Linux'],
    ['darwin', 'macOS'],
    ['macos', 'macOS'],
    ['macOS', 'macOS'],
    ['win32', 'Windows'],
    ['windows', 'Windows'],
    ['freebsd', 'FreeBSD'],
    ['plan9', 'Plan9'],
    ['', 'Unknown OS'],
    [null, 'Unknown OS'],
    [undefined, 'Unknown OS'],
  ])('formats %j as %s', (input, expected) => {
    expect(formatOs(input)).toBe(expected);
  });
});

describe('formatDimensions', () => {
  it('formats valid dimensions with a multiplication sign', () => {
    expect(formatDimensions(1920, 1080)).toBe('1920 × 1080');
    expect(formatDimensions(1366.4, 768.6)).toBe('1366 × 769');
  });

  it('returns a dash when dimensions are unknown', () => {
    expect(formatDimensions(0, 0)).toBe('—');
    expect(formatDimensions(-1, 100)).toBe('—');
    expect(formatDimensions(Number.NaN, 100)).toBe('—');
  });
});

describe('date and time formatting', () => {
  const ts = Date.UTC(2026, 11, 31, 14, 5, 0) / 1000;

  it('formats dates and date-times in US English style', () => {
    expect(formatDate(ts)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    expect(formatDateTime(ts)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2}$/);
    expect(formatDate(ts)).toContain('2026');
  });

  it('returns a dash for missing values', () => {
    expect(formatDate(0)).toBe('—');
    expect(formatDateTime(Number.NaN)).toBe('—');
  });

  it('handles member-since values given as epoch or strings', () => {
    expect(formatMemberSince(ts)).toBe(formatDate(ts));
    expect(formatMemberSince(String(ts))).toBe(formatDate(ts));
    expect(formatMemberSince('2026-12-31T12:00:00Z')).toMatch(/\d{4}/);
    expect(formatMemberSince(null)).toBeNull();
    expect(formatMemberSince('')).toBeNull();
    expect(formatMemberSince('not-a-date')).toBeNull();
    expect(formatMemberSince(0)).toBeNull();
  });
});

describe('estimateFps', () => {
  const steady = (fps: number, count: number, start = 0) =>
    Array.from({ length: count }, (_, index) => start + (index * 1000) / fps);

  it('estimates a steady stream accurately', () => {
    const frames = steady(10, 22); // 0..2100ms every 100ms
    expect(estimateFps(frames, 2050)).toBe(10);
  });

  it('estimates higher frame rates', () => {
    const frames = steady(20, 50);
    expect(estimateFps(frames, 2450)).toBe(20);
  });

  it('returns 0 with fewer than two frames', () => {
    expect(estimateFps([], 1000)).toBe(0);
    expect(estimateFps([100], 1200)).toBe(0);
  });

  it('decays and eventually reaches 0 when frames stop', () => {
    const frames = steady(10, 11, 0); // frames 0..1000
    expect(estimateFps(frames, 1500)).toBe(10);
    expect(estimateFps(frames, 3500)).toBe(0);
  });

  it('ignores frames older than the window', () => {
    const frames = [0, 100, 200, 3000, 3100];
    expect(estimateFps(frames, 3150, 2000)).toBe(10);
  });
});

describe('role and plural helpers', () => {
  it('labels roles', () => {
    expect(roleLabel('admin')).toBe('Admin');
    expect(roleLabel('member')).toBe('Member');
    expect(roleLabel('auditor')).toBe('Auditor');
    expect(roleDescription('admin')).toContain('Administrator');
    expect(roleDescription('member')).toContain('Member');
  });

  it('pluralizes', () => {
    expect(pluralize(1, 'device')).toBe('1 device');
    expect(pluralize(2, 'device')).toBe('2 devices');
    expect(pluralize(0, 'event')).toBe('0 events');
  });
});
