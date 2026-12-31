import { describe, expect, it } from 'vitest';
import { KEY_CODES, isModifierCode, isPrintableCode, keyToCode } from './keys';

describe('keyToCode — printable ASCII', () => {
  it.each([
    ['a', 97],
    ['z', 122],
    ['A', 65],
    ['Z', 90],
    ['0', 48],
    ['9', 57],
    [' ', 32],
    ['!', 33],
    ['"', 34],
    ['#', 35],
    ['/', 47],
    [':', 58],
    ['@', 64],
    ['[', 91],
    ['`', 96],
    ['{', 123],
    ['~', 126],
  ])('maps %j to ASCII %i', (key, expected) => {
    expect(keyToCode(key, '', 0)).toBe(expected);
  });

  it('uses the produced character, so Shift and CapsLock apply', () => {
    expect(keyToCode('a', 'KeyA', 0)).toBe(97);
    expect(keyToCode('A', 'KeyA', 0)).toBe(65);
    expect(keyToCode('!', 'Digit1', 0)).toBe(33);
    expect(keyToCode('?', 'Slash', 0)).toBe(63);
  });

  it('keeps numpad digits that produce ASCII', () => {
    expect(keyToCode('5', 'Numpad5', 3)).toBe(53);
    expect(keyToCode('+', 'NumpadAdd', 3)).toBe(43);
  });

  it('rejects non-ASCII and unknown characters', () => {
    expect(keyToCode('é', 'KeyE', 0)).toBeNull();
    expect(keyToCode('€', 'Digit5', 0)).toBeNull();
    expect(keyToCode('中', '', 0)).toBeNull();
    expect(keyToCode('😀', '', 0)).toBeNull();
    expect(keyToCode('\u007f', '', 0)).toBeNull();
    expect(keyToCode('\n', '', 0)).toBeNull();
    expect(keyToCode('Clear', 'Numpad5', 3)).toBeNull();
    expect(keyToCode('Unidentified', 'Unidentified', 0)).toBeNull();
    expect(keyToCode('', '', 0)).toBeNull();
  });
});

