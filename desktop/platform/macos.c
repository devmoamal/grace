/*
 * macos.c - Grace native shim for macOS (pure C, no ObjC).
 *
 * Frameworks (link):
 *   -framework ApplicationServices   (AXIsProcessTrusted, CG umbrella)
 *   -framework CoreGraphics          (CGDisplay*, CGBitmapContext, CGEvent*)
 *   -framework ImageIO               (CGImageDestination JPEG encoder)
 *   -framework CoreFoundation        (CFMutableData, CFDictionary, CFNumber)
 *
 * Build (compile-only check):
 *   clang -std=c11 -O2 -Wall -Wextra -c macos.c \
 *       -framework ApplicationServices -framework CoreGraphics \
 *       -framework ImageIO -framework CoreFoundation
 *
 * Runtime permissions (TCC):
 *   - Capture needs Screen Recording permission for the calling app/binary;
 *     without it CGDisplayCreateImage() returns NULL (-> -3) or a blank image.
 *   - Input injection needs Accessibility permission. AXIsProcessTrusted() is
 *     checked first and returns -5 when the process is not trusted.
 *
 * Coordinate spaces (see grace_platform.h):
 *   - Capture and grace_last_size()/grace_screen_size() are in display pixels
 *     (CGImage pixels; 2880x1800 on a 2x Retina display).
 *   - CGEvent mouse locations and CGWarpMouseCursorPosition are in global
 *     display points (1440x900 on the same display). logical_to_points()
 *     converts from the last capture's logical space to points, so input
 *     coordinates always use the same space as grace_last_size().
 *   - grace_last_size() describes the most recent SUCCESSFUL capture and is
 *     preserved across failed capture attempts.
 *
 * Keymap: this shim uses a hardcoded US ANSI virtual-keycode table (the
 * kVK_ANSI_* positions). It does NOT consult the active macOS keyboard layout
 * (no UCKeyTranslate / input-source lookup), so on non-US layouts keys land on
 * US physical positions and some characters come out differently. Printable
 * ASCII 32..126 and every GRACE_KEY_* code are mapped per the US layout.
 *
 * Modifiers / flags: grace_key tracks Shift, Control, Option (Alt) and Command
 * (Meta) keys pressed through GRACE_KEY_* (left and right separately). Every
 * keyboard event's flags are set to that tracked state, OR'd with
 * kCGEventFlagMaskShift when a character needs Shift (uppercase or shifted
 * symbol), so held Command/Control/Option/Shift bits are never cleared. Local
 * physical modifiers are not consulted.
 */
#include "grace_platform.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <dlfcn.h>

#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>

#if defined(__clang__)
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#endif

/*
 * CGDisplayCreateImage is marked unavailable in the macOS 15 SDK (replaced by
 * ScreenCaptureKit) even though the symbol remains in CoreGraphics for binary
 * compatibility. Resolve it at runtime so the same shim still compiles against
 * macOS 15+ SDKs and uses the system implementation when present.
 */
typedef CGImageRef (*grace_display_image_fn)(CGDirectDisplayID);

static CGImageRef grace_display_create_image(CGDirectDisplayID display)
{
    static grace_display_image_fn fn = NULL;
    static int tried = 0;
    if (!tried) {
        tried = 1;
        fn = (grace_display_image_fn)dlsym(RTLD_DEFAULT, "CGDisplayCreateImage");
        if (fn == NULL) {
            void *lib = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY);
            if (lib != NULL)
                fn = (grace_display_image_fn)dlsym(lib, "CGDisplayCreateImage");
        }
    }
    if (fn == NULL)
        return NULL;
    return fn(display);
}

/* ------------------------------------------------------------------------ */
/* Shared state                                                             */
/* ------------------------------------------------------------------------ */

/* Logical dims of the most recent SUCCESSFUL capture; preserved on failures. */
static uint64_t g_last_size = 0;
static uint32_t g_last_w = 0;
static uint32_t g_last_h = 0;

