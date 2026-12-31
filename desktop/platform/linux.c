/*
 * linux.c - Grace native shim for X11.
 *
 * Implements the C ABI in grace_platform.h:
 *   capture : XGetImage on the default root window -> generic R/G/B mask
 *             extraction -> optional nearest-neighbour downscale ->
 *             libjpeg-turbo in-memory JPEG (jpeg_mem_dest).
 *   input   : XTest fake motion / button / wheel / key events.
 *
 * Build:  cc -std=c11 -O2 -Wall -Wextra -Werror -c linux.c
 * Link :  -lX11 -lXtst -ljpeg
 *
 * Robustness:
 *   - Xlib's default error handler calls exit(). The shim installs process-wide
 *     non-fatal error and I/O error handlers so a protocol error or X server
 *     restart can never kill the agent; a failed/dead cached Display* is
 *     dropped and transparently reopened on the next call.
 *   - g_last_size/g_last_w/g_last_h describe the most recent SUCCESSFUL
 *     capture and are preserved across failed capture attempts, so input keeps
 *     using the coordinate space of the frame the client is still showing.
 *
 * The cached Display* and key state are not mutex-protected; the agent is
 * single-threaded (see grace_platform.h).
 */
#define _POSIX_C_SOURCE 200809L

#include "grace_platform.h"

#include <limits.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

#include <jpeglib.h>

/* ------------------------------------------------------------------------ */
/* Shared state and Xlib error/connection handling                          */
/* ------------------------------------------------------------------------ */

static Display *g_dpy = NULL;       /* lazily opened, cached */
static int g_xtest_state = 0;       /* 0 = unknown, 1 = available, -1 = missing */

/*
 * Logical dimensions of the most recent SUCCESSFUL capture. Preserved across
 * failed captures (only updated after a new capture succeeds). 0 before the
 * first successful capture.
 */
static uint64_t g_last_size = 0;
static uint32_t g_last_w = 0;
static uint32_t g_last_h = 0;

static void reset_input_state(void); /* defined with the keyboard state */

/*
 * Xlib error handling.
 *
 * XSetErrorHandler/XSetIOErrorHandler are process-wide (Xlib has no per-display
 * variant). We install them once, before the first XOpenDisplay:
 *
 *   - x_error_handler records the protocol error and returns 0 instead of
 *     exiting. Guarded sections read the flag and treat the failing call as
 *     failed (and drop/reopen the display).
 *   - x_io_error_handler runs when the connection is dead (server crashed or
 *     restarted). It forgets the cached Display* and longjmps back to the
 *     guarded call, which returns a negative error to the caller. The dead
 *     Display is abandoned rather than XCloseDisplay'd, because closing a
 *     dead socket would flush into the same I/O error again.
 *
 * Every Xlib call that can perform I/O runs between x_begin() and x_end().
 * The agent is single-threaded, so one static jump buffer is enough. If an
 * I/O error happens outside a guarded shim call (e.g. another Xlib client in
 * the same process), the handler exits as Xlib would have done.
 */
static int g_xerror_flag = 0;
static int g_handlers_installed = 0;
static jmp_buf g_xio_jmp;
static int g_xio_guard = 0;

static int x_error_handler(Display *dpy, XErrorEvent *ev)
{
    (void)dpy;
    (void)ev;
    g_xerror_flag = 1;
    return 0; /* non-fatal: never let a BadWindow/BadMatch kill the agent */
}

static int x_io_error_handler(Display *dpy)
{
    (void)dpy;
    /* Connection is gone: forget the handle and stale key/button state. */
    g_dpy = NULL;
    g_xtest_state = 0;
    reset_input_state();
    if (g_xio_guard) {
        g_xio_guard = 0;
        longjmp(g_xio_jmp, 1);
    }
    _exit(1); /* outside any shim call: mimic Xlib's fatal I/O behaviour */
    return 0; /* unreachable */
}

/*
 * Drop a failed/dead display so the next call reopens it. Deliberately does
 * not call XCloseDisplay(): on a dead socket its flush re-enters the I/O
 * error handler. Leaking one Display struct per failure is harmless.
 */