describe('keyToCode — special keys match grace_platform.h', () => {
  const specials: Array<[string, string, number]> = [
    ['Enter', 'Enter', 0x100],
    ['Enter', 'NumpadEnter', 0x12d],
    ['Escape', 'Escape', 0x101],
    ['Tab', 'Tab', 0x102],
    ['Backspace', 'Backspace', 0x103],
    ['Delete', 'Delete', 0x104],
    ['Insert', 'Insert', 0x105],
    ['Home', 'Home', 0x106],
    ['End', 'End', 0x107],
    ['PageUp', 'PageUp', 0x108],
    ['PageDown', 'PageDown', 0x109],
    ['ArrowLeft', 'ArrowLeft', 0x10a],
    ['ArrowRight', 'ArrowRight', 0x10b],
    ['ArrowUp', 'ArrowUp', 0x10c],
    ['ArrowDown', 'ArrowDown', 0x10d],
    ['F1', 'F1', 0x110],
    ['F2', 'F2', 0x111],
    ['F3', 'F3', 0x112],
    ['F4', 'F4', 0x113],
    ['F5', 'F5', 0x114],
    ['F6', 'F6', 0x115],
    ['F7', 'F7', 0x116],
    ['F8', 'F8', 0x117],
    ['F9', 'F9', 0x118],
    ['F10', 'F10', 0x119],
    ['F11', 'F11', 0x11a],
    ['F12', 'F12', 0x11b],
    ['Shift', 'ShiftLeft', 0x120],
    ['Shift', 'ShiftRight', 0x121],
    ['Control', 'ControlLeft', 0x122],
    ['Control', 'ControlRight', 0x123],
    ['Alt', 'AltLeft', 0x124],
    ['Alt', 'AltRight', 0x125],
    ['Meta', 'MetaLeft', 0x126],
    ['Meta', 'MetaRight', 0x127],
    ['CapsLock', 'CapsLock', 0x128],
    ['PrintScreen', 'PrintScreen', 0x129],
    ['ScrollLock', 'ScrollLock', 0x12a],
    ['Pause', 'Pause', 0x12b],
    ['ContextMenu', 'ContextMenu', 0x12c],
  ];

  it.each(specials)('maps %s / %s to 0x%s', (key, code, expected) => {
    expect(keyToCode(key, code, 0)).toBe(expected);
  });

  it('matches the header constants numerically', () => {
    expect(KEY_CODES.ENTER).toBe(0x100);
    expect(KEY_CODES.ESCAPE).toBe(0x101);
    expect(KEY_CODES.TAB).toBe(0x102);
    expect(KEY_CODES.DOWN).toBe(0x10d);
    expect(KEY_CODES.F1).toBe(0x110);
    expect(KEY_CODES.F12).toBe(0x11b);
    expect(KEY_CODES.SHIFT_LEFT).toBe(0x120);
    expect(KEY_CODES.META_RIGHT).toBe(0x127);
    expect(KEY_CODES.CAPS_LOCK).toBe(0x128);
    expect(KEY_CODES.NUMPAD_ENTER).toBe(0x12d);
  });

  it('maps NumpadEnter to its own code even though key is "Enter"', () => {
    expect(keyToCode('Enter', 'NumpadEnter', 3)).toBe(0x12d);
    expect(keyToCode('Enter', 'Enter', 0)).toBe(0x100);
  });

  it('falls back to key names when code is missing', () => {
    expect(keyToCode('Escape', '', 0)).toBe(0x101);
    expect(keyToCode('Esc', '', 0)).toBe(0x101);
    expect(keyToCode('F5', '', 0)).toBe(0x114);
    expect(keyToCode('PageDown', '', 0)).toBe(0x109);
    expect(keyToCode('ContextMenu', '', 0)).toBe(0x12c);
  });

  it('maps left and right modifiers using KeyboardEvent.code', () => {
    expect(keyToCode('Shift', 'ShiftLeft', 1)).toBe(0x120);
    expect(keyToCode('Shift', 'ShiftRight', 2)).toBe(0x121);
    expect(keyToCode('Control', 'ControlLeft', 1)).toBe(0x122);
    expect(keyToCode('Control', 'ControlRight', 2)).toBe(0x123);
    expect(keyToCode('Alt', 'AltLeft', 1)).toBe(0x124);
    expect(keyToCode('Alt', 'AltRight', 2)).toBe(0x125);
    expect(keyToCode('Meta', 'MetaLeft', 1)).toBe(0x126);
    expect(keyToCode('Meta', 'MetaRight', 2)).toBe(0x127);
    // code wins over a mismatched location value
    expect(keyToCode('Shift', 'ShiftRight', 1)).toBe(0x121);
  });

  it('falls back to location for modifiers without a side-specific code', () => {
    expect(keyToCode('Shift', '', 1)).toBe(0x120);
    expect(keyToCode('Shift', '', 2)).toBe(0x121);
    expect(keyToCode('Shift', '', 0)).toBe(0x120);
    expect(keyToCode('Control', '', 2)).toBe(0x123);
    expect(keyToCode('Alt', '', 1)).toBe(0x124);
    expect(keyToCode('Alt', '', 2)).toBe(0x125);
    expect(keyToCode('Meta', '', 1)).toBe(0x126);
    expect(keyToCode('Meta', '', 2)).toBe(0x127);
    expect(keyToCode('OS', '', 2)).toBe(0x127);
    expect(keyToCode('OS', '', 1)).toBe(0x126);
  });

  it('returns null for keys outside the portable set', () => {
    expect(keyToCode('F13', 'F13', 0)).toBeNull();
    expect(keyToCode('MediaPlayPause', 'MediaPlayPause', 0)).toBeNull();
    expect(keyToCode('AudioVolumeUp', 'AudioVolumeUp', 0)).toBeNull();
    expect(keyToCode('Process', 'Process', 0)).toBeNull();
    expect(keyToCode('NumLock', 'NumLock', 0)).toBeNull();
    expect(keyToCode('AltGraph', 'AltRight', 0)).toBe(0x125);
    expect(keyToCode('Hyper', 'MetaLeft', 0)).toBe(0x126);
  });
});

describe('code classification', () => {
  it('recognises modifier codes only in 0x120..0x127', () => {
    for (let code = 0x120; code <= 0x127; code += 1) {
      expect(isModifierCode(code)).toBe(true);
    }
    expect(isModifierCode(0x11f)).toBe(false);
    expect(isModifierCode(0x128)).toBe(false);
    expect(isModifierCode(0x12d)).toBe(false);
    expect(isModifierCode(0x100)).toBe(false);
    expect(isModifierCode(97)).toBe(false);
  });

  it('recognises printable ASCII codes', () => {
    expect(isPrintableCode(32)).toBe(true);
    expect(isPrintableCode(126)).toBe(true);
    expect(isPrintableCode(65)).toBe(true);
    expect(isPrintableCode(31)).toBe(false);
    expect(isPrintableCode(127)).toBe(false);
    expect(isPrintableCode(0x100)).toBe(false);
    expect(isPrintableCode(65.5)).toBe(false);
  });
});
