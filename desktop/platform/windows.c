/*
 * windows.c - Grace native shim for Win32 (pure C11).
 *
 * Implements the C ABI in grace_platform.h:
 *   capture : GetDC(NULL) + CreateCompatibleBitmap + BitBlt(SRCCOPY|CAPTUREBLT)
 *             + GetDIBits(32bpp, top-down) -> optional nearest-neighbour
 *             downscale -> 24bpp BGR frame -> WIC JPEG encoder into an
 *             HGLOBAL IStream -> copy to caller buffer.
 *   input   : SendInput for absolute mouse motion, buttons, wheel and
 *             virtual-key keyboard events (with synthetic left Shift for
 *             uppercase / shifted ASCII characters).
 *
 * Build (MSVC):
 *   cl /TC /std:c11 /W3 /c windows.c
 * Build (clang-cl):
 *   clang-cl /TC /std:c11 /W3 /c windows.c
 * Build (mingw-w64 gcc):
 *   gcc -std=c11 -O2 -Wall -Wextra -c windows.c
 * Link libraries: user32 gdi32 ole32 windowscodecs uuid
 *   (cl: user32.lib gdi32.lib ole32.lib windowscodecs.lib uuid.lib)
 *
 * Notes / requirements:
 *   - WIC needs COM initialized; grace_capture_jpeg calls CoInitializeEx and
 *     matches it with CoUninitialize (or tolerates an already-initialized
 *     apartment on the calling thread).
 *   - Input injection works only in the interactive session/desktop; SendInput
 *     fails (-> -4) if the foreground window belongs to a higher-integrity
 *     (elevated) process or the secure desktop is active.
 *   - Coordinates are mapped from the last successful capture's logical space
 *     (preserved across failed captures) to actual screen pixels, then
 *     normalized to 0..65535 for MOUSEEVENTF_ABSOLUTE.
 *   - For crisp, correctly scaled captures on high-DPI displays, make the
 *     host executable Per-Monitor-V2 DPI aware (manifest). Without it, GDI
 *     and GetSystemMetrics consistently see the virtualized 96-DPI size.
 */
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601 /* Windows 7+ for WIC 1.0 */
#endif
#ifndef WINVER
#define WINVER 0x0601
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif

#include "grace_platform.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <windows.h>
#include <objbase.h>
#include <objidl.h>
#include <oleauto.h>
#include <initguid.h> /* instantiate CLSID_WICImagingFactory etc. in wincodec.h */
#include <wincodec.h>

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

uint64_t grace_last_size(void)
{
    return g_last_size;
}

uint64_t grace_screen_size(void)
{
    int w = GetSystemMetrics(SM_CXSCREEN);
    int h = GetSystemMetrics(SM_CYSCREEN);
    if (w <= 0 || h <= 0)
        return 0;
    return pack_dims((uint32_t)w, (uint32_t)h);
}

/* ------------------------------------------------------------------------ */
/* Capture: GDI screen grab                                                 */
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

/*
 * Grab the primary screen into a freshly allocated top-down 32bpp BGRA
 * buffer (bytes B, G, R, X per pixel; matches BI_RGB 32bpp GetDIBits output).
 * Returns NULL on failure.
 */
