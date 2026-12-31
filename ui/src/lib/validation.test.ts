import { describe, expect, it } from 'vitest';
import {
  PASSWORD_CLASSES_ERROR,
  PASSWORD_CONTROL_ERROR,
  PASSWORD_LENGTH_ERROR,
  hasControlCharacters,
  passwordByteLength,
  passwordClasses,
  passwordRequirements,
  validatePassword,
  validatePasswordConfirm,
  validateUsername,
} from './validation';

describe('validateUsername', () => {
  it.each(['abc', 'alice', 'alice_01', 'a-b-c', 'a12', 'z'.repeat(32)])('accepts %j', (username) => {
    expect(validateUsername(username)).toBeNull();
  });

  it('trims surrounding whitespace', () => {
    expect(validateUsername('  alice  ')).toBeNull();
  });

  it.each([
    ['', 'Enter a username.'],
    ['ab', '3–32'],
    ['a'.repeat(33), '3–32'],
    ['1alice', 'start with a lowercase letter'],
    ['_alice', 'start with a lowercase letter'],
    ['-alice', 'start with a lowercase letter'],
    ['Alice', 'start with a lowercase letter'],
    ['alice smith', 'lowercase letters, numbers, underscores, and hyphens'],
    ['alice!', 'lowercase letters, numbers, underscores, and hyphens'],
    ['alice.b', 'lowercase letters, numbers, underscores, and hyphens'],
    ['álice', 'start with a lowercase letter'],
  ])('rejects %j', (username, messagePart) => {
    const error = validateUsername(username);
    expect(error).not.toBeNull();
    expect(error).toContain(messagePart);
  });
});

describe('passwordClasses', () => {
  it('detects each character class', () => {
    expect(passwordClasses('')).toEqual({ lower: false, upper: false, digit: false, symbol: false, count: 0 });
    expect(passwordClasses('abcdefghijkl')).toEqual({ lower: true, upper: false, digit: false, symbol: false, count: 1 });
    expect(passwordClasses('Abcdefgh1234')).toEqual({ lower: true, upper: true, digit: true, symbol: false, count: 3 });
    expect(passwordClasses('Abcdefgh12!@')).toEqual({ lower: true, upper: true, digit: true, symbol: true, count: 4 });
    expect(passwordClasses('!@#$%^&*()_+')).toEqual({ lower: false, upper: false, digit: false, symbol: true, count: 1 });
  });

  it('counts UTF-8 bytes rather than code units', () => {
    expect(passwordByteLength('abc')).toBe(3);
    expect(passwordByteLength('é')).toBe(2);
    expect(passwordByteLength('😀')).toBe(4);
  });
});

describe('hasControlCharacters', () => {
  it('matches ASCII control characters (< 0x20 and 0x7f) only', () => {
    expect(hasControlCharacters('abc')).toBe(false);
    expect(hasControlCharacters('Abcdefgh12!@')).toBe(false);
    expect(hasControlCharacters('é😀')).toBe(false);
    expect(hasControlCharacters('abc\ndef')).toBe(true);
    expect(hasControlCharacters('abc\tdef')).toBe(true);
    expect(hasControlCharacters('abc\u0000def')).toBe(true);
    expect(hasControlCharacters('Abcdefgh1234\u007f')).toBe(true);
  });
});

describe('validatePassword', () => {
  it('accepts 12+ characters with any 3 of the 4 classes', () => {
    expect(validatePassword('Abcdefgh1234')).toBeNull();
    expect(validatePassword('abcdefgh123!')).toBeNull();
    expect(validatePassword('ABCDEFGH123!')).toBeNull();
    expect(validatePassword('abcdefghABCD1234')).toBeNull();
    expect(validatePassword('Abcdefgh123!')).toBeNull();
    expect(validatePassword(`Ab1!${'x'.repeat(252)}`)).toBeNull(); // exactly 256 bytes
  });

  it('rejects empty passwords', () => {
    expect(validatePassword('')).toBe('Enter a password.');
  });

  it('rejects passwords outside 12-256 bytes using the server wording', () => {
    expect(validatePassword('Abcdefgh12!')).toBe(PASSWORD_LENGTH_ERROR);
    expect(PASSWORD_LENGTH_ERROR).toBe('Use 12-256 characters.');
    expect(validatePassword('abcdefghijkl')).toBe(PASSWORD_CLASSES_ERROR);
    expect(PASSWORD_CLASSES_ERROR).toBe('Include at least 3 of: lowercase, uppercase, digit, symbol.');
  });

  it('rejects passwords with fewer than 3 classes', () => {
    expect(validatePassword('abcdefghijkl')).toBe(PASSWORD_CLASSES_ERROR);
    expect(validatePassword('abcdefghij12')).toBe(PASSWORD_CLASSES_ERROR);
    expect(validatePassword('ABCDEFGHIJKL')).toBe(PASSWORD_CLASSES_ERROR);
    expect(validatePassword('abcdefghij!@')).toBe(PASSWORD_CLASSES_ERROR);
  });

  it('rejects control characters like the server does', () => {
    expect(validatePassword('Abcdefgh12!\n')).toBe(PASSWORD_CONTROL_ERROR);
    expect(validatePassword('Abcdefgh12\t34')).toBe(PASSWORD_CONTROL_ERROR);
    expect(validatePassword('Abcdefgh12\u000034')).toBe(PASSWORD_CONTROL_ERROR);
    expect(validatePassword('Abcdefgh1234\u007f')).toBe(PASSWORD_CONTROL_ERROR);
    expect(PASSWORD_CONTROL_ERROR).toBe('Password cannot contain control characters.');
  });

  it('rejects passwords longer than 256 bytes', () => {
    expect(validatePassword(`Ab1!${'x'.repeat(253)}`)).toBe(PASSWORD_LENGTH_ERROR);
    // 3 ASCII bytes + 126 two-byte characters = 255 bytes (allowed);
    // adding one more two-byte character pushes it to 257 bytes (rejected).
    expect(validatePassword(`Aa1${'é'.repeat(126)}`)).toBeNull();
    expect(validatePassword(`Aa1${'é'.repeat(127)}`)).toBe(PASSWORD_LENGTH_ERROR);
  });
});

describe('passwordRequirements', () => {
  it('tracks length, class and control-character requirements live', () => {
    expect(passwordRequirements('')).toMatchObject({
      lengthOk: false,
      classesOk: false,
      hasControlChars: false,
      controlCharsOk: true,
      valid: false,
    });
    expect(passwordRequirements('abcdefghijkl')).toMatchObject({ lengthOk: true, classesOk: false, valid: false });
    expect(passwordRequirements('Abcdefgh1234')).toMatchObject({
      lengthOk: true,
      classesOk: true,
      controlCharsOk: true,
      valid: true,
    });
    expect(passwordRequirements('Abcdefgh123\n')).toMatchObject({
      lengthOk: true,
      classesOk: true,
      hasControlChars: true,
      controlCharsOk: false,
      valid: false,
    });
    const req = passwordRequirements('Abcdefgh12!@');
    expect(req.classes).toMatchObject({ lower: true, upper: true, digit: true, symbol: true, count: 4 });
  });
});

describe('validatePasswordConfirm', () => {
  it('requires a matching confirmation', () => {
    expect(validatePasswordConfirm('Abcdefgh1234', '')).toBe('Re-enter your password.');
    expect(validatePasswordConfirm('Abcdefgh1234', 'Abcdefgh123')).toBe('Passwords do not match.');
    expect(validatePasswordConfirm('Abcdefgh1234', 'Abcdefgh1234')).toBeNull();
  });
});
