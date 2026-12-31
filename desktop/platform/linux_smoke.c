/*
 * linux_smoke.c - Xvfb smoke test for linux.c (not part of the agent build).
 *
 * Build:
 *   clang -std=c11 -O2 -Wall -Wextra -Werror linux_smoke.c linux.c \
 *       -o /tmp/linux_smoke -lX11 -lXtst -ljpeg
 * Run (expects a 640x480x24 X server on $DISPLAY, e.g. Xvfb :99):
 *   DISPLAY=:99 /tmp/linux_smoke
 *
 * Verifies capture (native, downscaled, odd downscale, buffer-too-small),
 * JPEG markers, decoded dimensions and quadrant colours, logical-size
 * reporting, mouse move/scale mapping, buttons, wheel, and keyboard
 * press/release for ASCII, shifted ASCII and every GRACE_KEY_* code.
 *
 * XTest injects real server input, so a shifted character also produces a
 * real Shift_L KeyPress/KeyRelease and events arrive asynchronously. The
 * helpers below therefore poll for the specific key/button/pointer state
 * they expect (with a timeout) instead of assuming FIFO coincidence.
 */
#define _POSIX_C_SOURCE 200809L

#include "grace_platform.h"

#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

#include <jpeglib.h>

#define PACK(w, h) (((uint64_t)(uint32_t)(w) << 32) | (uint64_t)(uint32_t)(h))
#define BUF_CAP (2u * 1024u * 1024u)
#define TIMEOUT_MS 1000

static int g_pass = 0;
static int g_fail = 0;

static void sleep_ms(int ms)
{
    struct timespec ts;
    ts.tv_sec = ms / 1000;
    ts.tv_nsec = (long)(ms % 1000) * 1000000L;
    nanosleep(&ts, NULL);
}

static void report(int ok, const char *fmt, ...) __attribute__((format(printf, 2, 3)));

static void report(int ok, const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    if (ok)
        g_pass++;
    else
        g_fail++;
    fputs(ok ? "PASS: " : "FAIL: ", stdout);
    vprintf(fmt, ap);
    fputc('\n', stdout);
    va_end(ap);
}

/* ------------------------------------------------------------------ */
/* JPEG decode helper for checking colours                             */
/* ------------------------------------------------------------------ */

static unsigned char *decode_jpeg(const unsigned char *buf, long len, int *w, int *h)
{
    struct jpeg_decompress_struct cinfo;
    struct jpeg_error_mgr jerr;
    unsigned char *rgb;
    int W, H, stride;

    cinfo.err = jpeg_std_error(&jerr);
    jpeg_create_decompress(&cinfo);
    jpeg_mem_src(&cinfo, buf, (unsigned long)len);
    if (jpeg_read_header(&cinfo, TRUE) != JPEG_HEADER_OK) {
        jpeg_destroy_decompress(&cinfo);
        return NULL;
    }
    cinfo.out_color_space = JCS_RGB;
    jpeg_start_decompress(&cinfo);
    W = (int)cinfo.output_width;
    H = (int)cinfo.output_height;
    stride = W * 3;
    rgb = (unsigned char *)malloc((size_t)stride * (size_t)H);
    if (rgb == NULL) {
        jpeg_destroy_decompress(&cinfo);
        return NULL;
    }
    while (cinfo.output_scanline < cinfo.output_height) {
        JSAMPROW row = rgb + (size_t)cinfo.output_scanline * (size_t)stride;
        jpeg_read_scanlines(&cinfo, &row, 1);
    }
    jpeg_finish_decompress(&cinfo);
    jpeg_destroy_decompress(&cinfo);
    *w = W;
    *h = H;
    return rgb;
}

static void check_pixel(const unsigned char *rgb, int w, int x, int y,
                        int er, int eg, int eb, const char *label)
{
    const unsigned char *p = rgb + ((size_t)y * (size_t)w + (size_t)x) * 3u;
    int ok = abs((int)p[0] - er) <= 40 && abs((int)p[1] - eg) <= 40 &&
             abs((int)p[2] - eb) <= 40;
    report(ok, "%s pixel (%d,%d) = (%u,%u,%u), expected ~(%d,%d,%d)", label, x, y,
           (unsigned)p[0], (unsigned)p[1], (unsigned)p[2], er, eg, eb);
}

/* ------------------------------------------------------------------ */
/* Event / pointer polling helpers                                     */
/* ------------------------------------------------------------------ */

static void drain_events(Display *dpy)
{
    XEvent e;
    sleep_ms(5);
    XSync(dpy, False);
    while (XPending(dpy) > 0)
        XNextEvent(dpy, &e);
}

static int wait_key_event(Display *dpy, int type, KeyCode kc, XEvent *out)
{
    for (int waited = 0; waited <= TIMEOUT_MS; waited++) {
        XEvent e;
        XSync(dpy, False);
        while (XPending(dpy) > 0) {
            XNextEvent(dpy, &e);
            if (e.type == type && e.xkey.keycode == kc) {
                *out = e;
                return 1;
            }
            /* Other events (e.g. the Shift_L press that precedes a shifted
             * character, or stray releases) are intentionally discarded. */
        }
        sleep_ms(1);
    }
    return 0;
}

static void query_pointer(Display *dpy, Window root, int *rx, int *ry, unsigned int *mask)
{
    Window rr, cr;
    int wx, wy;
    unsigned int m = 0;
    XSync(dpy, False);
    XQueryPointer(dpy, root, &rr, &cr, rx, ry, &wx, &wy, &m);
    if (mask != NULL)
        *mask = m;
}

