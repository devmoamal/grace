#ifndef GRACE_PLATFORM_H
#define GRACE_PLATFORM_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Grace - native platform shim contract.
 *
 * Every platform implements these C ABI symbols. Blood calls them through
 * an `extern service`; the C files are compiled and linked by Blood's Ffi
 * manifest for the matching OS.
 */

/*
 * Capture the primary display and encode it as JPEG into `out[0..cap]`.
 *
 *   max_width  > 0: downscale proportionally so width <= max_width
 *   max_width <= 0: native resolution
 *   quality    1..100 (clamped by the implementation)
 *
 * Returns the JPEG byte length (> 0) on success.
 * Returns -2 when `cap` is too small; retry with a larger buffer.
 * Returns any other negative value on failure.
 */
long grace_capture_jpeg(unsigned char *out, size_t cap, int max_width, int quality);

/*
 * Logical dimensions of the most recent successful capture, packed as
 * ((uint64_t)width << 32) | (uint32_t)height. Returns 0 before the first
 * capture or after a failure.
 */
uint64_t grace_last_size(void);

/*
 * Primary display dimensions, packed as ((uint64_t)width << 32) | height.
 * Returns 0 if the platform cannot report a display size.
 */
uint64_t grace_screen_size(void);

/*
 * Inject a mouse event.
 *
 *   action: 0 = move, 1 = button down, 2 = button up, 4 = wheel
 *   x, y:   coordinates in the same logical space as grace_last_size()
 *   button: 0 = left, 1 = middle, 2 = right (used by action 1 and 2)
 *   delta:  wheel delta in notches (positive = up) for action 4
 *
 * Returns 0 on success, negative on failure.
 */
int grace_mouse(int action, int x, int y, int button, int delta);

/*
 * Inject a keyboard event.
 *
 *   action: 0 = key down, 1 = key up
 *   code:   32..126 for printable ASCII, or one of the GRACE_KEY_* values
 *           below. Auto-repeat is produced by sending more key-down events.
 *
 * Returns 0 on success, negative on failure.
 */
int grace_key(int action, int code);

#define GRACE_KEY_ENTER        0x100
#define GRACE_KEY_ESCAPE       0x101
#define GRACE_KEY_TAB          0x102
#define GRACE_KEY_BACKSPACE    0x103
#define GRACE_KEY_DELETE       0x104
#define GRACE_KEY_INSERT       0x105
#define GRACE_KEY_HOME         0x106
#define GRACE_KEY_END          0x107
#define GRACE_KEY_PAGE_UP      0x108
#define GRACE_KEY_PAGE_DOWN    0x109
#define GRACE_KEY_LEFT         0x10a
#define GRACE_KEY_RIGHT        0x10b
#define GRACE_KEY_UP           0x10c
#define GRACE_KEY_DOWN         0x10d
#define GRACE_KEY_F1           0x110
#define GRACE_KEY_F2           0x111
#define GRACE_KEY_F3           0x112
#define GRACE_KEY_F4           0x113
#define GRACE_KEY_F5           0x114
#define GRACE_KEY_F6           0x115
#define GRACE_KEY_F7           0x116
#define GRACE_KEY_F8           0x117
#define GRACE_KEY_F9           0x118
#define GRACE_KEY_F10          0x119
#define GRACE_KEY_F11          0x11a
#define GRACE_KEY_F12          0x11b
#define GRACE_KEY_SHIFT_LEFT   0x120
#define GRACE_KEY_SHIFT_RIGHT  0x121
#define GRACE_KEY_CONTROL_LEFT 0x122
#define GRACE_KEY_CONTROL_RIGHT 0x123
#define GRACE_KEY_ALT_LEFT     0x124
#define GRACE_KEY_ALT_RIGHT    0x125
#define GRACE_KEY_META_LEFT    0x126
#define GRACE_KEY_META_RIGHT   0x127
#define GRACE_KEY_CAPS_LOCK    0x128
#define GRACE_KEY_PRINT_SCREEN 0x129
#define GRACE_KEY_SCROLL_LOCK  0x12a
#define GRACE_KEY_PAUSE        0x12b
#define GRACE_KEY_CONTEXT_MENU 0x12c
#define GRACE_KEY_NUMPAD_ENTER 0x12d

#ifdef __cplusplus
}
#endif

#endif /* GRACE_PLATFORM_H */