static void x_drop_display(void)
{
    g_dpy = NULL;
    g_xtest_state = 0;
    reset_input_state();
}

/*
 * Begin a guarded Xlib section. This MUST be a macro, not a helper function:
 * setjmp has to record the calling function's stack frame, which is still
 * alive when the I/O error handler longjmps back. Returns 0 normally,
 * non-zero after an I/O error longjmp (the handler already dropped the
 * display in that case, so callers just return an error).
 */
#define x_begin() (g_xerror_flag = 0, g_xio_guard = 1, setjmp(g_xio_jmp))

/* End a guarded section; returns non-zero if an X protocol error occurred. */
static int x_end(void)
{
    int err = g_xerror_flag;
    g_xerror_flag = 0;
    g_xio_guard = 0;
    return err;
}

static Display *get_display(void)
{
    if (!g_handlers_installed) {
        XSetErrorHandler(x_error_handler);
        XSetIOErrorHandler(x_io_error_handler);
        g_handlers_installed = 1;
    }
    if (g_dpy == NULL) {
        g_dpy = XOpenDisplay(NULL);
        if (g_dpy != NULL) {
            g_xtest_state = 0;
            g_xerror_flag = 0;
        }
    }
    return g_dpy;
}

/* Returns 0 if XTest is usable, -3 if the extension is missing, -1 if there
 * is no display or the connection was lost (display already dropped). */
static int ensure_xtest(void)
{
    Display *dpy = get_display();
    if (dpy == NULL)
        return -1;
    if (g_xtest_state == 0) {
        int ev = 0, err = 0, maj = 0, min = 0;
        if (x_begin() != 0)
            return -1;
        int ok = XTestQueryExtension(dpy, &ev, &err, &maj, &min);
        int xerr = x_end();
        if (xerr != 0) {
            x_drop_display();
            return -1;
        }
        g_xtest_state = ok ? 1 : -1;
    }
    return g_xtest_state == 1 ? 0 : -3;
}

static uint64_t pack_dims(int w, int h)
{
    return ((uint64_t)(uint32_t)w << 32) | (uint64_t)(uint32_t)h;
}

/* ------------------------------------------------------------------------ */
/* Capture: channel extraction                                              */
/* ------------------------------------------------------------------------ */

/*
 * One colour channel described by an arbitrary contiguous X11 pixel mask.
 * Handles 5/6/8/10-bit channels generically via shift + exact rescale to 8 bit.
 */
typedef struct {
    unsigned long mask;
    int shift;
    unsigned long max;
    int direct8;
    int use_lut;
    unsigned int lut[1024];
} channel_map;

static void channel_init(channel_map *c, unsigned long mask)
{
    memset(c, 0, sizeof(*c));
    c->mask = mask;
    if (mask == 0)
        return;

    int shift = 0;
    while (shift < 32 && ((mask >> shift) & 1UL) == 0)
        shift++;
    unsigned long m = mask >> shift;
    c->shift = shift;
    c->max = m;

    if (m == 255UL) {
        c->direct8 = 1;
    } else if (m >= 1UL && m <= 1023UL) {
        c->use_lut = 1;
        for (unsigned long v = 0; v <= m; v++)
            c->lut[v] = (unsigned int)((v * 255UL + m / 2UL) / m);
    }
}

static unsigned int channel_get(const channel_map *c, unsigned long pixel)
{
    if (c->mask == 0 || c->max == 0)
        return 0;
    unsigned long v = (pixel & c->mask) >> c->shift;
    if (c->direct8)
        return (unsigned int)v;
    if (c->use_lut) {
        if (v > c->max)
            v = c->max;
        return c->lut[v];
    }
    return (unsigned int)((v * 255UL + c->max / 2UL) / c->max);
}

/* ------------------------------------------------------------------------ */
/* Capture: JPEG encoding via libjpeg(-turbo)                               */
/* ------------------------------------------------------------------------ */

struct jpeg_err_ctx {
    struct jpeg_error_mgr pub;
    jmp_buf jb;
};

static void jpeg_err_exit(j_common_ptr cinfo)
{
    struct jpeg_err_ctx *e = (struct jpeg_err_ctx *)cinfo->err;
    longjmp(e->jb, 1);
}

