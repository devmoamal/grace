/**
 * Portable keyboard codes shared with the Grace desktop agent.
 *
 * This table mirrors `desktop/platform/grace_platform.h` exactly:
 *   - printable ASCII 32..126 is sent as its character code (the character
 *     actually produced, so Shift/CapsLock/layout effects are already applied)
 *   - everything else uses the GRACE_KEY_* values in the 0x100..0x12d range.
 */

export const KEY_CODES = {
  ENTER: 0x100,
  ESCAPE: 0x101,
  TAB: 0x102,
  BACKSPACE: 0x103,
  DELETE: 0x104,
  INSERT: 0x105,
  HOME: 0x106,
  END: 0x107,
  PAGE_UP: 0x108,
  PAGE_DOWN: 0x109,
  LEFT: 0x10a,
  RIGHT: 0x10b,
  UP: 0x10c,
  DOWN: 0x10d,
  F1: 0x110,
  F2: 0x111,
  F3: 0x112,
  F4: 0x113,
  F5: 0x114,
  F6: 0x115,
  F7: 0x116,
  F8: 0x117,
  F9: 0x118,
  F10: 0x119,
  F11: 0x11a,
  F12: 0x11b,
  SHIFT_LEFT: 0x120,
  SHIFT_RIGHT: 0x121,
  CONTROL_LEFT: 0x122,
  CONTROL_RIGHT: 0x123,
  ALT_LEFT: 0x124,
  ALT_RIGHT: 0x125,
  META_LEFT: 0x126,
  META_RIGHT: 0x127,
  CAPS_LOCK: 0x128,
  PRINT_SCREEN: 0x129,
  SCROLL_LOCK: 0x12a,
  PAUSE: 0x12b,
  CONTEXT_MENU: 0x12c,
  NUMPAD_ENTER: 0x12d,
} as const;

/**
 * Physical keys (`KeyboardEvent.code`) that have a fixed portable code.
 * `NumpadEnter` must win over `Enter` for the keydown event produced on the
 * numpad, which is why code is consulted before the produced character.
 */
const CODE_MAP: Readonly<Record<string, number>> = {
  Enter: KEY_CODES.ENTER,
  NumpadEnter: KEY_CODES.NUMPAD_ENTER,
  Escape: KEY_CODES.ESCAPE,
  Tab: KEY_CODES.TAB,
  Backspace: KEY_CODES.BACKSPACE,
  Delete: KEY_CODES.DELETE,
  Insert: KEY_CODES.INSERT,
  Home: KEY_CODES.HOME,
  End: KEY_CODES.END,
  PageUp: KEY_CODES.PAGE_UP,
  PageDown: KEY_CODES.PAGE_DOWN,
  ArrowLeft: KEY_CODES.LEFT,
  ArrowRight: KEY_CODES.RIGHT,
  ArrowUp: KEY_CODES.UP,
  ArrowDown: KEY_CODES.DOWN,
  F1: KEY_CODES.F1,
  F2: KEY_CODES.F2,
  F3: KEY_CODES.F3,
  F4: KEY_CODES.F4,
  F5: KEY_CODES.F5,
  F6: KEY_CODES.F6,
  F7: KEY_CODES.F7,
  F8: KEY_CODES.F8,
  F9: KEY_CODES.F9,
  F10: KEY_CODES.F10,
  F11: KEY_CODES.F11,
  F12: KEY_CODES.F12,
  ShiftLeft: KEY_CODES.SHIFT_LEFT,
  ShiftRight: KEY_CODES.SHIFT_RIGHT,
  ControlLeft: KEY_CODES.CONTROL_LEFT,
  ControlRight: KEY_CODES.CONTROL_RIGHT,
  AltLeft: KEY_CODES.ALT_LEFT,
  AltRight: KEY_CODES.ALT_RIGHT,
  MetaLeft: KEY_CODES.META_LEFT,
  MetaRight: KEY_CODES.META_RIGHT,
  CapsLock: KEY_CODES.CAPS_LOCK,
  PrintScreen: KEY_CODES.PRINT_SCREEN,
  ScrollLock: KEY_CODES.SCROLL_LOCK,
  Pause: KEY_CODES.PAUSE,
  ContextMenu: KEY_CODES.CONTEXT_MENU,
};