static unsigned char *capture_screen_bgra(int *out_w, int *out_h)
{
    int sw = GetSystemMetrics(SM_CXSCREEN);
    int sh = GetSystemMetrics(SM_CYSCREEN);
    if (sw <= 0 || sh <= 0)
        return NULL;

    HDC hScreen = GetDC(NULL);
    if (hScreen == NULL)
        return NULL;
    HDC hMem = CreateCompatibleDC(hScreen);
    if (hMem == NULL) {
        ReleaseDC(NULL, hScreen);
        return NULL;
    }
    HBITMAP hBmp = CreateCompatibleBitmap(hScreen, sw, sh);
    if (hBmp == NULL) {
        DeleteDC(hMem);
        ReleaseDC(NULL, hScreen);
        return NULL;
    }

    unsigned char *dib = NULL;
    HGDIOBJ oldBmp = SelectObject(hMem, hBmp);
    if (oldBmp != NULL && oldBmp != HGDI_ERROR) {
        BOOL blt = BitBlt(hMem, 0, 0, sw, sh, hScreen, 0, 0, SRCCOPY | CAPTUREBLT);
        SelectObject(hMem, oldBmp); /* deselect before GetDIBits */

        if (blt) {
            size_t size = (size_t)sw * (size_t)sh * 4u;
            dib = (unsigned char *)malloc(size);
            if (dib != NULL) {
                BITMAPINFO bmi;
                memset(&bmi, 0, sizeof(bmi));
                bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
                bmi.bmiHeader.biWidth = sw;
                bmi.bmiHeader.biHeight = -sh; /* negative = top-down rows */
                bmi.bmiHeader.biPlanes = 1;
                bmi.bmiHeader.biBitCount = 32;
                bmi.bmiHeader.biCompression = BI_RGB;

                int rows = GetDIBits(hMem, hBmp, 0, (UINT)sh, dib, &bmi, DIB_RGB_COLORS);
                if (rows != sh) {
                    free(dib);
                    dib = NULL;
                }
            }
        }
    }

    DeleteObject(hBmp);
    DeleteDC(hMem);
    ReleaseDC(NULL, hScreen);

    if (dib == NULL)
        return NULL;
    *out_w = sw;
    *out_h = sh;
    return dib;
}

/* ------------------------------------------------------------------------ */
/* Capture: WIC JPEG encoder                                                */
/* ------------------------------------------------------------------------ */

/*
 * Encode a top-down 24bpp BGR buffer as JPEG into out[0..cap].
 * bgr has no row padding: stride == w * 3.
 * Returns JPEG length (> 0), -2 if cap is too small, -4 encoder failure,
 * -5 allocation failure.
 */