uint64_t grace_last_size(void)
{
    /* Logical size of the last successful capture; preserved on failures. */
    return g_last_size;
}

uint64_t grace_screen_size(void)
{
    Display *dpy = get_display();
    if (dpy == NULL)
        return 0;
    /* Round-trip so a dead connection is detected (and dropped) here. */
    if (x_begin() != 0)
        return 0;
    XSync(dpy, False);
    int xerr = x_end();
    if (xerr != 0) {
        x_drop_display();
        return 0;
    }
    int scr = DefaultScreen(dpy);
    int w = DisplayWidth(dpy, scr);
    int h = DisplayHeight(dpy, scr);
    if (w <= 0 || h <= 0)
        return 0;
    return pack_dims(w, h);
}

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

typedef struct {
    XImage *img;
    int dw, dh, ow, oh;
    const int *colmap;
    const channel_map *rmap;
    const channel_map *gmap;
    const channel_map *bmap;
    unsigned char *out;
    size_t cap;
    int quality;
} jpeg_job;

/*
 * Encode the selected XImage rows into job->out as JPEG.
 * Returns JPEG length (> 0), -2 if job->cap is too small, -4 on a libjpeg
 * error, -5 on allocation failure. This lives in its own function so that
 * libjpeg's setjmp/longjmp never spans grace_capture_jpeg's parameters.
 */
static long encode_image_jpeg(jpeg_job *jobp)
{
    jpeg_job *volatile job = jobp;
    struct jpeg_compress_struct cinfo;
    struct jpeg_err_ctx jerr;
    unsigned char **mem_slot;
    unsigned long *size_slot;
    unsigned char *row;

    mem_slot = (unsigned char **)calloc(1, sizeof(*mem_slot));
    size_slot = (unsigned long *)calloc(1, sizeof(*size_slot));
    row = (unsigned char *)malloc((size_t)job->ow * 3u);
    if (mem_slot == NULL || size_slot == NULL || row == NULL) {
        free(mem_slot);
        free(size_slot);
        free(row);
        return -5;
    }

    cinfo.err = jpeg_std_error(&jerr.pub);
    jerr.pub.error_exit = jpeg_err_exit;

    if (setjmp(jerr.jb) != 0) {
        jpeg_destroy_compress(&cinfo);
        if (*mem_slot != NULL)
            free(*mem_slot);
        free(mem_slot);
        free(size_slot);
        free(row);
        return -4;
    }

    jpeg_create_compress(&cinfo);
    jpeg_mem_dest(&cinfo, mem_slot, size_slot);
    cinfo.image_width = (JDIMENSION)job->ow;
    cinfo.image_height = (JDIMENSION)job->oh;
    cinfo.input_components = 3;
    cinfo.in_color_space = JCS_RGB;
    jpeg_set_defaults(&cinfo);
    jpeg_set_quality(&cinfo, job->quality, TRUE);
    jpeg_start_compress(&cinfo, TRUE);

    for (int y = 0; y < job->oh; y++) {
        long long sy = ((long long)y * (long long)job->dh) / (long long)job->oh;
        if (sy >= job->dh)
            sy = job->dh - 1;
        unsigned char *dst = row;
        for (int x = 0; x < job->ow; x++) {
            unsigned long px = XGetPixel(job->img, job->colmap[x], (int)sy);
            dst[0] = (unsigned char)channel_get(job->rmap, px);
            dst[1] = (unsigned char)channel_get(job->gmap, px);
            dst[2] = (unsigned char)channel_get(job->bmap, px);
            dst += 3;
        }
        JSAMPROW rp[1];
        rp[0] = row;
        jpeg_write_scanlines(&cinfo, rp, 1);
    }

    jpeg_finish_compress(&cinfo);
    jpeg_destroy_compress(&cinfo);

    {
        unsigned long jlen = *size_slot;
        unsigned char *jbuf = *mem_slot;
        free(mem_slot);
        free(size_slot);
        free(row);
        if (jbuf == NULL || jlen == 0) {
            free(jbuf);
            return -4;
        }
        if ((size_t)jlen > job->cap) {
            free(jbuf);
            return -2; /* caller must retry with a larger buffer */
        }
        memcpy(job->out, jbuf, (size_t)jlen);
        free(jbuf);
        return (long)jlen;
    }
}