static uint64_t pack_dims(uint32_t w, uint32_t h)
{
    return ((uint64_t)w << 32) | (uint64_t)h;
}

/*
 * Native display size in pixels: the pixel dimensions of the current display
 * mode (CGDisplayCreateImage produces an image of this size). Falls back to
 * CGDisplayPixelsWide/High if no mode is available.
 */
static uint64_t native_screen_size(void)
{
    CGDirectDisplayID display = CGMainDisplayID();
    size_t w = CGDisplayPixelsWide(display);
    size_t h = CGDisplayPixelsHigh(display);
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
    if (mode != NULL) {
        size_t pw = CGDisplayModeGetPixelWidth(mode);
        size_t ph = CGDisplayModeGetPixelHeight(mode);
        if (pw > 0 && ph > 0) {
            w = pw;
            h = ph;
        }
        CGDisplayModeRelease(mode);
    }
    if (w == 0 || h == 0)
        return 0;
    return pack_dims((uint32_t)w, (uint32_t)h);
}

uint64_t grace_last_size(void)
{
    return g_last_size;
}

uint64_t grace_screen_size(void)
{
    return native_screen_size();
}

/* ------------------------------------------------------------------------ */
/* Capture                                                                  */
/* ------------------------------------------------------------------------ */

static void compute_output_dims(int max_width, int dw, int dh, int *ow, int *oh)
{
    int w = dw;
    int h = dh;
    if (max_width > 0 && dw > max_width) {
        w = max_width;
        long long num = (long long)dh * (long long)w;
        h = (int)((num + dw / 2) / dw);
        if (h < 1)
            h = 1;
        if (h > dh)
            h = dh;
    }
    *ow = w;
    *oh = h;
}