/* want_x < 0 skips the position check; bit == 0 skips the modifier check. */
static int wait_pointer(Display *dpy, Window root, int want_x, int want_y,
                        unsigned int bit, int want_bit, int *rx, int *ry,
                        unsigned int *mask)
{
    for (int waited = 0; waited <= TIMEOUT_MS; waited++) {
        query_pointer(dpy, root, rx, ry, mask);
        int pos_ok = (want_x < 0) || (*rx == want_x && *ry == want_y);
        int bit_ok = (bit == 0) || (((*mask & bit) != 0) == (want_bit != 0));
        if (pos_ok && bit_ok)
            return 1;
        sleep_ms(1);
    }
    return 0;
}

static int shift_is_down_now(Display *dpy, KeyCode shift_kc)
{
    char keys[32];
    XSync(dpy, False);
    XQueryKeymap(dpy, keys);
    return (keys[shift_kc >> 3] & (1 << (shift_kc & 7))) != 0;
}

static int wait_shift_state(Display *dpy, KeyCode shift_kc, int want_down)
{
    for (int waited = 0; waited <= TIMEOUT_MS; waited++) {
        if (shift_is_down_now(dpy, shift_kc) == want_down)
            return 1;
        sleep_ms(1);
    }
    return 0;
}

static void collect_button_events(Display *dpy, int expect_min,
                                  int *p4, int *r4, int *p5, int *r5, int *other)
{
    int quiet = 0;
    *p4 = *r4 = *p5 = *r5 = *other = 0;
    for (int waited = 0; waited <= TIMEOUT_MS; waited++) {
        XEvent e;
        int got = 0;
        XSync(dpy, False);
        while (XPending(dpy) > 0) {
            XNextEvent(dpy, &e);
            if (e.type == ButtonPress) {
                got = 1;
                if (e.xbutton.button == 4) (*p4)++;
                else if (e.xbutton.button == 5) (*p5)++;
                else (*other)++;
            } else if (e.type == ButtonRelease) {
                got = 1;
                if (e.xbutton.button == 4) (*r4)++;
                else if (e.xbutton.button == 5) (*r5)++;
                else (*other)++;
            }
        }
        if (*p4 + *r4 + *p5 + *r5 + *other >= expect_min) {
            quiet = got ? 0 : quiet + 1;
            if (quiet >= 30) /* 30 ms of quiet after the expected events */
                break;
        }
        sleep_ms(1);
    }
}

static KeySym expected_special(int code)
{
    switch (code) {
    case GRACE_KEY_ENTER: return XK_Return;
    case GRACE_KEY_ESCAPE: return XK_Escape;
    case GRACE_KEY_TAB: return XK_Tab;
    case GRACE_KEY_BACKSPACE: return XK_BackSpace;
    case GRACE_KEY_DELETE: return XK_Delete;
    case GRACE_KEY_INSERT: return XK_Insert;
    case GRACE_KEY_HOME: return XK_Home;
    case GRACE_KEY_END: return XK_End;
    case GRACE_KEY_PAGE_UP: return XK_Prior;
    case GRACE_KEY_PAGE_DOWN: return XK_Next;
    case GRACE_KEY_LEFT: return XK_Left;
    case GRACE_KEY_RIGHT: return XK_Right;
    case GRACE_KEY_UP: return XK_Up;
    case GRACE_KEY_DOWN: return XK_Down;
    case GRACE_KEY_F1: return XK_F1;
    case GRACE_KEY_F2: return XK_F2;
    case GRACE_KEY_F3: return XK_F3;
    case GRACE_KEY_F4: return XK_F4;
    case GRACE_KEY_F5: return XK_F5;
    case GRACE_KEY_F6: return XK_F6;
    case GRACE_KEY_F7: return XK_F7;
    case GRACE_KEY_F8: return XK_F8;
    case GRACE_KEY_F9: return XK_F9;
    case GRACE_KEY_F10: return XK_F10;
    case GRACE_KEY_F11: return XK_F11;
    case GRACE_KEY_F12: return XK_F12;
    case GRACE_KEY_SHIFT_LEFT: return XK_Shift_L;
    case GRACE_KEY_SHIFT_RIGHT: return XK_Shift_R;
    case GRACE_KEY_CONTROL_LEFT: return XK_Control_L;
    case GRACE_KEY_CONTROL_RIGHT: return XK_Control_R;
    case GRACE_KEY_ALT_LEFT: return XK_Alt_L;
    case GRACE_KEY_ALT_RIGHT: return XK_Alt_R;
    case GRACE_KEY_META_LEFT: return XK_Super_L;
    case GRACE_KEY_META_RIGHT: return XK_Super_R;
    case GRACE_KEY_CAPS_LOCK: return XK_Caps_Lock;
    case GRACE_KEY_PRINT_SCREEN: return XK_Print;
    case GRACE_KEY_SCROLL_LOCK: return XK_Scroll_Lock;
    case GRACE_KEY_PAUSE: return XK_Pause;
    case GRACE_KEY_CONTEXT_MENU: return XK_Menu;
    case GRACE_KEY_NUMPAD_ENTER: return XK_KP_Enter;
    default: return NoSymbol;
    }
}

/* ------------------------------------------------------------------ */
/* Test: non-fatal X error handling                                    */
/* ------------------------------------------------------------------ */

