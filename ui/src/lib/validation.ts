/**
 * Client-side mirrors of the Grace server's credential rules. These are for
 * fast, friendly feedback only — the server always re-validates.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
export const PASSWORD_MIN_BYTES = 12;
export const PASSWORD_MAX_BYTES = 256;

/** 3–32 chars, lowercase letters/digits/underscore/hyphen, starts with a letter. */
export const USERNAME_PATTERN = /^[a-z][a-z0-9_-]{2,31}$/;

/** ASCII control characters the server refuses in passwords (< 0x20 and 0x7f). */
const PASSWORD_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;

/** Error wording mirrors the server's validation messages. */
export const PASSWORD_LENGTH_ERROR = 'Use 12-256 characters.';
export const PASSWORD_CLASSES_ERROR = 'Include at least 3 of: lowercase, uppercase, digit, symbol.';
export const PASSWORD_CONTROL_ERROR = 'Password cannot contain control characters.';

export function validateUsername(raw: string): string | null {
  const username = raw.trim();
  if (!username) return 'Enter a username.';
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    return `Username must be ${USERNAME_MIN}–${USERNAME_MAX} characters long.`;
  }
  if (!/^[a-z]/.test(username)) {
    return 'Username must start with a lowercase letter.';
  }
  if (!USERNAME_PATTERN.test(username)) {
    return 'Use only lowercase letters, numbers, underscores, and hyphens.';
  }
  return null;
}

export interface PasswordClasses {
  lower: boolean;
  upper: boolean;
  digit: boolean;
  symbol: boolean;
  /** Number of character classes present (0–4). */
  count: number;
}

export function passwordClasses(password: string): PasswordClasses {
  const lower = /[a-z]/.test(password);
  const upper = /[A-Z]/.test(password);
  const digit = /[0-9]/.test(password);
  // Like the server, any byte that is not an ASCII letter or digit counts as "other"/symbol.
  const symbol = /[^A-Za-z0-9]/.test(password);
  return { lower, upper, digit, symbol, count: [lower, upper, digit, symbol].filter(Boolean).length };
}

/** True when the password contains an ASCII control character (< 0x20 or 0x7f). */
export function hasControlCharacters(password: string): boolean {
  return PASSWORD_CONTROL_PATTERN.test(password);
}

/** UTF-8 byte length — the API limit is 12–256 bytes, not code points. */
export function passwordByteLength(password: string): number {
  return new TextEncoder().encode(password).length;
}

export interface PasswordRequirements {
  bytes: number;
  lengthOk: boolean;
  classes: PasswordClasses;
  classesOk: boolean;
  hasControlChars: boolean;
  controlCharsOk: boolean;
  valid: boolean;
}

/** Live state for the password requirement hints. */
export function passwordRequirements(password: string): PasswordRequirements {
  const bytes = passwordByteLength(password);
  const classes = passwordClasses(password);
  const lengthOk = bytes >= PASSWORD_MIN_BYTES && bytes <= PASSWORD_MAX_BYTES;
  const classesOk = classes.count >= 3;
  const hasControlChars = hasControlCharacters(password);
  return {
    bytes,
    lengthOk,
    classes,
    classesOk,
    hasControlChars,
    controlCharsOk: !hasControlChars,
    valid: lengthOk && classesOk && !hasControlChars,
  };
}

export function validatePassword(password: string): string | null {
  if (!password) return 'Enter a password.';
  if (hasControlCharacters(password)) return PASSWORD_CONTROL_ERROR;
  const bytes = passwordByteLength(password);
  if (bytes < PASSWORD_MIN_BYTES || bytes > PASSWORD_MAX_BYTES) return PASSWORD_LENGTH_ERROR;
  if (passwordClasses(password).count < 3) return PASSWORD_CLASSES_ERROR;
  return null;
}

export function validatePasswordConfirm(password: string, confirm: string): string | null {
  if (!confirm) return 'Re-enter your password.';
  if (password !== confirm) return 'Passwords do not match.';
  return null;
}