long grace_capture_jpeg(unsigned char *out, size_t cap, int max_width, int quality)
{
    /*
     * g_last_size/g_last_w/g_last_h are intentionally NOT cleared here: they
     * describe the last frame that was actually produced and only change when
     * a new capture succeeds. A failed capture (including -2 buffer-too-small)
     * leaves input coordinate mapping on the frame the client still shows.
     */
    if (out == NULL)
        return -1;
    if (cap == 0)
        return -2;

    if (quality < 1)
        quality = 1;
    if (quality > 100)
        quality = 100;

    Display *dpy = get_display();
    if (dpy == NULL)
        return -1; /* cannot open display */

    int dw = 0;
    int dh = 0;
    XImage *img = NULL;

    if (x_begin() != 0)
        return -1; /* fatal I/O error: the handler already dropped the display */

    {
        int scr = DefaultScreen(dpy);
        int w = DisplayWidth(dpy, scr);
        int h = DisplayHeight(dpy, scr);
        if (w > 0 && h > 0) {
            dw = w;
            dh = h;
            img = XGetImage(dpy, RootWindow(dpy, scr), 0, 0, (unsigned int)w,
                            (unsigned int)h, AllPlanes, ZPixmap);
        }
    }
    int xerr = x_end();

    if (xerr != 0) {
        /* Protocol error during the grab: discard and reopen next call. */
        if (img != NULL)
            XDestroyImage(img);
        x_drop_display();
        return (dw > 0 && dh > 0) ? -3 : -1;
    }
    if (img == NULL) {
        /* Stale/failed grab: drop the display so the next call reopens it. */
        x_drop_display();
        return (dw > 0 && dh > 0) ? -3 : -1;
    }

    if (img->red_mask == 0 && img->green_mask == 0 && img->blue_mask == 0) {
        /* PseudoColor / grayscale visual: no TrueColor masks to decode. */
        XDestroyImage(img);
        return -6;
    }

    /* Output dimensions: proportional nearest-neighbour downscale. */
    int ow = dw;
    int oh = dh;
    compute_output_dims(max_width, dw, dh, &ow, &oh);
    if (ow < 1 || oh < 1) {
        XDestroyImage(img);
        return -5;
    }

    int *colmap = (int *)malloc((size_t)ow * sizeof(int));
    if (colmap == NULL) {
        XDestroyImage(img);
        return -5;
    }
    for (int x = 0; x < ow; x++) {
        long long sx = ((long long)x * (long long)dw) / (long long)ow;
        if (sx >= dw)
            sx = dw - 1;
        colmap[x] = (int)sx;
    }

    channel_map rmap, gmap, bmap;
    channel_init(&rmap, img->red_mask);
    channel_init(&gmap, img->green_mask);
    channel_init(&bmap, img->blue_mask);

    jpeg_job job;
    job.img = img;
    job.dw = dw;
    job.dh = dh;
    job.ow = ow;
    job.oh = oh;
    job.colmap = colmap;
    job.rmap = &rmap;
    job.gmap = &gmap;
    job.bmap = &bmap;
    job.out = out;
    job.cap = cap;
    job.quality = quality;

    long ret = encode_image_jpeg(&job);
    free(colmap);
    XDestroyImage(img);

    if (ret <= 0)
        return ret;

    /* Success: publish the new logical size for input coordinate mapping. */
    g_last_size = pack_dims(ow, oh);
    g_last_w = (uint32_t)ow;
    g_last_h = (uint32_t)oh;
    return ret;
}

/* ------------------------------------------------------------------------ */
/* Input: pointer / buttons / wheel (XTest)                                 */
/* ------------------------------------------------------------------------ */

/*
 * Translate logical coordinates (space of the most recent successful capture,
 * or native screen when there has never been a capture) into native root
 * coordinates. Out-of-range values are clamped to the nearest edge pixel.
 */