/*
 * linux.c installs a process-wide XSetErrorHandler that records the error and
 * returns 0. Trigger a real BadWindow on our own Xlib connection: with Xlib's
 * default handler the process would exit(1) here; with the shim's handler it
 * must survive and the shim must keep working.
 */
static void test_x_error_survival(Display *dpy, Window root, unsigned char *buf, int check_input)
{
    Window dead = XCreateSimpleWindow(dpy, root, 0, 0, 10, 10, 0, 0, 0);
    XDestroyWindow(dpy, dead);
    XSync(dpy, False);
    XSelectInput(dpy, dead, StructureNotifyMask); /* queued BadWindow */
    XSync(dpy, False);                            /* round-trip delivers it */
    report(1, "survived a deliberate BadWindow (non-fatal X error handler active)");

    long len = grace_capture_jpeg(buf, BUF_CAP, 0, 85);
    report(len > 0 && grace_last_size() == PACK(640, 480),
           "capture still works after an X protocol error (len=%ld, last=%dx%d)", len,
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));

    uint64_t ss = grace_screen_size();
    report(ss == PACK(640, 480), "grace_screen_size() still 640x480 after X protocol error (%dx%d)",
           (int)(ss >> 32), (int)(ss & 0xffffffffu));

    if (check_input) {
        int rx = -1, ry = -1;
        unsigned int mask = 0;
        int rc = grace_mouse(0, 222, 111, 0, 0);
        int ok = wait_pointer(dpy, root, 222, 111, 0, 0, &rx, &ry, &mask);
        report(rc == 0 && ok, "mouse still works after X protocol error: pointer=(%d,%d), want (222,111)",
               rx, ry);
        XEvent ev;
        drain_events(dpy);
        rc = grace_key(0, 'k');
        int got = wait_key_event(dpy, KeyPress, XKeysymToKeycode(dpy, XK_k), &ev);
        report(rc == 0 && got, "key still works after X protocol error: rc=%d got=%d", rc, got);
        rc = grace_key(1, 'k');
        got = wait_key_event(dpy, KeyRelease, XKeysymToKeycode(dpy, XK_k), &ev);
        report(rc == 0 && got, "key release still works after X protocol error: rc=%d got=%d", rc, got);
    }
}

/* ------------------------------------------------------------------ */
/* Test: capture                                                       */
/* ------------------------------------------------------------------ */

static void test_capture(unsigned char *buf)
{
    long len;
    int w = 0, h = 0;
    unsigned char *rgb;

    /* Native capture. */
    len = grace_capture_jpeg(buf, BUF_CAP, 0, 90);
    report(len > 0, "native capture returned %ld bytes", len);
    if (len <= 0)
        return;

    report(len >= 4 && buf[0] == 0xFF && buf[1] == 0xD8, "JPEG SOI marker (FF D8) present");
    report(buf[len - 2] == 0xFF && buf[len - 1] == 0xD9, "JPEG EOI marker (FF D9) present");
    report(grace_last_size() == PACK(640, 480), "grace_last_size() after native capture = %dx%d",
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));

    rgb = decode_jpeg(buf, len, &w, &h);
    report(rgb != NULL && w == 640 && h == 480, "decoded native JPEG dimensions %dx%d (want 640x480)", w, h);
    if (rgb != NULL) {
        check_pixel(rgb, w, 160, 120, 255, 0, 0, "native TL red");
        check_pixel(rgb, w, 480, 120, 0, 255, 0, "native TR green");
        check_pixel(rgb, w, 160, 360, 0, 0, 255, "native BL blue");
        check_pixel(rgb, w, 480, 360, 255, 255, 255, "native BR white");
        free(rgb);
    }

    /* Downscale to 320 wide -> 320x240. */
    len = grace_capture_jpeg(buf, BUF_CAP, 320, 85);
    report(len > 0, "downscaled capture (max_width=320) returned %ld bytes", len);
    report(grace_last_size() == PACK(320, 240), "grace_last_size() after 320 capture = %dx%d (want 320x240)",
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));
    if (len > 0) {
        report(buf[0] == 0xFF && buf[1] == 0xD8 && buf[len - 2] == 0xFF && buf[len - 1] == 0xD9,
               "downscaled JPEG has SOI/EOI");
        w = h = 0;
        rgb = decode_jpeg(buf, len, &w, &h);
        report(rgb != NULL && w == 320 && h == 240, "decoded downscaled JPEG dimensions %dx%d (want 320x240)", w, h);
        if (rgb != NULL) {
            check_pixel(rgb, w, 80, 60, 255, 0, 0, "320 TL red");
            check_pixel(rgb, w, 240, 60, 0, 255, 0, "320 TR green");
            check_pixel(rgb, w, 80, 180, 0, 0, 255, "320 BL blue");
            check_pixel(rgb, w, 240, 180, 255, 255, 255, "320 BR white");
            free(rgb);
        }
    }

    /* Odd proportional downscale: 640 -> 500 gives 500x375. */
    len = grace_capture_jpeg(buf, BUF_CAP, 500, 80);
    report(len > 0 && grace_last_size() == PACK(500, 375),
           "max_width=500 capture len=%ld size=%dx%d (want 500x375)", len,
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));
    if (len > 0) {
        w = h = 0;
        rgb = decode_jpeg(buf, len, &w, &h);
        report(rgb != NULL && w == 500 && h == 375, "decoded max_width=500 JPEG dimensions %dx%d", w, h);
        free(rgb);
    }

    /* max_width larger than screen must not upscale. */
    len = grace_capture_jpeg(buf, BUF_CAP, 4000, 80);
    report(len > 0 && grace_last_size() == PACK(640, 480),
           "max_width=4000 keeps native size %dx%d", (int)(grace_last_size() >> 32),
           (int)(grace_last_size() & 0xffffffffu));

    /* max_width = INT_MAX must behave like "no limit" (no overflow). */
    len = grace_capture_jpeg(buf, BUF_CAP, INT_MAX, 80);
    report(len > 0 && grace_last_size() == PACK(640, 480),
           "max_width=INT_MAX keeps native size %dx%d", (int)(grace_last_size() >> 32),
           (int)(grace_last_size() & 0xffffffffu));

    /* Quality clamping must not fail. */
    len = grace_capture_jpeg(buf, BUF_CAP, 320, -5);
    report(len > 0, "quality=-5 clamped, returned %ld", len);
    len = grace_capture_jpeg(buf, BUF_CAP, 320, 999);
    report(len > 0, "quality=999 clamped, returned %ld", len);

    /* Buffer too small -> -2, buffer untouched, previous logical size kept.
     * The last successful capture above was max_width=320 (320x240). */
    unsigned char tiny[64];
    memset(tiny, 0xAB, sizeof(tiny));
    len = grace_capture_jpeg(tiny, sizeof(tiny), 0, 85);
    report(len == -2, "cap=64 too small -> returned %ld (want -2)", len);
    report(tiny[0] == 0xAB && tiny[63] == 0xAB, "too-small capture left caller buffer untouched");
    report(grace_last_size() == PACK(320, 240),
           "failed capture preserved previous logical size %dx%d (want 320x240)",
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));

    /* NULL buffer / zero cap return documented codes and keep the size too. */
    len = grace_capture_jpeg(NULL, 100, 0, 85);
    report(len == -1, "NULL out buffer -> %ld (want -1)", len);
    len = grace_capture_jpeg(buf, 0, 0, 85);
    report(len == -2, "cap=0 -> %ld (want -2)", len);
    report(grace_last_size() == PACK(320, 240),
           "logical size still 320x240 after invalid-argument captures (%dx%d)",
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));
}