/** Fallback for environments or synthetic events without a useful `code`. */
const KEY_MAP: Readonly<Record<string, number>> = {
  Enter: KEY_CODES.ENTER,
  Escape: KEY_CODES.ESCAPE,
  Esc: KEY_CODES.ESCAPE,
  Tab: KEY_CODES.TAB,
  Backspace: KEY_CODES.BACKSPACE,
  Delete: KEY_CODES.DELETE,
  Insert: KEY_CODES.INSERT,
  Home: KEY_CODES.HOME,
  End: KEY_CODES.END,
  PageUp: KEY_CODES.PAGE_UP,
  PageDown: KEY_CODES.PAGE_DOWN,
  ArrowLeft: KEY_CODES.LEFT,
  ArrowRight: KEY_CODES.RIGHT,
  ArrowUp: KEY_CODES.UP,
  ArrowDown: KEY_CODES.DOWN,
  F1: KEY_CODES.F1,
  F2: KEY_CODES.F2,
  F3: KEY_CODES.F3,
  F4: KEY_CODES.F4,
  F5: KEY_CODES.F5,
  F6: KEY_CODES.F6,
  F7: KEY_CODES.F7,
  F8: KEY_CODES.F8,
  F9: KEY_CODES.F9,
  F10: KEY_CODES.F10,
  F11: KEY_CODES.F11,
  F12: KEY_CODES.F12,
  CapsLock: KEY_CODES.CAPS_LOCK,
  PrintScreen: KEY_CODES.PRINT_SCREEN,
  ScrollLock: KEY_CODES.SCROLL_LOCK,
  Pause: KEY_CODES.PAUSE,
  ContextMenu: KEY_CODES.CONTEXT_MENU,
};

/** `KeyboardEvent.location` constants. */
export const KEY_LOCATION_STANDARD = 0;
export const KEY_LOCATION_LEFT = 1;
export const KEY_LOCATION_RIGHT = 2;

/**
 * Map a DOM keyboard event to a portable Grace key code, or `null` when the key
 * has no portable representation (media keys, IME, non-ASCII characters, ...).
 *
 * @param key      `KeyboardEvent.key` — the character actually produced
 * @param code     `KeyboardEvent.code` — the physical key
 * @param location `KeyboardEvent.location` — fallback for modifier side
 */
export function keyToCode(key: string, code = '', location = KEY_LOCATION_STANDARD): number | null {
  // 1. Physical keys with a fixed meaning (includes NumpadEnter and modifiers).
  if (code) {
    const mapped = CODE_MAP[code];
    if (mapped !== undefined) return mapped;
  }

  // 2. Printable ASCII: send the character code that was produced.
  if (key.length === 1) {
    const charCode = key.charCodeAt(0);
    return charCode >= 32 && charCode <= 126 ? charCode : null;
  }

  // 3. Non-printable keys identified by their name.
  const special = KEY_MAP[key];
  if (special !== undefined) return special;

  // 4. Modifiers without a side-specific `code`: use `location`.
  switch (key) {
    case 'Shift':
      return location === KEY_LOCATION_RIGHT ? KEY_CODES.SHIFT_RIGHT : KEY_CODES.SHIFT_LEFT;
    case 'Control':
      return location === KEY_LOCATION_RIGHT ? KEY_CODES.CONTROL_RIGHT : KEY_CODES.CONTROL_LEFT;
    case 'Alt':
      return location === KEY_LOCATION_RIGHT ? KEY_CODES.ALT_RIGHT : KEY_CODES.ALT_LEFT;
    case 'Meta':
    case 'OS':
      return location === KEY_LOCATION_RIGHT ? KEY_CODES.META_RIGHT : KEY_CODES.META_LEFT;
    default:
      return null;
  }
}

/** True for the eight left/right modifier key codes (0x120..0x127). */
export function isModifierCode(code: number): boolean {
  return code >= KEY_CODES.SHIFT_LEFT && code <= KEY_CODES.META_RIGHT;
}

/** True for printable ASCII character codes (space through tilde). */
export function isPrintableCode(code: number): boolean {
  return Number.isInteger(code) && code >= 32 && code <= 126;
}