static int map_to_screen(int x, int y, int *sx, int *sy)
{
    Display *dpy = g_dpy;
    if (dpy == NULL)
        return -1;
    int scr = DefaultScreen(dpy);
    int w = DisplayWidth(dpy, scr);
    int h = DisplayHeight(dpy, scr);
    if (w <= 0 || h <= 0)
        return -1;

    int lw = g_last_w > 0 ? (int)g_last_w : w;
    int lh = g_last_h > 0 ? (int)g_last_h : h;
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

    long long px = ((long long)x * (long long)w) / (long long)lw;
    long long py = ((long long)y * (long long)h) / (long long)lh;
    if (px >= w)
        px = w - 1;
    if (py >= h)
        py = h - 1;

    *sx = (int)px;
    *sy = (int)py;
    return 0;
}

int grace_mouse(int action, int x, int y, int button, int delta)
{
    if (action != 0 && action != 1 && action != 2 && action != 4)
        return -1;
    if ((action == 1 || action == 2) && (button < 0 || button > 2))
        return -1;

    Display *dpy = get_display();
    if (dpy == NULL)
        return -1;
    int ready = ensure_xtest();
    if (ready != 0)
        return ready; /* -3 XTest missing, -1 connection lost */

    if (action == 0) {
        int sx = 0, sy = 0;
        if (map_to_screen(x, y, &sx, &sy) != 0)
            return -1;
        if (x_begin() != 0)
            return -1;
        int ok = XTestFakeMotionEvent(dpy, -1, sx, sy, 0);
        if (ok)
            XSync(dpy, False);
        int xerr = x_end();
        if (!ok || xerr != 0) {
            x_drop_display();
            return -4;
        }
        return 0;
    }

    if (action == 1 || action == 2) {
        static const unsigned int btn_map[3] = { 1u, 2u, 3u }; /* L, M, R */
        if (x_begin() != 0)
            return -1;
        int ok = XTestFakeButtonEvent(dpy, btn_map[button],
                                      action == 1 ? True : False, 0);
        if (ok)
            XSync(dpy, False);
        int xerr = x_end();
        if (!ok || xerr != 0) {
            x_drop_display();
            return -4;
        }
        return 0;
    }

    /* action == 4: wheel. Positive delta = up (button 4), negative = down (5). */
    if (delta == 0)
        return 0;
    if (x_begin() != 0)
        return -1;
    long long d = (long long)delta;
    long long mag = d < 0 ? -d : d;
    if (mag > 100)
        mag = 100; /* sanity cap on notches per call */
    int n = (int)mag;
    unsigned int btn = d > 0 ? 4u : 5u;
    int ok = 1;
    for (int i = 0; i < n && ok; i++) {
        ok = XTestFakeButtonEvent(dpy, btn, True, 0) &&
             XTestFakeButtonEvent(dpy, btn, False, 0);
    }
    if (ok)
        XSync(dpy, False);
    int xerr = x_end();
    if (!ok || xerr != 0) {
        x_drop_display();
        return -4;
    }
    return 0;
}

/* ------------------------------------------------------------------------ */
/* Input: keyboard (XTest)                                                  */
/* ------------------------------------------------------------------------ */

#define KEY_STATE_COUNT 0x130

typedef struct {
    unsigned char down;       /* key currently held via grace_key            */
    unsigned char auto_shift; /* Shift_L was pressed on behalf of this key   */
    KeyCode kc;               /* keycode that was pressed                    */
} key_slot;

static key_slot g_keys[KEY_STATE_COUNT];
static int g_auto_shift = 0;  /* number of held keys relying on auto Shift_L */
static KeyCode g_shift_kc = 0;

static void reset_input_state(void)
{
    memset(g_keys, 0, sizeof(g_keys));
    g_auto_shift = 0;
    g_shift_kc = 0;
}