static long wic_encode_jpeg(unsigned char *bgr, int w, int h, int quality,
                            unsigned char *out, size_t cap)
{
    /* Validate dimensions: WritePixels takes UINT stride/size, so the packed
     * 24bpp frame must fit in 32 bits (protects against absurd metrics). */
    if (w <= 0 || h <= 0)
        return -1;
    if ((unsigned long long)w * 3ULL * (unsigned long long)h > 0xFFFFFFFFULL)
        return -5;

    IStream *stream = NULL;
    IWICImagingFactory *factory = NULL;
    IWICStream *wic_stream = NULL;
    IWICBitmapEncoder *encoder = NULL;
    IWICBitmapFrameEncode *frame = NULL;
    IPropertyBag2 *props = NULL;
    long ret = -4;

    HRESULT hr = CreateStreamOnHGlobal(NULL, TRUE, &stream);
    if (FAILED(hr) || stream == NULL)
        return -5;

    hr = CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER,
                          &IID_IWICImagingFactory, (void **)&factory);
    if (FAILED(hr) || factory == NULL)
        goto cleanup;

    hr = IWICImagingFactory_CreateStream(factory, &wic_stream);
    if (FAILED(hr) || wic_stream == NULL)
        goto cleanup;

    hr = IWICStream_InitializeFromIStream(wic_stream, stream);
    if (FAILED(hr))
        goto cleanup;

    hr = IWICImagingFactory_CreateEncoder(factory, &GUID_ContainerFormatJpeg,
                                          NULL, &encoder);
    if (FAILED(hr) || encoder == NULL)
        goto cleanup;

    hr = IWICBitmapEncoder_Initialize(encoder, (IStream *)wic_stream,
                                      WICBitmapEncoderNoCache);
    if (FAILED(hr))
        goto cleanup;

    hr = IWICBitmapEncoder_CreateNewFrame(encoder, &frame, &props);
    if (FAILED(hr) || frame == NULL)
        goto cleanup;

    if (props != NULL) {
        /* JPEG encoder quality option: L"ImageQuality", VT_R4 in 0.0..1.0. */
        PROPBAG2 opt;
        VARIANT var;
        memset(&opt, 0, sizeof(opt));
        opt.pstrName = (LPOLESTR)L"ImageQuality";
        memset(&var, 0, sizeof(var));
        V_VT(&var) = VT_R4;
        V_R4(&var) = (float)quality / 100.0f;
        (void)IPropertyBag2_Write(props, 1, &opt, &var);
    }

    hr = IWICBitmapFrameEncode_Initialize(frame, props);
    if (FAILED(hr))
        goto cleanup;

    hr = IWICBitmapFrameEncode_SetSize(frame, (UINT)w, (UINT)h);
    if (FAILED(hr))
        goto cleanup;

    WICPixelFormatGUID fmt = GUID_WICPixelFormat24bppBGR;
    hr = IWICBitmapFrameEncode_SetPixelFormat(frame, &fmt);
    if (FAILED(hr))
        goto cleanup;
    if (memcmp(&fmt, &GUID_WICPixelFormat24bppBGR, sizeof(GUID)) != 0)
        goto cleanup; /* encoder refused the packed 24bpp BGR layout */

    {
        UINT stride = (UINT)w * 3u;
        UINT total = stride * (UINT)h;
        hr = IWICBitmapFrameEncode_WritePixels(frame, (UINT)h, stride, total, bgr);
        if (FAILED(hr))
            goto cleanup;
    }

    hr = IWICBitmapFrameEncode_Commit(frame);
    if (FAILED(hr))
        goto cleanup;

    hr = IWICBitmapEncoder_Commit(encoder);
    if (FAILED(hr))
        goto cleanup;

    /* Release the encoding pipeline so every byte is flushed to the stream. */
    IPropertyBag2_Release(props);
    props = NULL;
    IWICBitmapFrameEncode_Release(frame);
    frame = NULL;
    IWICBitmapEncoder_Release(encoder);
    encoder = NULL;
    IWICStream_Release(wic_stream);
    wic_stream = NULL;

    {
        LARGE_INTEGER zero;
        ULARGE_INTEGER length;
        zero.QuadPart = 0;
        length.QuadPart = 0;

        hr = IStream_Seek(stream, zero, STREAM_SEEK_END, &length);
        if (FAILED(hr) || length.QuadPart == 0 || length.QuadPart > 0xFFFFFFFFULL)
            goto cleanup;
        if (length.QuadPart > (ULONGLONG)cap) {
            ret = -2; /* caller must retry with a larger buffer */
            goto cleanup;
        }
        hr = IStream_Seek(stream, zero, STREAM_SEEK_SET, NULL);
        if (FAILED(hr))
            goto cleanup;
        {
            ULONG got = 0;
            hr = IStream_Read(stream, out, (ULONG)length.QuadPart, &got);
            if (FAILED(hr) || (ULONGLONG)got != length.QuadPart)
                goto cleanup;
            ret = (long)got;
        }
    }