/* Downscale src into a new sRGB 32-bit bitmap-backed CGImage. */
static CGImageRef create_scaled_image(CGImageRef src, int ow, int oh)
{
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (cs == NULL)
        cs = CGColorSpaceCreateDeviceRGB();
    if (cs == NULL)
        return NULL;

    CGContextRef ctx = CGBitmapContextCreate(NULL, (size_t)ow, (size_t)oh, 8, 0, cs,
                                             (uint32_t)kCGImageAlphaNoneSkipFirst |
                                                 (uint32_t)kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(cs);
    if (ctx == NULL)
        return NULL;

    CGContextSetInterpolationQuality(ctx, kCGInterpolationMedium);
    CGContextSetShouldAntialias(ctx, true);
    CGContextDrawImage(ctx, CGRectMake(0.0, 0.0, (CGFloat)ow, (CGFloat)oh), src);

    CGImageRef out = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    return out;
}

/*
 * Encode img as JPEG into out[0..cap].
 * Returns JPEG length (> 0), -2 if cap is too small, -4 on encoder error,
 * -5 on allocation failure.
 */
static long encode_jpeg(CGImageRef img, unsigned char *out, size_t cap, int quality)
{
    CFMutableDataRef data = CFDataCreateMutable(kCFAllocatorDefault, 0);
    if (data == NULL)
        return -5;

    CGImageDestinationRef dest =
        CGImageDestinationCreateWithData(data, CFSTR("public.jpeg"), 1, NULL);
    if (dest == NULL) {
        CFRelease(data);
        return -4;
    }

    double q = (double)quality / 100.0;
    CFNumberRef qnum = CFNumberCreate(kCFAllocatorDefault, kCFNumberDoubleType, &q);
    bool added = false;
    if (qnum != NULL) {
        const void *keys[1] = { kCGImageDestinationLossyCompressionQuality };
        const void *vals[1] = { qnum };
        CFDictionaryRef opts = CFDictionaryCreate(kCFAllocatorDefault, keys, vals, 1,
                                                  &kCFTypeDictionaryKeyCallBacks,
                                                  &kCFTypeDictionaryValueCallBacks);
        if (opts != NULL) {
            CGImageDestinationAddImage(dest, img, opts);
            CFRelease(opts);
            added = true;
        }
        CFRelease(qnum);
    }
    if (!added)
        CGImageDestinationAddImage(dest, img, NULL);

    bool finished = CGImageDestinationFinalize(dest);
    CFRelease(dest);

    if (!finished) {
        CFRelease(data);
        return -4;
    }

    CFIndex len = CFDataGetLength(data);
    const UInt8 *bytes = CFDataGetBytePtr(data);
    long ret = -4;
    if (bytes != NULL && len > 0) {
        if ((size_t)len > cap) {
            ret = -2; /* caller must retry with a larger buffer */
        } else {
            memcpy(out, bytes, (size_t)len);
            ret = (long)len;
        }
    }
    CFRelease(data);
    return ret;
}

long grace_capture_jpeg(unsigned char *out, size_t cap, int max_width, int quality)
{
    /*
     * g_last_size/g_last_w/g_last_h are intentionally NOT cleared here: they
     * describe the last frame that was produced and only change when a new
     * capture succeeds, so failed captures (including -2 buffer-too-small)
     * leave grace_mouse() mapped to the frame the client still displays.
     */
    if (out == NULL)
        return -1;
    if (cap == 0)
        return -2;

    if (quality < 1)
        quality = 1;
    if (quality > 100)
        quality = 100;

    CGDirectDisplayID display = CGMainDisplayID();
    CGImageRef src = grace_display_create_image(display);
    if (src == NULL)
        return -3; /* no display, or Screen Recording permission missing */

    size_t sw = CGImageGetWidth(src);
    size_t sh = CGImageGetHeight(src);
    if (sw == 0 || sh == 0 || sw > 0x7fffffffUL || sh > 0x7fffffffUL) {
        CGImageRelease(src);
        return -3;
    }

    int dw = (int)sw;
    int dh = (int)sh;
    int ow = dw;
    int oh = dh;
    compute_output_dims(max_width, dw, dh, &ow, &oh);
    if (ow < 1 || oh < 1) {
        CGImageRelease(src);
        return -5;
    }

    CGImageRef scaled = NULL;
    CGImageRef enc = src;
    if (ow != dw || oh != dh) {
        scaled = create_scaled_image(src, ow, oh);
        if (scaled == NULL) {
            CGImageRelease(src);
            return -5;
        }
        enc = scaled;
    }

    long ret = encode_jpeg(enc, out, cap, quality);

    if (scaled != NULL)
        CGImageRelease(scaled);
    CGImageRelease(src);

    if (ret <= 0)
        return ret;

    g_last_size = pack_dims((uint32_t)ow, (uint32_t)oh);
    g_last_w = (uint32_t)ow;
    g_last_h = (uint32_t)oh;
    return ret;
}

/* ------------------------------------------------------------------------ */
/* Input helpers                                                            */
/* ------------------------------------------------------------------------ */

static int current_cursor(CGPoint *pt)
{
    CGEventRef ev = CGEventCreate(NULL);
    if (ev == NULL)
        return -1;
    *pt = CGEventGetLocation(ev);
    CFRelease(ev);
    return 0;
}

/*
 * Map logical capture coordinates (space of grace_last_size(), or native
 * display pixels before the first capture) to global display points.
 */
static int logical_to_points(int x, int y, CGPoint *out)
{
    uint64_t ss = native_screen_size();
    int nw = (int)(ss >> 32);
    int nh = (int)(ss & 0xffffffffu);
    if (nw <= 0 || nh <= 0)
        return -1;

    CGRect bounds = CGDisplayBounds(CGMainDisplayID());
    double bw = (double)bounds.size.width;
    double bh = (double)bounds.size.height;
    if (bw <= 0.0 || bh <= 0.0)
        return -1;

    int lw = g_last_w > 0 ? (int)g_last_w : nw;
    int lh = g_last_h > 0 ? (int)g_last_h : nh;
    if (lw < 1)
        lw = 1;
    if (lh < 1)
        lh = 1;

    if (x < 0)
        x = 0;
    if (y < 0)
        y = 0;
    if (x >= lw)
        x = lw - 1;
    if (y >= lh)
        y = lh - 1;

    double px = (double)bounds.origin.x + ((double)x * bw) / (double)lw;
    double py = (double)bounds.origin.y + ((double)y * bh) / (double)lh;
    double max_x = (double)bounds.origin.x + bw - 1.0;
    double max_y = (double)bounds.origin.y + bh - 1.0;
    if (px > max_x)
        px = max_x;
    if (py > max_y)
        py = max_y;

    out->x = (CGFloat)px;
    out->y = (CGFloat)py;
    return 0;
}

/* ------------------------------------------------------------------------ */
/* Input: mouse                                                             */
/* ------------------------------------------------------------------------ */

int grace_mouse(int action, int x, int y, int button, int delta)
{
    if (action != 0 && action != 1 && action != 2 && action != 4)
        return -1;
    if ((action == 1 || action == 2) && (button < 0 || button > 2))
        return -1;
    if (!AXIsProcessTrusted())
        return -5; /* Accessibility permission not granted */

    if (action == 0) {
        CGPoint pt;
        if (logical_to_points(x, y, &pt) != 0)
            return -1;
        CGError err = CGWarpMouseCursorPosition(pt);
        if (err != kCGErrorSuccess)
            return -4;
        /* Warping does not generate an event for apps, so also post a move. */
        CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
        if (src != NULL) {
            CGEventRef ev = CGEventCreateMouseEvent(src, kCGEventMouseMoved, pt,
                                                    kCGMouseButtonLeft);
            CFRelease(src);
            if (ev != NULL) {
                CGEventPost(kCGHIDEventTap, ev);
                CFRelease(ev);
            }
        }
        return 0;
    }

    if (action == 1 || action == 2) {
        CGEventType type;
        CGMouseButton mb;
        switch (button) {
        case 0: /* left */
            type = (action == 1) ? kCGEventLeftMouseDown : kCGEventLeftMouseUp;
            mb = kCGMouseButtonLeft;
            break;
        case 1: /* middle */
            type = (action == 1) ? kCGEventOtherMouseDown : kCGEventOtherMouseUp;
            mb = kCGMouseButtonCenter;
            break;
        case 2: /* right */
            type = (action == 1) ? kCGEventRightMouseDown : kCGEventRightMouseUp;
            mb = kCGMouseButtonRight;
            break;
        default:
            return -1;
        }

        CGPoint loc = CGPointMake(0.0, 0.0);
        if (current_cursor(&loc) != 0)
            return -4;

        CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
        if (src == NULL)
            return -5;
        CGEventRef ev = CGEventCreateMouseEvent(src, type, loc, mb);
        CFRelease(src);
        if (ev == NULL)
            return -5;
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
        return 0;
    }

    if (action == 4) {
        if (delta == 0)
            return 0;
        long long d = (long long)delta;
        if (d > 100)
            d = 100;
        if (d < -100)
            d = -100;

        CGPoint loc = CGPointMake(0.0, 0.0);
        (void)current_cursor(&loc);

        CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
        if (src == NULL)
            return -5;
        /* Positive wheel1 = scroll up, matching the grace_mouse contract. */
        CGEventRef ev = CGEventCreateScrollWheelEvent(src, kCGScrollEventUnitLine, 1,
                                                      (int32_t)d);
        CFRelease(src);
        if (ev == NULL)
            return -5;
        CGEventSetLocation(ev, loc);
        CGEventPost(kCGHIDEventTap, ev);
        CFRelease(ev);
        return 0;
    }

    return -1;
}

/* ------------------------------------------------------------------------ */
/* Input: keyboard (ANSI/US virtual keycodes)                               */
/* ------------------------------------------------------------------------ */

enum {
    KC_A = 0x00, KC_S = 0x01, KC_D = 0x02, KC_F = 0x03, KC_H = 0x04, KC_G = 0x05,
    KC_Z = 0x06, KC_X = 0x07, KC_C = 0x08, KC_V = 0x09, KC_B = 0x0B, KC_Q = 0x0C,
    KC_W = 0x0D, KC_E = 0x0E, KC_R = 0x0F, KC_Y = 0x10, KC_T = 0x11,
    KC_1 = 0x12, KC_2 = 0x13, KC_3 = 0x14, KC_4 = 0x15, KC_6 = 0x16, KC_5 = 0x17,
    KC_EQUAL = 0x18, KC_9 = 0x19, KC_7 = 0x1A, KC_MINUS = 0x1B, KC_8 = 0x1C,
    KC_0 = 0x1D, KC_RBRACKET = 0x1E, KC_O = 0x1F, KC_U = 0x20, KC_LBRACKET = 0x21,
    KC_I = 0x22, KC_P = 0x23, KC_RETURN = 0x24, KC_L = 0x25, KC_J = 0x26,
    KC_QUOTE = 0x27, KC_K = 0x28, KC_SEMICOLON = 0x29, KC_BACKSLASH = 0x2A,
    KC_COMMA = 0x2B, KC_SLASH = 0x2C, KC_N = 0x2D, KC_M = 0x2E, KC_PERIOD = 0x2F,
    KC_TAB = 0x30, KC_SPACE = 0x31, KC_GRAVE = 0x32, KC_BACKSPACE = 0x33,
    KC_ESCAPE = 0x35, KC_RIGHT_COMMAND = 0x36, KC_COMMAND = 0x37, KC_SHIFT = 0x38,
    KC_CAPS_LOCK = 0x39, KC_OPTION = 0x3A, KC_CONTROL = 0x3B, KC_RIGHT_SHIFT = 0x3C,
    KC_RIGHT_OPTION = 0x3D, KC_RIGHT_CONTROL = 0x3E, KC_KP_ENTER = 0x4C,
    KC_F5 = 0x60, KC_F6 = 0x61, KC_F7 = 0x62, KC_F3 = 0x63, KC_F8 = 0x64,
    KC_F9 = 0x65, KC_F11 = 0x67, KC_F13 = 0x69, KC_F16 = 0x6A, KC_F14 = 0x6B,
    KC_F10 = 0x6D, KC_F12 = 0x6F, KC_F15 = 0x71, KC_HELP = 0x72, KC_HOME = 0x73,
    KC_PAGE_UP = 0x74, KC_FORWARD_DELETE = 0x75, KC_F4 = 0x76, KC_END = 0x77,
    KC_F2 = 0x78, KC_PAGE_DOWN = 0x79, KC_F1 = 0x7A, KC_LEFT = 0x7B,
    KC_RIGHT = 0x7C, KC_DOWN = 0x7D, KC_UP = 0x7E
};

/* Printable ASCII (32..126) -> keycode + shift flag. Returns -1 if unknown. */
static int ascii_key(int code, int *shift)
{
    static const int letters[26] = {
        KC_A, KC_B, KC_C, KC_D, KC_E, KC_F, KC_G, KC_H, KC_I, KC_J, KC_K, KC_L, KC_M,
        KC_N, KC_O, KC_P, KC_Q, KC_R, KC_S, KC_T, KC_U, KC_V, KC_W, KC_X, KC_Y, KC_Z
    };

    *shift = 0;
    if (code >= 'a' && code <= 'z')
        return letters[code - 'a'];
    if (code >= 'A' && code <= 'Z') {
        *shift = 1;
        return letters[code - 'A'];
    }

    switch (code) {
    case ' ': return KC_SPACE;
    case '`': return KC_GRAVE;
    case '~': *shift = 1; return KC_GRAVE;
    case '1': return KC_1;
    case '!': *shift = 1; return KC_1;
    case '2': return KC_2;
    case '@': *shift = 1; return KC_2;
    case '3': return KC_3;
    case '#': *shift = 1; return KC_3;
    case '4': return KC_4;
    case '$': *shift = 1; return KC_4;
    case '5': return KC_5;
    case '%': *shift = 1; return KC_5;
    case '6': return KC_6;
    case '^': *shift = 1; return KC_6;
    case '7': return KC_7;
    case '&': *shift = 1; return KC_7;
    case '8': return KC_8;
    case '*': *shift = 1; return KC_8;
    case '9': return KC_9;
    case '(': *shift = 1; return KC_9;
    case '0': return KC_0;
    case ')': *shift = 1; return KC_0;
    case '-': return KC_MINUS;
    case '_': *shift = 1; return KC_MINUS;
    case '=': return KC_EQUAL;
    case '+': *shift = 1; return KC_EQUAL;
    case '[': return KC_LBRACKET;
    case '{': *shift = 1; return KC_LBRACKET;
    case ']': return KC_RBRACKET;
    case '}': *shift = 1; return KC_RBRACKET;
    case '\\': return KC_BACKSLASH;
    case '|': *shift = 1; return KC_BACKSLASH;
    case ';': return KC_SEMICOLON;
    case ':': *shift = 1; return KC_SEMICOLON;
    case '\'': return KC_QUOTE;
    case '"': *shift = 1; return KC_QUOTE;
    case ',': return KC_COMMA;
    case '<': *shift = 1; return KC_COMMA;
    case '.': return KC_PERIOD;
    case '>': *shift = 1; return KC_PERIOD;
    case '/': return KC_SLASH;
    case '?': *shift = 1; return KC_SLASH;
    default: return -1;
    }
}

/* GRACE_KEY_* -> keycode. Returns -1 if unknown. */
static int special_key(int code)
{
    switch (code) {
    case GRACE_KEY_ENTER: return KC_RETURN;
    case GRACE_KEY_ESCAPE: return KC_ESCAPE;
    case GRACE_KEY_TAB: return KC_TAB;
    case GRACE_KEY_BACKSPACE: return KC_BACKSPACE;
    case GRACE_KEY_DELETE: return KC_FORWARD_DELETE;
    case GRACE_KEY_INSERT: return KC_HELP; /* Help/Insert key position */
    case GRACE_KEY_HOME: return KC_HOME;
    case GRACE_KEY_END: return KC_END;
    case GRACE_KEY_PAGE_UP: return KC_PAGE_UP;
    case GRACE_KEY_PAGE_DOWN: return KC_PAGE_DOWN;
    case GRACE_KEY_LEFT: return KC_LEFT;
    case GRACE_KEY_RIGHT: return KC_RIGHT;
    case GRACE_KEY_UP: return KC_UP;
    case GRACE_KEY_DOWN: return KC_DOWN;
    case GRACE_KEY_F1: return KC_F1;
    case GRACE_KEY_F2: return KC_F2;
    case GRACE_KEY_F3: return KC_F3;
    case GRACE_KEY_F4: return KC_F4;
    case GRACE_KEY_F5: return KC_F5;
    case GRACE_KEY_F6: return KC_F6;
    case GRACE_KEY_F7: return KC_F7;
    case GRACE_KEY_F8: return KC_F8;
    case GRACE_KEY_F9: return KC_F9;
    case GRACE_KEY_F10: return KC_F10;
    case GRACE_KEY_F11: return KC_F11;
    case GRACE_KEY_F12: return KC_F12;
    case GRACE_KEY_SHIFT_LEFT: return KC_SHIFT;
    case GRACE_KEY_SHIFT_RIGHT: return KC_RIGHT_SHIFT;
    case GRACE_KEY_CONTROL_LEFT: return KC_CONTROL;
    case GRACE_KEY_CONTROL_RIGHT: return KC_RIGHT_CONTROL;
    case GRACE_KEY_ALT_LEFT: return KC_OPTION;
    case GRACE_KEY_ALT_RIGHT: return KC_RIGHT_OPTION;
    case GRACE_KEY_META_LEFT: return KC_COMMAND;
    case GRACE_KEY_META_RIGHT: return KC_RIGHT_COMMAND;
    case GRACE_KEY_CAPS_LOCK: return KC_CAPS_LOCK;
    /* No physical Mac keys exist for the next four; they map to F13..F16,
     * which many Mac keyboards/apps accept as extra function keys. */
    case GRACE_KEY_PRINT_SCREEN: return KC_F13;
    case GRACE_KEY_SCROLL_LOCK: return KC_F14;
    case GRACE_KEY_PAUSE: return KC_F15;
    case GRACE_KEY_CONTEXT_MENU: return KC_F16;
    case GRACE_KEY_NUMPAD_ENTER: return KC_KP_ENTER;
    default: return -1;
    }
}

/*
 * Modifier keys injected through grace_key. Tracked per physical key (left
 * and right separately) so held modifiers are never dropped from the flags of
 * other key events.
 */
typedef struct {
    int keycode;
    CGEventFlags flag;
    int down;
} mod_slot;

static mod_slot g_mods[] = {
    { KC_SHIFT,         (CGEventFlags)kCGEventFlagMaskShift,     0 },
    { KC_RIGHT_SHIFT,   (CGEventFlags)kCGEventFlagMaskShift,     0 },
    { KC_CONTROL,       (CGEventFlags)kCGEventFlagMaskControl,   0 },
    { KC_RIGHT_CONTROL, (CGEventFlags)kCGEventFlagMaskControl,   0 },
    { KC_OPTION,        (CGEventFlags)kCGEventFlagMaskAlternate, 0 },
    { KC_RIGHT_OPTION,  (CGEventFlags)kCGEventFlagMaskAlternate, 0 },
    { KC_COMMAND,       (CGEventFlags)kCGEventFlagMaskCommand,   0 },
    { KC_RIGHT_COMMAND, (CGEventFlags)kCGEventFlagMaskCommand,   0 },
};

static CGEventFlags tracked_mod_flags(void)
{
    CGEventFlags flags = 0;
    for (size_t i = 0; i < sizeof(g_mods) / sizeof(g_mods[0]); i++) {
        if (g_mods[i].down)
            flags |= g_mods[i].flag;
    }
    return flags;
}

/* Returns the tracked modifier slot for a keycode, or NULL if not a modifier. */
static mod_slot *mod_slot_for(int keycode)
{
    for (size_t i = 0; i < sizeof(g_mods) / sizeof(g_mods[0]); i++) {
        if (g_mods[i].keycode == keycode)
            return &g_mods[i];
    }
    return NULL;
}

int grace_key(int action, int code)
{
    if (action != 0 && action != 1)
        return -1;

    int shift = 0;
    int keycode;
    if (code >= 32 && code <= 126) {
        keycode = ascii_key(code, &shift);
    } else {
        keycode = special_key(code);
    }
    if (keycode < 0)
        return -2; /* not mappable */

    if (!AXIsProcessTrusted())
        return -5; /* Accessibility permission not granted */

    /* Track modifier keys pressed/released through grace_key. */
    mod_slot *ms = mod_slot_for(keycode);
    int prev_down = ms != NULL ? ms->down : 0;
    if (ms != NULL)
        ms->down = (action == 0) ? 1 : 0;

    /*
     * Flags = tracked held modifiers (Shift/Ctrl/Option/Command) OR the
     * auto-Shift needed for uppercase and shifted ASCII symbols. Setting the
     * flags explicitly keeps them deterministic while preserving other held
     * modifiers instead of clobbering them.
     */
    CGEventFlags flags = tracked_mod_flags();
    if (shift)
        flags |= (CGEventFlags)kCGEventFlagMaskShift;

    CGEventSourceRef src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
    if (src == NULL) {
        if (ms != NULL)
            ms->down = prev_down; /* roll back: nothing was posted */
        return -5;
    }
    CGEventRef ev = CGEventCreateKeyboardEvent(src, (CGKeyCode)keycode, action == 0);
    CFRelease(src);
    if (ev == NULL) {
        if (ms != NULL)
            ms->down = prev_down;
        return -5;
    }

    CGEventSetFlags(ev, flags);
    CGEventPost(kCGHIDEventTap, ev);
    CFRelease(ev);
    return 0;
}

#if defined(__clang__)
#pragma clang diagnostic pop
#endif