static KeySym special_keysym(int code)
{
    switch (code) {
    case GRACE_KEY_ENTER:          return XK_Return;
    case GRACE_KEY_ESCAPE:         return XK_Escape;
    case GRACE_KEY_TAB:            return XK_Tab;
    case GRACE_KEY_BACKSPACE:      return XK_BackSpace;
    case GRACE_KEY_DELETE:         return XK_Delete;
    case GRACE_KEY_INSERT:         return XK_Insert;
    case GRACE_KEY_HOME:           return XK_Home;
    case GRACE_KEY_END:            return XK_End;
    case GRACE_KEY_PAGE_UP:        return XK_Prior;
    case GRACE_KEY_PAGE_DOWN:      return XK_Next;
    case GRACE_KEY_LEFT:           return XK_Left;
    case GRACE_KEY_RIGHT:          return XK_Right;
    case GRACE_KEY_UP:             return XK_Up;
    case GRACE_KEY_DOWN:           return XK_Down;
    case GRACE_KEY_F1:             return XK_F1;
    case GRACE_KEY_F2:             return XK_F2;
    case GRACE_KEY_F3:             return XK_F3;
    case GRACE_KEY_F4:             return XK_F4;
    case GRACE_KEY_F5:             return XK_F5;
    case GRACE_KEY_F6:             return XK_F6;
    case GRACE_KEY_F7:             return XK_F7;
    case GRACE_KEY_F8:             return XK_F8;
    case GRACE_KEY_F9:             return XK_F9;
    case GRACE_KEY_F10:            return XK_F10;
    case GRACE_KEY_F11:            return XK_F11;
    case GRACE_KEY_F12:            return XK_F12;
    case GRACE_KEY_SHIFT_LEFT:     return XK_Shift_L;
    case GRACE_KEY_SHIFT_RIGHT:    return XK_Shift_R;
    case GRACE_KEY_CONTROL_LEFT:   return XK_Control_L;
    case GRACE_KEY_CONTROL_RIGHT:  return XK_Control_R;
    case GRACE_KEY_ALT_LEFT:       return XK_Alt_L;
    case GRACE_KEY_ALT_RIGHT:      return XK_Alt_R;
    /* "Meta" means the Super/Windows/Command key. (On evdev keymaps
     * XK_Meta_L lives on the Alt key's shifted level, so avoid it unless
     * Super is unavailable; resolve_key() falls back to it.) */
    case GRACE_KEY_META_LEFT:      return XK_Super_L;
    case GRACE_KEY_META_RIGHT:     return XK_Super_R;
    case GRACE_KEY_CAPS_LOCK:      return XK_Caps_Lock;
    case GRACE_KEY_PRINT_SCREEN:   return XK_Print;
    case GRACE_KEY_SCROLL_LOCK:    return XK_Scroll_Lock;
    case GRACE_KEY_PAUSE:          return XK_Pause;
    case GRACE_KEY_CONTEXT_MENU:   return XK_Menu;
    case GRACE_KEY_NUMPAD_ENTER:   return XK_KP_Enter;
    default:                       return NoSymbol;
    }
}

typedef struct {
    KeyCode kc;
    int need_shift;
} key_resolve;

/*
 * Resolve a contract key code against the server keymap.
 * Returns 0 on success, -1 on connection loss/no display (display already
 * dropped), -2 if the code is not mappable on the current keymap.
 */
static int resolve_key(int code, key_resolve *out)
{
    Display *dpy = g_dpy;
    out->kc = 0;
    out->need_shift = 0;
    if (dpy == NULL)
        return -1;

    int printable = (code >= 32 && code <= 126);
    /* volatile: ks is updated after setjmp (Super->Meta fallback) and read
     * later; this also keeps gcc's conservative -Wclobbered quiet. */
    volatile KeySym ks = printable ? (KeySym)code : special_keysym(code);
    if (ks == NoSymbol)
        return -2;

    if (x_begin() != 0)
        return -1;

    KeyCode kc = XKeysymToKeycode(dpy, ks);
    if (kc == 0 && ks == XK_Super_L) {
        ks = XK_Meta_L;
        kc = XKeysymToKeycode(dpy, ks);
    }
    if (kc == 0 && ks == XK_Super_R) {
        ks = XK_Meta_R;
        kc = XKeysymToKeycode(dpy, ks);
    }

    int need_shift = 0;
    int ok = (kc != 0);
    KeySym *syms = NULL;
    int per = 0;
    if (ok && printable) {
        /* Look up the keycode's two-level (unshifted / shifted) mapping. */
        syms = XGetKeyboardMapping(dpy, kc, 1, &per);
        if (syms == NULL) {
            ok = 0;
        } else if (per > 0 && syms[0] == ks) {
            need_shift = 0;
        } else if (per > 1 && syms[1] == ks) {
            need_shift = 1;
        } else {
            int found = -1;
            for (int i = 0; i < per; i++) {
                if (syms[i] == ks) {
                    found = i;
                    break;
                }
            }
            need_shift = (found > 0) ? 1 : 0;
        }
    }

    int xerr = x_end();
    if (syms != NULL)
        XFree(syms); /* memory only; safe even if the connection failed */
    if (xerr != 0) {
        x_drop_display();
        return -1;
    }
    if (!ok)
        return -2;

    out->kc = kc;
    out->need_shift = need_shift;
    return 0;
}