cleanup:
    if (props != NULL)
        IPropertyBag2_Release(props);
    if (frame != NULL)
        IWICBitmapFrameEncode_Release(frame);
    if (encoder != NULL)
        IWICBitmapEncoder_Release(encoder);
    if (wic_stream != NULL)
        IWICStream_Release(wic_stream);
    if (factory != NULL)
        IWICImagingFactory_Release(factory);
    if (stream != NULL)
        IStream_Release(stream);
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

    int dw = 0, dh = 0;
    unsigned char *dib = capture_screen_bgra(&dw, &dh);
    if (dib == NULL)
        return -3;

    int ow = dw, oh = dh;
    compute_output_dims(max_width, dw, dh, &ow, &oh);
    if (ow < 1 || oh < 1) {
        free(dib);
        return -5;
    }
    /* Keep the packed 24bpp frame inside 32-bit WIC sizes (and size_t on
     * 32-bit builds) for absurdly large virtual screens. */
    if ((unsigned long long)ow * 3ULL * (unsigned long long)oh > 0xFFFFFFFFULL) {
        free(dib);
        return -5;
    }

    size_t stride = (size_t)ow * 3u;
    unsigned char *frame_buf = (unsigned char *)malloc(stride * (size_t)oh);
    if (frame_buf == NULL) {
        free(dib);
        return -5;
    }

    if (ow == dw && oh == dh) {
        /* Native size: strip the unused fourth byte of each BGRA pixel. */
        for (int y = 0; y < dh; y++) {
            const unsigned char *src = dib + (size_t)y * (size_t)dw * 4u;
            unsigned char *dst = frame_buf + (size_t)y * stride;
            for (int x = 0; x < dw; x++) {
                dst[0] = src[0];
                dst[1] = src[1];
                dst[2] = src[2];
                src += 4;
                dst += 3;
            }
        }
    } else {
        /* Proportional nearest-neighbour downscale directly to 24bpp BGR. */
        int *colmap = (int *)malloc((size_t)ow * sizeof(int));
        if (colmap == NULL) {
            free(dib);
            free(frame_buf);
            return -5;
        }
        for (int x = 0; x < ow; x++) {
            long long sx = ((long long)x * (long long)dw) / (long long)ow;
            if (sx >= dw)
                sx = dw - 1;
            colmap[x] = (int)sx;
        }
        for (int y = 0; y < oh; y++) {
            long long sy = ((long long)y * (long long)dh) / (long long)oh;
            if (sy >= dh)
                sy = dh - 1;
            const unsigned char *srow = dib + (size_t)sy * (size_t)dw * 4u;
            unsigned char *dst = frame_buf + (size_t)y * stride;
            for (int x = 0; x < ow; x++) {
                const unsigned char *sp = srow + (size_t)colmap[x] * 4u;
                dst[0] = sp[0];
                dst[1] = sp[1];
                dst[2] = sp[2];
                dst += 3;
            }
        }
        free(colmap);
    }
    free(dib);

    HRESULT hrco = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    int com_owned = SUCCEEDED(hrco);
    if (!com_owned && hrco != RPC_E_CHANGED_MODE) {
        free(frame_buf);
        return -1;
    }

    long ret = wic_encode_jpeg(frame_buf, ow, oh, quality, out, cap);

    if (com_owned)
        CoUninitialize();
    free(frame_buf);

    if (ret <= 0)
        return ret;

    g_last_size = pack_dims((uint32_t)ow, (uint32_t)oh);
    g_last_w = (uint32_t)ow;
    g_last_h = (uint32_t)oh;
    return ret;
}

/* ------------------------------------------------------------------------ */
/* Input: SendInput helpers                                                 */
/* ------------------------------------------------------------------------ */

static int send_mouse(DWORD flags, LONG dx, LONG dy, DWORD mouse_data)
{
    INPUT in;
    memset(&in, 0, sizeof(in));
    in.type = INPUT_MOUSE;
    in.mi.dx = dx;
    in.mi.dy = dy;
    in.mi.mouseData = mouse_data;
    in.mi.dwFlags = flags;
    in.mi.time = 0;
    in.mi.dwExtraInfo = 0;
    return SendInput(1, &in, (int)sizeof(in)) == 1 ? 0 : -4;
}

/*
 * Send a virtual-key event. Extended keys (arrows, Insert/Delete/Home/End/
 * PageUp/PageDown, right Ctrl/Alt, Windows keys, Apps, PrintScreen, numpad
 * Enter) carry KEYEVENTF_EXTENDEDKEY. `up` selects KEYEVENTF_KEYUP.
 */
static int send_vk(WORD vk, int extended, int up)
{
    INPUT in;
    memset(&in, 0, sizeof(in));
    in.type = INPUT_KEYBOARD;
    in.ki.wVk = vk;
    in.ki.wScan = (WORD)MapVirtualKeyW((UINT)vk, MAPVK_VK_TO_VSC);
    in.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0);
    in.ki.time = 0;
    in.ki.dwExtraInfo = 0;
    return SendInput(1, &in, (int)sizeof(in)) == 1 ? 0 : -4;
}