/* ------------------------------------------------------------------ */
/* Test: mouse                                                         */
/* ------------------------------------------------------------------ */

static void test_mouse(Display *dpy, Window root, unsigned char *buf)
{
    int rx = -1, ry = -1, ok;
    unsigned int mask = 0;
    long len;

    /* Need a native-size capture so logical == native coordinates. */
    len = grace_capture_jpeg(buf, BUF_CAP, 0, 85);
    report(len > 0, "capture before mouse tests returned %ld bytes", len);

    int rc = grace_mouse(0, 123, 45, 0, 0);
    ok = wait_pointer(dpy, root, 123, 45, 0, 0, &rx, &ry, &mask);
    report(rc == 0 && ok, "move(123,45): rc=%d, XQueryPointer=(%d,%d), want (123,45)", rc, rx, ry);

    /* After a 320-wide capture the logical space is 320x240: (160,120) -> (320,240). */
    len = grace_capture_jpeg(buf, BUF_CAP, 320, 80);
    report(len > 0 && grace_last_size() == PACK(320, 240), "capture max_width=320 before scaled mouse test");
    rc = grace_mouse(0, 160, 120, 0, 0);
    ok = wait_pointer(dpy, root, 320, 240, 0, 0, &rx, &ry, &mask);
    report(rc == 0 && ok, "scaled move(160,120) in 320x240 space: pointer=(%d,%d), want (320,240)", rx, ry);

    /* Clamping: out-of-range logical coords clamp to the bottom-right pixel. */
    rc = grace_mouse(0, 100000, 100000, 0, 0);
    ok = wait_pointer(dpy, root, 638, 478, 0, 0, &rx, &ry, &mask);
    report(rc == 0 && ok, "clamped move(100000,100000): pointer=(%d,%d), want (638,478)", rx, ry);

    rc = grace_mouse(0, -50, -50, 0, 0);
    ok = wait_pointer(dpy, root, 0, 0, 0, 0, &rx, &ry, &mask);
    report(rc == 0 && ok, "negative move(-50,-50): pointer=(%d,%d), want (0,0)", rx, ry);

    /* Invalid action/button. */
    report(grace_mouse(9, 10, 10, 0, 0) < 0, "grace_mouse invalid action -> negative");
    report(grace_mouse(1, 10, 10, 7, 0) < 0, "grace_mouse invalid button -> negative");

    /* A failed capture must NOT reset the logical coordinate space: after a
     * 320x240 capture, a too-small-buffer failure keeps last_size()==320x240
     * so input keeps matching the frame the client is still displaying. */
    len = grace_capture_jpeg(buf, BUF_CAP, 320, 80);
    report(len > 0 && grace_last_size() == PACK(320, 240),
           "capture max_width=320 before failed-capture input test");
    len = grace_capture_jpeg(buf, 2, 0, 85); /* too small -> -2 */
    report(len == -2, "capture with cap=2 after 320x240 -> %ld (want -2)", len);
    report(grace_last_size() == PACK(320, 240),
           "failed capture preserved 320x240 logical size: %dx%d",
           (int)(grace_last_size() >> 32), (int)(grace_last_size() & 0xffffffffu));
    rc = grace_mouse(0, 160, 120, 0, 0);
    ok = wait_pointer(dpy, root, 320, 240, 0, 0, &rx, &ry, &mask);
    report(rc == 0 && ok,
           "move(160,120) after failed capture still maps via 320x240 -> (%d,%d), want (320,240)",
           rx, ry);

    /* Buttons. */
    len = grace_capture_jpeg(buf, BUF_CAP, 0, 85);
    (void)len;
    report(grace_mouse(0, 300, 200, 0, 0) == 0, "move(300,200) before button tests");
    ok = wait_pointer(dpy, root, 300, 200, 0, 0, &rx, &ry, &mask);
    if (!ok)
        report(0, "pointer did not reach (300,200) before button tests");
    sleep_ms(5);
    drain_events(dpy);
    {
        struct { int b; unsigned int m; const char *name; } btns[3] = {
            {0, Button1Mask, "left"},
            {1, Button2Mask, "middle"},
            {2, Button3Mask, "right"},
        };
        for (int i = 0; i < 3; i++) {
            int rc1 = grace_mouse(1, 300, 200, btns[i].b, 0);
            int d = wait_pointer(dpy, root, -1, -1, btns[i].m, 1, &rx, &ry, &mask);
            report(rc1 == 0 && d, "%s down: rc=%d, mask=0x%x includes 0x%x", btns[i].name, rc1, mask, btns[i].m);
            int rc2 = grace_mouse(2, 300, 200, btns[i].b, 0);
            int u = wait_pointer(dpy, root, -1, -1, btns[i].m, 0, &rx, &ry, &mask);
            report(rc2 == 0 && u, "%s up: rc=%d, mask=0x%x excludes 0x%x", btns[i].name, rc2, mask, btns[i].m);
        }
    }
    query_pointer(dpy, root, &rx, &ry, &mask);
    report(rx == 300 && ry == 200, "button events did not move pointer: (%d,%d)", rx, ry);

    /* Wheel: +2 -> two button-4 press/release, -1 -> one button-5 press/release. */
    drain_events(dpy);
    report(grace_mouse(4, 0, 0, 0, 2) == 0, "wheel(+2) returned 0");
    int p4, r4, p5, r5, other;
    collect_button_events(dpy, 4, &p4, &r4, &p5, &r5, &other);
    report(p4 == 2 && r4 == 2 && p5 == 0 && r5 == 0 && other == 0,
           "wheel(+2) events: press4=%d release4=%d press5=%d release5=%d other=%d", p4, r4, p5, r5, other);

    drain_events(dpy);
    report(grace_mouse(4, 0, 0, 0, -1) == 0, "wheel(-1) returned 0");
    collect_button_events(dpy, 2, &p4, &r4, &p5, &r5, &other);
    report(p4 == 0 && r4 == 0 && p5 == 1 && r5 == 1 && other == 0,
           "wheel(-1) events: press4=%d release4=%d press5=%d release5=%d other=%d", p4, r4, p5, r5, other);

    drain_events(dpy);
    report(grace_mouse(4, 0, 0, 0, 0) == 0, "wheel(0) returned 0");
    collect_button_events(dpy, 1, &p4, &r4, &p5, &r5, &other);
    report(p4 == 0 && r4 == 0 && p5 == 0 && r5 == 0 && other == 0, "wheel(0) generated no events");

    /* Extremes: INT_MIN / INT_MAX must clamp to 100 notches, not overflow. */
    drain_events(dpy);
    rc = grace_mouse(4, 0, 0, 0, INT_MIN);
    collect_button_events(dpy, 200, &p4, &r4, &p5, &r5, &other);
    report(rc == 0 && p4 == 0 && r4 == 0 && p5 == 100 && r5 == 100 && other == 0,
           "wheel(INT_MIN): rc=%d press5=%d release5=%d other=%d (want 100/100/0)", rc, p5, r5, other);

    drain_events(dpy);
    rc = grace_mouse(4, 0, 0, 0, INT_MAX);
    collect_button_events(dpy, 200, &p4, &r4, &p5, &r5, &other);
    report(rc == 0 && p4 == 100 && r4 == 100 && p5 == 0 && r5 == 0 && other == 0,
           "wheel(INT_MAX): rc=%d press4=%d release4=%d other=%d (want 100/100/0)", rc, p4, r4, other);
}