/* Send one XTest key event and flush with a round-trip.
 * Returns 0 on success, -1 if there is no display, -4 on call/protocol failure
 * (the display is then dropped and reopened on the next call). */
static int x_test_key(KeyCode kc, int press)
{
    Display *dpy = g_dpy;
    if (dpy == NULL)
        return -1;
    if (x_begin() != 0)
        return -1;
    int ok = XTestFakeKeyEvent(dpy, (unsigned int)kc, press ? True : False, 0);
    if (ok)
        XSync(dpy, False);
    int xerr = x_end();
    if (!ok || xerr != 0) {
        x_drop_display();
        return -4;
    }
    return 0;
}

int grace_key(int action, int code)
{
    if (action != 0 && action != 1)
        return -1;
    if (code < 0 || code >= KEY_STATE_COUNT)
        return -1;

    if (get_display() == NULL)
        return -1;
    int ready = ensure_xtest();
    if (ready != 0)
        return ready; /* -3 XTest missing, -1 connection lost */

    key_resolve kr;
    int rr = resolve_key(code, &kr);
    if (rr != 0)
        return rr; /* -1 connection lost / no display, -2 unmappable */

    key_slot *slot = &g_keys[code];

    if (action == 0) {
        if (slot->down) {
            /* Auto-repeat: key already held; Shift (if any) is already down. */
            return x_test_key(kr.kc, 1);
        }

        int shift = kr.need_shift;
        int pressed_shift_now = 0;
        if (shift) {
            if (g_auto_shift == 0) {
                if (g_shift_kc == 0) {
                    key_resolve skr;
                    if (resolve_key(GRACE_KEY_SHIFT_LEFT, &skr) != 0)
                        return -1;
                    g_shift_kc = skr.kc;
                }
                int rc = x_test_key(g_shift_kc, 1);
                if (rc != 0)
                    return rc;
                pressed_shift_now = 1;
            }
            g_auto_shift++;
        }

        int rc = x_test_key(kr.kc, 1);
        if (rc != 0) {
            /* If the display was dropped, state was already reset. */
            if (g_dpy != NULL && shift && g_auto_shift > 0) {
                g_auto_shift--;
                if (pressed_shift_now && g_auto_shift == 0 && g_shift_kc != 0)
                    (void)x_test_key(g_shift_kc, 0);
            }
            return rc;
        }
        slot->down = 1;
        slot->auto_shift = (unsigned char)shift;
        slot->kc = kr.kc;
        return 0;
    }

    /* action == 1: key up */
    if (slot->down) {
        KeyCode kc = slot->kc;
        int had_shift = slot->auto_shift;
        slot->down = 0;
        slot->auto_shift = 0;

        int rc = x_test_key(kc, 0);
        if (rc != 0)
            return rc; /* display dropped; state already reset */
        if (had_shift && g_auto_shift > 0) {
            g_auto_shift--;
            if (g_auto_shift == 0 && g_shift_kc != 0) {
                int src = x_test_key(g_shift_kc, 0);
                if (src != 0)
                    return src;
            }
        }
        return 0;
    }

    /* Untracked key-up: release only the key itself; never touch Shift here. */
    return x_test_key(kr.kc, 0);
}