/* ------------------------------------------------------------------------ */
/* Input: mouse                                                             */
/* ------------------------------------------------------------------------ */

int grace_mouse(int action, int x, int y, int button, int delta)
{
    if (action == 0) {
        int sw = GetSystemMetrics(SM_CXSCREEN);
        int sh = GetSystemMetrics(SM_CYSCREEN);
        if (sw <= 1 || sh <= 1)
            return -1;

        int lw = g_last_w > 0 ? (int)g_last_w : sw;
        int lh = g_last_h > 0 ? (int)g_last_h : sh;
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

        long long sx = ((long long)x * (long long)sw) / (long long)lw;
        long long sy = ((long long)y * (long long)sh) / (long long)lh;
        if (sx >= sw)
            sx = sw - 1;
        if (sy >= sh)
            sy = sh - 1;

        /* Normalize to the 0..65535 virtual-screen range of SendInput. */
        long long nx = (sx * 65535LL + (sw - 1) / 2) / (sw - 1);
        long long ny = (sy * 65535LL + (sh - 1) / 2) / (sh - 1);
        if (nx < 0)
            nx = 0;
        if (nx > 65535)
            nx = 65535;
        if (ny < 0)
            ny = 0;
        if (ny > 65535)
            ny = 65535;

        return send_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, (LONG)nx, (LONG)ny, 0);
    }

    if (action == 1 || action == 2) {
        DWORD down, up;
        switch (button) {
        case 0: down = MOUSEEVENTF_LEFTDOWN; up = MOUSEEVENTF_LEFTUP; break;
        case 1: down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; break;
        case 2: down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; break;
        default: return -1;
        }
        return send_mouse(action == 1 ? down : up, 0, 0, 0);
    }

    if (action == 4) {
        if (delta == 0)
            return 0;
        long long d = (long long)delta;
        if (d > 100)
            d = 100;
        if (d < -100)
            d = -100;
        /* One notch = WHEEL_DELTA (120); positive = wheel up. */
        LONG amount = (LONG)(d * (long long)WHEEL_DELTA);
        return send_mouse(MOUSEEVENTF_WHEEL, 0, 0, (DWORD)amount);
    }

    return -1;
}

/* ------------------------------------------------------------------------ */
/* Input: keyboard                                                          */
/* ------------------------------------------------------------------------ */

#define KEY_STATE_COUNT 0x130

typedef struct {
    WORD vk;
    unsigned char extended;
    unsigned char need_shift;
} key_map;

typedef struct {
    unsigned char down;       /* key currently held via grace_key           */
    unsigned char auto_shift; /* left Shift was pressed on behalf of key    */
    WORD vk;                  /* VK that was pressed                        */
    unsigned char extended;
} key_slot;

static key_slot g_keys[KEY_STATE_COUNT];
static int g_auto_shift = 0; /* number of held keys relying on auto Shift  */

/*
 * Map printable ASCII (32..126, US layout) and GRACE_KEY_* codes to a
 * virtual-key + extended flag + shift requirement. Returns 0 on success,
 * -1 for unknown codes.
 */