/* ------------------------------------------------------------------ */
/* Test: keyboard                                                      */
/* ------------------------------------------------------------------ */

/*
 * Press and release one key, then verify the event a client would receive:
 * keycode matches XKeysymToKeycode(expected), and XLookupString() on the
 * KeyPress yields the expected keysym (and for printable ASCII, the exact
 * character). This is independent of which shift level/key the server uses.
 */
static void test_one_key(Display *dpy, int code, KeySym expected, int printable, KeyCode shift_kc)
{
    XEvent ev;
    KeyCode kc = XKeysymToKeycode(dpy, expected);
    char label[64];
    if (printable)
        snprintf(label, sizeof(label), "ASCII %d '%c'", code, (char)code);
    else
        snprintf(label, sizeof(label), "special 0x%x", code);

    drain_events(dpy);
    int rc = grace_key(0, code);
    int got = wait_key_event(dpy, KeyPress, kc, &ev);
    char text[16];
    KeySym ks = NoSymbol;
    int n = 0;
    memset(text, 0, sizeof(text));
    if (got)
        n = XLookupString(&ev.xkey, text, (int)sizeof(text) - 1, &ks, NULL);
    int content_ok;
    if (printable)
        content_ok = (ks == expected && n == 1 && (unsigned char)text[0] == (unsigned char)code);
    else
        content_ok = (ks == expected);
    report(rc == 0 && got && content_ok,
           "%s down -> rc=%d keycode=%u (want %u) keysym=0x%lx text[0]=%d (want 0x%lx%s) state=0x%x",
           label, rc, got ? ev.xkey.keycode : 0, kc, (unsigned long)ks,
           (int)(unsigned char)text[0], (unsigned long)expected,
           printable ? " char match" : "", got ? ev.xkey.state : 0);

    rc = grace_key(1, code);
    got = wait_key_event(dpy, KeyRelease, kc, &ev);
    report(rc == 0 && got, "%s up -> rc=%d keycode=%u (want %u)", label, rc,
           got ? ev.xkey.keycode : 0, kc);

    report(wait_shift_state(dpy, shift_kc, 0), "%s: Shift_L not left held after release", label);
}