static int resolve_key(int code, key_map *out)
{
    memset(out, 0, sizeof(*out));

    if (code >= 'a' && code <= 'z') {
        out->vk = (WORD)(code - 'a' + 'A'); /* VK for letters is uppercase */
        return 0;
    }
    if (code >= 'A' && code <= 'Z') {
        out->vk = (WORD)code;
        out->need_shift = 1;
        return 0;
    }
    if (code >= '0' && code <= '9') {
        out->vk = (WORD)code;
        return 0;
    }

    switch (code) {
    /* space and OEM punctuation (US layout) */
    case ' ': out->vk = VK_SPACE; return 0;
    case ';': out->vk = VK_OEM_1; return 0;
    case ':': out->vk = VK_OEM_1; out->need_shift = 1; return 0;
    case '=': out->vk = VK_OEM_PLUS; return 0;
    case '+': out->vk = VK_OEM_PLUS; out->need_shift = 1; return 0;
    case ',': out->vk = VK_OEM_COMMA; return 0;
    case '<': out->vk = VK_OEM_COMMA; out->need_shift = 1; return 0;
    case '-': out->vk = VK_OEM_MINUS; return 0;
    case '_': out->vk = VK_OEM_MINUS; out->need_shift = 1; return 0;
    case '.': out->vk = VK_OEM_PERIOD; return 0;
    case '>': out->vk = VK_OEM_PERIOD; out->need_shift = 1; return 0;
    case '/': out->vk = VK_OEM_2; return 0;
    case '?': out->vk = VK_OEM_2; out->need_shift = 1; return 0;
    case '`': out->vk = VK_OEM_3; return 0;
    case '~': out->vk = VK_OEM_3; out->need_shift = 1; return 0;
    case '[': out->vk = VK_OEM_4; return 0;
    case '{': out->vk = VK_OEM_4; out->need_shift = 1; return 0;
    case '\\': out->vk = VK_OEM_5; return 0;
    case '|': out->vk = VK_OEM_5; out->need_shift = 1; return 0;
    case ']': out->vk = VK_OEM_6; return 0;
    case '}': out->vk = VK_OEM_6; out->need_shift = 1; return 0;
    case '\'': out->vk = VK_OEM_7; return 0;
    case '"': out->vk = VK_OEM_7; out->need_shift = 1; return 0;
    /* shifted digits */
    case '!': out->vk = '1'; out->need_shift = 1; return 0;
    case '@': out->vk = '2'; out->need_shift = 1; return 0;
    case '#': out->vk = '3'; out->need_shift = 1; return 0;
    case '$': out->vk = '4'; out->need_shift = 1; return 0;
    case '%': out->vk = '5'; out->need_shift = 1; return 0;
    case '^': out->vk = '6'; out->need_shift = 1; return 0;
    case '&': out->vk = '7'; out->need_shift = 1; return 0;
    case '*': out->vk = '8'; out->need_shift = 1; return 0;
    case '(': out->vk = '9'; out->need_shift = 1; return 0;
    case ')': out->vk = '0'; out->need_shift = 1; return 0;
    default: break;
    }

    switch (code) {
    case GRACE_KEY_ENTER: out->vk = VK_RETURN; return 0;
    case GRACE_KEY_ESCAPE: out->vk = VK_ESCAPE; return 0;
    case GRACE_KEY_TAB: out->vk = VK_TAB; return 0;
    case GRACE_KEY_BACKSPACE: out->vk = VK_BACK; return 0;
    case GRACE_KEY_DELETE: out->vk = VK_DELETE; out->extended = 1; return 0;
    case GRACE_KEY_INSERT: out->vk = VK_INSERT; out->extended = 1; return 0;
    case GRACE_KEY_HOME: out->vk = VK_HOME; out->extended = 1; return 0;
    case GRACE_KEY_END: out->vk = VK_END; out->extended = 1; return 0;
    case GRACE_KEY_PAGE_UP: out->vk = VK_PRIOR; out->extended = 1; return 0;
    case GRACE_KEY_PAGE_DOWN: out->vk = VK_NEXT; out->extended = 1; return 0;
    case GRACE_KEY_LEFT: out->vk = VK_LEFT; out->extended = 1; return 0;
    case GRACE_KEY_RIGHT: out->vk = VK_RIGHT; out->extended = 1; return 0;
    case GRACE_KEY_UP: out->vk = VK_UP; out->extended = 1; return 0;
    case GRACE_KEY_DOWN: out->vk = VK_DOWN; out->extended = 1; return 0;
    case GRACE_KEY_F1: out->vk = VK_F1; return 0;
    case GRACE_KEY_F2: out->vk = VK_F2; return 0;
    case GRACE_KEY_F3: out->vk = VK_F3; return 0;
    case GRACE_KEY_F4: out->vk = VK_F4; return 0;
    case GRACE_KEY_F5: out->vk = VK_F5; return 0;
    case GRACE_KEY_F6: out->vk = VK_F6; return 0;
    case GRACE_KEY_F7: out->vk = VK_F7; return 0;
    case GRACE_KEY_F8: out->vk = VK_F8; return 0;
    case GRACE_KEY_F9: out->vk = VK_F9; return 0;
    case GRACE_KEY_F10: out->vk = VK_F10; return 0;
    case GRACE_KEY_F11: out->vk = VK_F11; return 0;
    case GRACE_KEY_F12: out->vk = VK_F12; return 0;
    case GRACE_KEY_SHIFT_LEFT: out->vk = VK_LSHIFT; return 0;
    case GRACE_KEY_SHIFT_RIGHT: out->vk = VK_RSHIFT; return 0;
    case GRACE_KEY_CONTROL_LEFT: out->vk = VK_LCONTROL; return 0;
    case GRACE_KEY_CONTROL_RIGHT: out->vk = VK_RCONTROL; out->extended = 1; return 0;
    case GRACE_KEY_ALT_LEFT: out->vk = VK_LMENU; return 0;
    case GRACE_KEY_ALT_RIGHT: out->vk = VK_RMENU; out->extended = 1; return 0;
    case GRACE_KEY_META_LEFT: out->vk = VK_LWIN; out->extended = 1; return 0;
    case GRACE_KEY_META_RIGHT: out->vk = VK_RWIN; out->extended = 1; return 0;
    case GRACE_KEY_CAPS_LOCK: out->vk = VK_CAPITAL; return 0;
    case GRACE_KEY_PRINT_SCREEN: out->vk = VK_SNAPSHOT; out->extended = 1; return 0;
    case GRACE_KEY_SCROLL_LOCK: out->vk = VK_SCROLL; return 0;
    case GRACE_KEY_PAUSE: out->vk = VK_PAUSE; return 0;
    case GRACE_KEY_CONTEXT_MENU: out->vk = VK_APPS; out->extended = 1; return 0;
    case GRACE_KEY_NUMPAD_ENTER: out->vk = VK_RETURN; out->extended = 1; return 0;
    default: return -1;
    }
}