static void test_keyboard(Display *dpy, Window win)
{
    XSetInputFocus(dpy, win, RevertToPointerRoot, CurrentTime);
    XSync(dpy, False);
    drain_events(dpy);
    sleep_ms(20);

    KeyCode shift_kc = XKeysymToKeycode(dpy, XK_Shift_L);

    struct { int code; KeySym sym; } cases[] = {
        {' ', XK_space}, {'!', XK_exclam}, {'"', XK_quotedbl}, {'#', XK_numbersign},
        {'$', XK_dollar}, {'%', XK_percent}, {'&', XK_ampersand}, {'\'', XK_apostrophe},
        {'(', XK_parenleft}, {')', XK_parenright}, {'*', XK_asterisk}, {'+', XK_plus},
        {',', XK_comma}, {'-', XK_minus}, {'.', XK_period}, {'/', XK_slash},
        {'0', XK_0}, {'1', XK_1}, {'2', XK_2}, {'3', XK_3}, {'4', XK_4}, {'5', XK_5},
        {'6', XK_6}, {'7', XK_7}, {'8', XK_8}, {'9', XK_9}, {':', XK_colon},
        {';', XK_semicolon}, {'<', XK_less}, {'=', XK_equal}, {'>', XK_greater},
        {'?', XK_question}, {'@', XK_at}, {'A', XK_A}, {'B', XK_B}, {'C', XK_C},
        {'D', XK_D}, {'E', XK_E}, {'F', XK_F}, {'G', XK_G}, {'H', XK_H}, {'I', XK_I},
        {'J', XK_J}, {'K', XK_K}, {'L', XK_L}, {'M', XK_M}, {'N', XK_N}, {'O', XK_O},
        {'P', XK_P}, {'Q', XK_Q}, {'R', XK_R}, {'S', XK_S}, {'T', XK_T}, {'U', XK_U},
        {'V', XK_V}, {'W', XK_W}, {'X', XK_X}, {'Y', XK_Y}, {'Z', XK_Z},
        {'[', XK_bracketleft}, {'\\', XK_backslash}, {']', XK_bracketright},
        {'^', XK_asciicircum}, {'_', XK_underscore}, {'`', XK_grave},
        {'a', XK_a}, {'b', XK_b}, {'c', XK_c}, {'d', XK_d}, {'e', XK_e}, {'f', XK_f},
        {'g', XK_g}, {'h', XK_h}, {'i', XK_i}, {'j', XK_j}, {'k', XK_k}, {'l', XK_l},
        {'m', XK_m}, {'n', XK_n}, {'o', XK_o}, {'p', XK_p}, {'q', XK_q}, {'r', XK_r},
        {'s', XK_s}, {'t', XK_t}, {'u', XK_u}, {'v', XK_v}, {'w', XK_w}, {'x', XK_x},
        {'y', XK_y}, {'z', XK_z}, {'{', XK_braceleft}, {'|', XK_bar}, {'}', XK_braceright},
        {'~', XK_asciitilde},
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++)
        test_one_key(dpy, cases[i].code, cases[i].sym, 1, shift_kc);

    int specials[] = {
        GRACE_KEY_ENTER, GRACE_KEY_ESCAPE, GRACE_KEY_TAB, GRACE_KEY_BACKSPACE,
        GRACE_KEY_DELETE, GRACE_KEY_INSERT, GRACE_KEY_HOME, GRACE_KEY_END,
        GRACE_KEY_PAGE_UP, GRACE_KEY_PAGE_DOWN, GRACE_KEY_LEFT, GRACE_KEY_RIGHT,
        GRACE_KEY_UP, GRACE_KEY_DOWN, GRACE_KEY_F1, GRACE_KEY_F2, GRACE_KEY_F3,
        GRACE_KEY_F4, GRACE_KEY_F5, GRACE_KEY_F6, GRACE_KEY_F7, GRACE_KEY_F8,
        GRACE_KEY_F9, GRACE_KEY_F10, GRACE_KEY_F11, GRACE_KEY_F12,
        GRACE_KEY_SHIFT_LEFT, GRACE_KEY_SHIFT_RIGHT, GRACE_KEY_CONTROL_LEFT,
        GRACE_KEY_CONTROL_RIGHT, GRACE_KEY_ALT_LEFT, GRACE_KEY_ALT_RIGHT,
        GRACE_KEY_META_LEFT, GRACE_KEY_META_RIGHT, GRACE_KEY_CAPS_LOCK,
        GRACE_KEY_PRINT_SCREEN, GRACE_KEY_SCROLL_LOCK, GRACE_KEY_PAUSE,
        GRACE_KEY_CONTEXT_MENU, GRACE_KEY_NUMPAD_ENTER,
    };
    for (size_t i = 0; i < sizeof(specials) / sizeof(specials[0]); i++) {
        KeySym sym = expected_special(specials[i]);
        if (specials[i] == GRACE_KEY_META_LEFT && XKeysymToKeycode(dpy, sym) == 0)
            sym = XK_Meta_L;
        if (specials[i] == GRACE_KEY_META_RIGHT && XKeysymToKeycode(dpy, sym) == 0)
            sym = XK_Meta_R;
        test_one_key(dpy, specials[i], sym, 0, shift_kc);
    }

    /* Auto-shift check: uppercase and ANSI-shifted symbols must report
     * ShiftMask on the wire (they cannot be produced without Shift). */
    {
        struct { int code; KeySym sym; } shifted[] = {
            {'A', XK_A}, {'Z', XK_Z}, {'!', XK_exclam}, {'@', XK_at},
            {'~', XK_asciitilde}, {'?', XK_question}, {'_', XK_underscore},
        };
        for (size_t i = 0; i < sizeof(shifted) / sizeof(shifted[0]); i++) {
            XEvent ev;
            KeyCode kc = XKeysymToKeycode(dpy, shifted[i].sym);
            drain_events(dpy);
            int r1 = grace_key(0, shifted[i].code);
            int got = wait_key_event(dpy, KeyPress, kc, &ev);
            report(r1 == 0 && got && (ev.xkey.state & ShiftMask) != 0,
                   "shifted '%c' KeyPress carries ShiftMask (state=0x%x)", shifted[i].code,
                   got ? ev.xkey.state : 0);
            int r2 = grace_key(1, shifted[i].code);
            got = wait_key_event(dpy, KeyRelease, kc, &ev);
            report(r2 == 0 && got, "shifted '%c' release received", shifted[i].code);
        }
    }

    /* Caps_Lock is a toggle: press it once more to restore the lock state. */
    drain_events(dpy);
    {
        XEvent ev;
        KeyCode caps_kc = XKeysymToKeycode(dpy, XK_Caps_Lock);
        int r1 = grace_key(0, GRACE_KEY_CAPS_LOCK);
        int g1 = wait_key_event(dpy, KeyPress, caps_kc, &ev);
        int r2 = grace_key(1, GRACE_KEY_CAPS_LOCK);
        int g2 = wait_key_event(dpy, KeyRelease, caps_kc, &ev);
        report(r1 == 0 && r2 == 0 && g1 && g2, "second Caps_Lock tap to restore state");
    }

    /* Auto-repeat: two downs (shifted key) produce two KeyPress, one up. */
    {
        XEvent e1, e2, e3;
        KeyCode kc = XKeysymToKeycode(dpy, XK_B);
        drain_events(dpy);
        int r1 = grace_key(0, 'B');
        int r2 = grace_key(0, 'B');
        int g1 = wait_key_event(dpy, KeyPress, kc, &e1);
        int g2 = wait_key_event(dpy, KeyPress, kc, &e2);
        int good = r1 == 0 && r2 == 0 && g1 && g2 &&
                   (e1.xkey.state & ShiftMask) != 0 && (e2.xkey.state & ShiftMask) != 0;
        report(good, "auto-repeat 'B' down/down -> 2 shifted KeyPress events (got %d, shifts %d/%d)",
               g1 + g2, g1 ? ((e1.xkey.state & ShiftMask) != 0) : 0,
               g2 ? ((e2.xkey.state & ShiftMask) != 0) : 0);
        int r3 = grace_key(1, 'B');
        int g3 = wait_key_event(dpy, KeyRelease, kc, &e3);
        report(r3 == 0 && g3, "auto-repeat 'B' up -> KeyRelease");
        report(wait_shift_state(dpy, shift_kc, 0), "auto-repeat 'B': Shift_L released after key up");
    }

    /* Overlapping shifted keys: Shift_L stays down until the last one is up. */
    {
        drain_events(dpy);
        int a = grace_key(0, 'A');
        int b = grace_key(0, 'Z');
        int s1 = wait_shift_state(dpy, shift_kc, 1);
        int ua = grace_key(1, 'A');
        sleep_ms(30);
        int s2 = shift_is_down_now(dpy, shift_kc); /* must still be held for 'Z' */
        int uz = grace_key(1, 'Z');
        int s3 = wait_shift_state(dpy, shift_kc, 0);
        report(a == 0 && b == 0 && ua == 0 && uz == 0 && s1 && s2 && s3,
               "overlapping 'A'+'Z': shift held after both down (%d), held after 'A' up (%d), released after 'Z' up (%d)",
               s1, s2, s3);
        drain_events(dpy);
    }

    /* Untracked key-up and invalid codes. */
    drain_events(dpy);
    report(grace_key(1, 'Q') == 0, "untracked key up 'Q' returned 0");
    report(grace_key(0, 0x1ff) < 0, "invalid key code 0x1ff -> negative");
    report(grace_key(2, 'a') < 0, "invalid key action 2 -> negative");
    report(grace_key(0, 0) < 0, "key code 0 -> negative");
    report(wait_shift_state(dpy, shift_kc, 0), "Shift_L not stuck after edge-case keys");
}

int main(void)
{
    Display *dpy = XOpenDisplay(NULL);
    if (dpy == NULL) {
        fprintf(stderr, "SMOKE ABORT: cannot open display '%s'\n", XDisplayName(NULL));
        return 2;
    }
    int scr = DefaultScreen(dpy);
    Window root = RootWindow(dpy, scr);
    int sw = DisplayWidth(dpy, scr), sh = DisplayHeight(dpy, scr);
    printf("X server: %s, root %dx%d, depth %d, image byte order %s\n",
           DisplayString(dpy), sw, sh, DefaultDepth(dpy, scr),
           (BitmapBitOrder(dpy) == LSBFirst) ? "LSBFirst" : "MSBFirst");
    if (sw != 640 || sh != 480) {
        fprintf(stderr, "SMOKE ABORT: test requires a 640x480 screen (got %dx%d)\n", sw, sh);
        XCloseDisplay(dpy);
        return 2;
    }

    int ev = 0, er = 0, maj = 0, min = 0;
    int have_xtest = XTestQueryExtension(dpy, &ev, &er, &maj, &min);
    printf("XTEST extension: %s (major %d minor %d)\n", have_xtest ? "present" : "MISSING", maj, min);

    /* Paint a 4-quadrant test pattern into a window covering the root. */
    XColor redc = {0, 0, 0, 0, 0, 0}, greenc = {0, 0, 0, 0, 0, 0};
    XColor bluec = {0, 0, 0, 0, 0, 0}, whitec = {0, 0, 0, 0, 0, 0};
    Colormap cmap = DefaultColormap(dpy, scr);
    XAllocNamedColor(dpy, cmap, "red", &redc, &redc);
    XAllocNamedColor(dpy, cmap, "green", &greenc, &greenc);
    XAllocNamedColor(dpy, cmap, "blue", &bluec, &bluec);
    XAllocNamedColor(dpy, cmap, "white", &whitec, &whitec);

    Pixmap pm = XCreatePixmap(dpy, root, 640, 480, (unsigned int)DefaultDepth(dpy, scr));
    GC gc = XCreateGC(dpy, pm, 0, NULL);
    XSetForeground(dpy, gc, redc.pixel);
    XFillRectangle(dpy, pm, gc, 0, 0, 320, 240);
    XSetForeground(dpy, gc, greenc.pixel);
    XFillRectangle(dpy, pm, gc, 320, 0, 320, 240);
    XSetForeground(dpy, gc, bluec.pixel);
    XFillRectangle(dpy, pm, gc, 0, 240, 320, 240);
    XSetForeground(dpy, gc, whitec.pixel);
    XFillRectangle(dpy, pm, gc, 320, 240, 320, 240);

    XSetWindowAttributes swa;
    swa.override_redirect = True;
    swa.background_pixmap = pm;
    swa.event_mask = StructureNotifyMask | KeyPressMask | KeyReleaseMask |
                     ButtonPressMask | ButtonReleaseMask;
    Window win = XCreateWindow(dpy, root, 0, 0, 640, 480, 0,
                               DefaultDepth(dpy, scr), InputOutput, DefaultVisual(dpy, scr),
                               CWOverrideRedirect | CWBackPixmap | CWEventMask, &swa);
    XMapRaised(dpy, win);
    XSync(dpy, False);
    {
        XEvent e;
        int mapped = 0;
        for (int i = 0; i < 500 && !mapped; i++) {
            while (XPending(dpy) > 0) {
                XNextEvent(dpy, &e);
                if (e.type == MapNotify)
                    mapped = 1;
            }
            if (!mapped)
                sleep_ms(1);
        }
        printf("test window mapped: %s\n", mapped ? "yes" : "no");
    }

    unsigned char *buf = (unsigned char *)malloc(BUF_CAP);
    if (buf == NULL) {
        fprintf(stderr, "SMOKE ABORT: out of memory\n");
        return 2;
    }

    /* Initial state. */
    uint64_t ss = grace_screen_size();
    report(ss == PACK(640, 480), "grace_screen_size() = %dx%d (want 640x480)",
           (int)(ss >> 32), (int)(ss & 0xffffffffu));
    report(grace_last_size() == 0, "grace_last_size() == 0 before first capture");

    /* Before any successful capture, input coordinates are native pixels. */
    if (have_xtest) {
        int rx = -1, ry = -1;
        unsigned int mask = 0;
        int rc = grace_mouse(0, 77, 66, 0, 0);
        int ok = wait_pointer(dpy, root, 77, 66, 0, 0, &rx, &ry, &mask);
        report(rc == 0 && ok, "pre-capture move(77,66) uses native space: pointer=(%d,%d)", rx, ry);
        report(grace_last_size() == 0, "grace_last_size() still 0 after pre-capture input");
    }

    test_capture(buf);

    if (have_xtest) {
        test_mouse(dpy, root, buf);
        test_keyboard(dpy, win);
    } else {
        printf("SKIP: XTEST missing, cannot test input injection\n");
        report(grace_mouse(0, 10, 10, 0, 0) < 0, "mouse without XTEST returns negative");
        report(grace_key(0, 'a') < 0, "key without XTEST returns negative");
    }

    test_x_error_survival(dpy, root, buf, have_xtest);

    printf("\nSUMMARY: %d passed, %d failed\n", g_pass, g_fail);

    free(buf);
    XFreeGC(dpy, gc);
    XFreePixmap(dpy, pm);
    XDestroyWindow(dpy, win);
    XCloseDisplay(dpy);
    return g_fail == 0 ? 0 : 1;
}