int grace_key(int action, int code)
{
    if (action != 0 && action != 1)
        return -1;
    if (code < 0 || code >= KEY_STATE_COUNT)
        return -1;

    key_map km;
    if (resolve_key(code, &km) != 0)
        return -2; /* not mappable */

    key_slot *slot = &g_keys[code];

    if (action == 0) {
        if (slot->down) {
            /* Auto-repeat: key already held; Shift (if any) is still down. */
            return send_vk(km.vk, km.extended, 0);
        }

        int shift = km.need_shift;
        int pressed_shift_now = 0;
        if (shift) {
            if (g_auto_shift == 0) {
                int src = send_vk(VK_LSHIFT, 0, 0);
                if (src != 0)
                    return src;
                pressed_shift_now = 1;
            }
            g_auto_shift++;
        }

        int rc = send_vk(km.vk, km.extended, 0);
        if (rc != 0 && shift) {
            g_auto_shift--;
            if (pressed_shift_now && g_auto_shift == 0)
                (void)send_vk(VK_LSHIFT, 0, 1);
        }
        if (rc == 0) {
            slot->down = 1;
            slot->auto_shift = (unsigned char)shift;
            slot->vk = km.vk;
            slot->extended = km.extended;
        }
        return rc;
    }

    /* action == 1: key up */
    if (slot->down) {
        WORD vk = slot->vk;
        int extended = slot->extended;
        int had_shift = slot->auto_shift;
        slot->down = 0;
        slot->auto_shift = 0;

        int rc = send_vk(vk, extended, 1);
        if (had_shift && g_auto_shift > 0) {
            g_auto_shift--;
            if (g_auto_shift == 0 && send_vk(VK_LSHIFT, 0, 1) != 0 && rc == 0)
                rc = -4;
        }
        return rc;
    }

    /* Untracked key-up: release only the key itself; never touch Shift here. */
    return send_vk(km.vk, km.extended, 1);
}
