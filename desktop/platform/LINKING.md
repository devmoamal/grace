# Grace native platform shims - linking & integration notes

`grace_platform.h` is the exact C ABI. Each platform is one self-contained C11
translation unit implementing:

- `grace_capture_jpeg`, `grace_last_size`, `grace_screen_size`
- `grace_mouse`, `grace_key`

Files (all in `desktop/platform/`):

| File | Purpose |
| --- | --- |
| `grace_platform.h` | C ABI contract (pre-existing) |
| `linux.c` | X11 + XTest + libjpeg-turbo implementation |
| `macos.c` | CoreGraphics + ApplicationServices + ImageIO + CoreFoundation implementation |
| `windows.c` | Win32 GDI + WIC + SendInput implementation |
| `linux_smoke.c` | Xvfb smoke test for `linux.c` (not part of the agent build) |
| `LINKING.md` | this file |

## Blood `Ffi` `Link` manifest values

Paths in `c_sources` are relative to whatever root the Ffi manifest resolves
sources against; adjust the prefix if needed.

### Linux

```
c_sources:  ["desktop/platform/linux.c"]
libs:       ["X11", "Xtst", "jpeg"]
frameworks: []
```

- Compile: `clang -std=c11 -O2 -Wall -Wextra -c linux.c` (gcc works too).
- Link: `-lX11 -lXtst -ljpeg` (i.e. `libx11-dev`, `libxtst-dev`, `libjpeg-turbo8-dev` / `libjpeg-dev`).
- No `-lm`, no `-lpthread`.
- X11 headers pull in nothing else; XTest is queried at runtime with
  `XTestQueryExtension` and input calls return `-3` if the extension is absent.
- `XOpenDisplay(NULL)` is opened lazily on first call and cached; a failed open
  returns `-1` and is retried on the next call (so the agent can start before X).
- Xlib error handling (process-wide, installed once before the first open):
  - `XSetErrorHandler` records protocol errors and returns `0` instead of
    letting Xlib's default handler `exit()` the agent. A failing X call turns
    into a negative return code.
  - `XSetIOErrorHandler` handles a dead connection (X server crash/restart):
    it forgets the cached `Display*` and `longjmp`s back to the guarded call,
    which returns `-1`/`-4`/`0`. The dead `Display` is abandoned (never
    `XCloseDisplay`'d on a dead socket) and a fresh connection is opened on the
    **next** call, so the agent recovers transparently once X is back.
  - Because `setjmp` must run in the caller's stack frame, the guard is a macro
    (`x_begin()`) used directly inside each function that talks to X, and every
    Xlib call that can do I/O sits between `x_begin()` and `x_end()`.
  - Side effect to be aware of: these handlers are process-global. Other Xlib
    clients in the same process benefit from the non-fatal protocol errors; an
    I/O error on a non-shim Xlib connection while no shim guard is active still
    terminates the process via `_exit(1)` (Xlib's default fatal behaviour).

### macOS

```
c_sources:  ["desktop/platform/macos.c"]
libs:       []
frameworks: ["ApplicationServices", "CoreGraphics", "ImageIO", "CoreFoundation"]
```

- Compile: `clang -std=c11 -O2 -Wall -Wextra -c macos.c -framework ApplicationServices -framework CoreGraphics -framework ImageIO -framework CoreFoundation`
- Link: `-framework ApplicationServices -framework CoreGraphics -framework ImageIO -framework CoreFoundation`
- No `-fobjc-arc` / ObjC runtime needed; pure C11.
- `CGDisplayCreateImage` is deprecated on recent SDKs (screen-capture
  replacement is ScreenCaptureKit); `macos.c` suppresses
  `-Wdeprecated-declarations` with a clang pragma so the build stays quiet.
- TCC permissions (see caveats below): Screen Recording for capture,
  Accessibility for input.

### Windows

```
c_sources:  ["desktop/platform/windows.c"]
libs:       ["user32", "gdi32", "ole32", "windowscodecs", "uuid"]
frameworks: []
```

- MSVC: `cl /TC /std:c11 /W3 /c windows.c` then link
  `user32.lib gdi32.lib ole32.lib windowscodecs.lib uuid.lib`.
- clang-cl: `clang-cl /TC /std:c11 /W3 /c windows.c` + the same libs.
- mingw-w64: `gcc -std=c11 -O2 -Wall -Wextra -c windows.c` and link
  `-luser32 -lgdi32 -lole32 -lwindowscodecs -luuid`.
- The file defines `_WIN32_WINNT`/`WINVER` 0x0601 (Vista/7+ WIC),
  `WIN32_LEAN_AND_MEAN`, `COBJMACROS`, and includes `<initguid.h>` before
  `<wincodec.h>` so `CLSID_WICImagingFactory`, `IID_IWICImagingFactory`,
  `GUID_ContainerFormatJpeg` and the WIC pixel-format GUIDs are instantiated in
  the TU. `uuid` is still listed because the linker also accepts the GUIDs from
  the import library; keeping it is harmless.

## Behaviour shared by all three shims

### Return codes

| Value | Meaning |
| --- | --- |
| `> 0` | `grace_capture_jpeg`: JPEG byte length written to `out` |
| `-2` | capture: `cap` too small (buffer untouched, retry with larger `cap`); key: code not mappable on this platform |
| `-1` | bad argument / no display / COM init failure |
| `-3` | screen grab failed; Linux also: XTest extension missing |
| `-4` | encoder failed; input injection call failed (XTest/SendInput/CGWarp) |
| `-5` | allocation failure; macOS also: Accessibility permission not granted |
| `-6` | Linux: root visual has no TrueColor R/G/B masks (e.g. 8-bit PseudoColor) |

`grace_last_size()` returns the packed logical `width<<32 | height` of the most
recent **successful** capture. It is `0` before the first success and, crucially,
is **preserved across failed capture attempts** (`-2` buffer too small, `-1`,
`-3`, `-4`, `-5`, `-6`, …). Only a successful capture updates it. This keeps
`grace_mouse` coordinates aligned with the frame the client is still showing
even when a capture attempt fails (for example, a too-small buffer between
frames). Failed captures never modify the caller's buffer.

### Coordinate mapping (important for the agent)

`grace_mouse` `x,y` are in the logical space of `grace_last_size()`:

- If the last successful capture was downscaled (`max_width`), input
  coordinates are scaled back up to native screen coordinates. This stays true
  across later failed capture attempts (the last successful size is kept).
- If there has been no successful capture yet (`grace_last_size() == 0`), they
  are treated as native screen pixels.
- Out-of-range values are clamped to the nearest edge pixel; invalid actions or
  buttons return `-1` before any permission/display work.
- On macOS specifically, capture/`grace_last_size()` are in display **pixels**
  (e.g. 2880x1800 on a 2x Retina display) while `CGEvent`/`CGWarpMouseCursorPosition`
  use global display **points** (1440x900). `macos.c` converts between the two.
- Windows: SendInput absolute coordinates are normalized 0..65535 using
  `SM_CXSCREEN-1` / `SM_CYSCREEN-1` after mapping logical -> native pixels.

**Button and wheel events do not move the pointer.** Action 0 (move) is the
only action that changes the cursor position; actions 1, 2 and 4 act at the
current cursor location and ignore `x,y` (XTest button events have no
coordinates; macOS/Windows use the current cursor position). The agent/client
should send a move (action 0) before clicking when the pointer might not
already be at the target. If the UI can produce a tap/click without a prior
move, have the agent emit a move event first.

`delta` for action 4 is in notches, positive = up/away. All shims clamp the
magnitude per call to 100 notches. Linux maps +1 to button 4 press+release and
-1 to button 5 press+release, repeated `abs(delta)` times; Windows sends
`delta * WHEEL_DELTA` (120) in one `MOUSEEVENTF_WHEEL`; macOS sends a line
scroll event with `wheel1 = delta`.

### Keyboard behaviour

- `action` 0 = key down, 1 = key up. Auto-repeat is produced by sending more
  key-down events (a repeated down while the key is logically held re-sends
  only the key press; auto-shift is not re-pressed).
- Printable ASCII 32..126 and all `GRACE_KEY_*` codes are mapped on all three
  platforms (US/ANSI layout). Unknown codes return `-2`.
- Shifted characters (uppercase letters and `!@#$%^&*()_+{}|:"<>?~`):
  - Linux: looks up the server keymap with `XKeysymToKeycode` +
    `XGetKeyboardMapping` and temporarily presses `Shift_L` when the keysym is
    on the shifted level. This is keymap-driven (not a hardcoded ANSI table), so
    characters the server maps unshifted on another key (e.g. keypad `(`, `)`
    or ISO 102nd-key `<`) are sent without Shift and still produce the right
    character.
  - Linux/Windows: auto-Shift is reference-counted, so overlapping shifted
    keys (`A` down, `Z` down, `A` up, `Z` up) keep Shift held until the last
    one is released; key-up releases the key and then Shift when the count
    reaches zero. State is per code (`0..0x12f`).
  - macOS: uses a hardcoded **US ANSI** virtual-keycode table (it does not
    consult the active macOS input source). `grace_key` tracks Shift, Control,
    Option (Alt) and Command (Meta) keys pressed through `GRACE_KEY_*`, left
    and right separately, and sets every keyboard event's flags to that tracked
    state OR'd with `kCGEventFlagMaskShift` for uppercase/shifted ASCII. So
    holding Command/Control/Option via `grace_key` is preserved on subsequent
    key events (Cmd+C, Shift+arrows, etc.); other flags are never clobbered.
    Local physical modifiers are ignored.
- `GRACE_KEY_META_LEFT/RIGHT` mean the Super/Windows/Command key on all
  platforms (Linux uses `XK_Super_L/R` with a fallback to `XK_Meta_L/R` only if
  Super is unmapped — evdev maps `XK_Meta_L` onto Alt's shifted level).
- Untracked key-up events release just that key (never a synthetic Shift).
- For shifted characters, Linux and Windows synthesize Shift down/up around
  the key press; macOS sets the Shift flag bit on the event instead.
- Clamping/validation: `quality` → 1..100; wheel `delta` → ±100 notches
  (`INT_MIN`/`INT_MAX` safe); `max_width <= 0` or `>= screen width` → native
  size; unknown key codes → `-2`; invalid actions/buttons → `-1`; `out == NULL`
  → `-1`; `cap == 0` → `-2`. Windows additionally rejects frame sizes that
  would overflow 32-bit WIC `UINT` strides.
- No thread safety: the cached display, key state and (on Windows) COM
  apartment are designed for the single-threaded agent loop.

## Linux specifics & caveats

- Capture: `XGetImage(root, 0, 0, w, h, AllPlanes, ZPixmap)`; pixel values are
  read with `XGetPixel` (handles LSB/MSB byte order, 15/16/24/32 bpp packing)
  and decoded via each channel's `red_mask`/`green_mask`/`blue_mask` with
  generic shift + rescale-to-8-bit (8-bit direct, ≤10-bit via LUT, wider via
  integer rescale). No BGRX layout assumption.
- Downscale is nearest-neighbour (`sx = x * dw / ow`, `sy = y * dh / oh`),
  proportional with rounding (`oh = (dh*ow + dw/2) / dw`, min 1, never
  upscales). 640->320 gives 320x240; 640->500 gives 500x375.
- JPEG: libjpeg-turbo in-memory destination (`jpeg_mem_dest`), quality clamped
  to 1..100, `jpeg_set_quality(..., TRUE)` (baseline). Errors use
  `setjmp/longjmp` in a helper (`encode_image_jpeg`) so `grace_capture_jpeg`
  parameters are never live across `longjmp` (also keeps gcc `-Wclobbered`
  quiet).
- Unsupported: 8-bit PseudoColor/grayscale roots return `-6` (no colormap
  lookup). Standard 24/32-bit TrueColor X servers (Xorg, Xvfb, Wayland-Xwayland)
  work; pure Wayland without XWayland has no X display and returns `-1`.
- No window manager required: the root window is captured directly.
- X protocol errors never kill the process: a process-wide `XSetErrorHandler`
  records the error and returns 0. Every I/O-capable Xlib call runs inside a
  guarded section (`x_begin()` macro with `setjmp` in the calling frame,
  `x_end()`); if an error flag is set, or `XGetImage` fails/returns NULL, or
  `XTestFake*` fails, the cached `Display*` and input state are dropped.
  - Server crash/restart: the `XSetIOErrorHandler` longjmps out of Xlib,
    forgets the dead `Display` (it is deliberately not `XCloseDisplay`'d) and
    the call returns `-1` (capture/screen size) or `-4`/`-1` (input). The next
    call reopens the display with `XOpenDisplay(NULL)` and re-queries XTest.
  - `grace_screen_size()` does a guarded `XSync` round-trip so a dead server is
    detected there too (returns `0` and drops the handle).
  - Input calls use `XSync` instead of `XFlush` so protocol errors are observed
    deterministically before returning success.
  - `g_last_size` is not cleared when the display is dropped: the logical frame
    size stays valid once a new server connection is established.
  - Validated with the ad-hoc restart test (see Validation): 14/14 checks after
    killing and restarting Xvfb under a live shim.
- Validated only on Xvfb 640x480x24 (depth 24, LSBFirst, 24 bpp). MSBFirst and
  16/30-bit visuals go through the same `XGetPixel` + mask path but were not
  exercised here.

## macOS caveats (written on Linux, NOT compiled against a real SDK)

**This file has not been compiled or run on macOS.** It was checked only with
`clang -fsyntax-only -Wall -Wextra -Werror` against hand-written stub headers
mirroring the CoreFoundation/CoreGraphics/ImageIO/ApplicationServices APIs.
Verify with a real build on a Mac.

- Capture uses `CGDisplayCreateImage(CGMainDisplayID())` and
  `CGImageDestinationCreateWithData(CFSTR("public.jpeg"))` with
  `kCGImageDestinationLossyCompressionQuality = quality/100.0`.
  Downscaling draws into a `CGBitmapContext` (sRGB, 8 bpc, `kCGImageAlphaNoneSkipFirst |
  kCGBitmapByteOrder32Big`) with `kCGInterpolationMedium`.
- Screen Recording permission: without it `CGDisplayCreateImage` returns
  `NULL` (`-3`) or a wallpaper-only/blank image depending on macOS version.
- Accessibility permission: `grace_mouse`/`grace_key` call
  `AXIsProcessTrusted()` first and return `-5` when false. Grant the host
  app/binary Accessibility (System Settings -> Privacy & Security ->
  Accessibility); after granting, the process usually must be restarted.
  Events are posted to `kCGHIDEventTap`.
- `grace_screen_size()` uses `CGDisplayModeGetPixelWidth/Height` of the current
  mode (falls back to `CGDisplayPixelsWide/High`), which matches the pixel
  dimensions of `CGDisplayCreateImage`. Capture and mouse mapping assume that
  match; if a particular macOS version returns a points-sized image instead,
  the first capture still establishes the correct logical space for input.
- **US ANSI layout assumed (hardcoded).** Virtual keycodes (`kVK_*` values
  inlined as `KC_*`) come from a fixed US ANSI table; the shim does not read
  the active macOS input source and does not call `UCKeyTranslate`. On non-US
  layouts keys land on US physical positions, so some characters will produce
  different output. No dead-key/IME/Unicode support.
- Modifier tracking: `GRACE_KEY_SHIFT_*`, `CONTROL_*`, `ALT_*` (Option) and
  `META_*` (Command) down/up are tracked per physical key (left and right
  separate). Each posted keyboard event gets flags = tracked modifiers OR
  `kCGEventFlagMaskShift` when the character needs Shift, so held
  Command/Control/Option are preserved on subsequent keys (e.g. Cmd+C) and no
  longer replaced by a bare Shift flag. Caps Lock toggling is not modelled in
  the flags; local physical modifiers are not consulted.
- Keys with no Mac equivalent: `PRINT_SCREEN -> F13`, `SCROLL_LOCK -> F14`,
  `PAUSE -> F15`, `CONTEXT_MENU -> F16`, `INSERT -> Help/Insert (0x72)`,
  `DELETE -> Forward Delete (0x75)`, `BACKSPACE -> Delete (0x33)`.
- `grace_mouse` move performs `CGWarpMouseCursorPosition` plus a posted
  `kCGEventMouseMoved`. Button events query the current cursor via
  `CGEventCreate(NULL)` + `CGEventGetLocation`. Middle button uses
  `kCGEventOtherMouseDown/Up` with `kCGMouseButtonCenter`.
- `CGDisplayCreateImage` is deprecated as of recent macOS SDKs; the pragma
  silences the warning, but a future SDK could remove it (ScreenCaptureKit
  would then be required).

## Windows caveats (written on Linux, NOT compiled with MSVC/mingw)

**This file has not been compiled or run on Windows.** It was checked only
with `clang -fsyntax-only -Wall -Wextra -Werror` against hand-written stub
headers mirroring the Win32/WIC APIs. Verify with a real build on Windows.

- Capture: `GetDC(NULL)` -> `CreateCompatibleDC` ->
  `CreateCompatibleBitmap(hScreen, w, h)` -> `BitBlt(SRCCOPY | CAPTUREBLT)` ->
  `SelectObject` old bitmap back -> `GetDIBits` into a top-down 32bpp BI_RGB
  buffer (BGRX) -> strip/scale to packed 24bpp BGR (stride = w*3) -> WIC.
  `hBmp` is deleted and DCs released on every path; `GetDIBits` is called with
  the bitmap deselected as required.
- WIC pipeline: `CoInitializeEx(COINIT_APARTMENTTHREADED)` (tolerates
  `RPC_E_CHANGED_MODE`, pairs only its own successful init with
  `CoUninitialize`) -> `CoCreateInstance(CLSID_WICImagingFactory, ..., IID_IWICImagingFactory)` ->
  `CreateStream` + `InitializeFromIStream(CreateStreamOnHGlobal(NULL, TRUE, &stream))` ->
  `CreateEncoder(GUID_ContainerFormatJpeg, NULL)` ->
  `Initialize(wicStream, WICBitmapEncoderNoCache)` ->
  `CreateNewFrame` -> property `ImageQuality` (`VT_R4`, quality/100.0) ->
  frame `Initialize`, `SetSize`, `SetPixelFormat(GUID_WICPixelFormat24bppBGR)`,
  `WritePixels`, `Commit` -> encoder `Commit` -> release WIC objects ->
  `IStream::Seek(END)` gives the exact byte length (returns `-2` if `> cap`) ->
  `Seek(SET)` + `Read` into `out`. All COM objects are released on every path.
  If the JPEG encoder ever refuses `24bppBGR` the capture returns `-4`.
- COM is initialized per capture call; when the agent already initialized COM
  on its thread as STA/MTA this still works.
- `SendInput` requires an interactive desktop (not a service/session 0) and
  the target foreground window must not be at a higher integrity level (UIPI):
  injecting into an elevated ("Run as administrator") window from a normal
  process fails and returns `-4`. Secure desktop/UAC prompts are not reachable.
- DPI: the shim is DPI-unaware-safe because GDI capture, `SM_CXSCREEN/SM_CYSCREEN`
  and `SendInput` absolute mapping all use the same virtualized metrics.
  For full-resolution captures on high-DPI displays, build the host executable
  with a Per-Monitor-V2 DPI-awareness manifest.
- Keyboard uses virtual-key codes (`VK_*`), explicit US-layout table, and
  `MapVirtualKeyW(vk, MAPVK_VK_TO_VSC)` for `wScan`. Shifted characters are
  produced by a synthetic `VK_LSHIFT` down/up pair (reference-counted like
  Linux); letters use the uppercase VK (`'A'..'Z'`) and rely on Shift for
  uppercase. Extended keys set `KEYEVENTF_EXTENDEDKEY`: arrows, Insert,
  Delete, Home, End, PageUp, PageDown, Right Ctrl, Right Alt, Left/Right Win,
  Apps (context menu), PrintScreen, Numpad Enter (VK_RETURN + extended).
  `PAUSE` uses `VK_PAUSE`/scan 0x45 (E1-prefixed key; works in most apps).
- `MapVirtualKeyW`/`GetSystemMetrics`/`SendInput` are user32; GDI is gdi32; COM
  and streams are ole32; WIC is windowscodecs.
- Overflow guards: captures whose packed 24bpp frame would exceed 32-bit
  `UINT`/`size_t` sizes are rejected with `-5`; `delta` is clamped in `long long`
  before conversion; invalid actions/buttons return `-1`. `grace_last_size()`
  is preserved across failed captures like the other platforms.

## Validation performed on this host

Environment: Ubuntu, `clang 18.1.3`, `gcc 13`, Xvfb (X.Org), libjpeg-turbo
8.2.2, `libx11-dev`, `libxtst-dev`.

### 1. Warning-free compile of `linux.c`

```sh
cd desktop/platform
clang -std=c11 -O2 -Wall -Wextra -Werror -c linux.c -o /tmp/linux.o
gcc   -std=c11 -O2 -Wall -Wextra -Werror -c linux.c -o /tmp/linux_gcc.o
```

Output: both commands exit 0 with no diagnostics (re-run after the follow-up
fixes: error handler / reconnect, preserved logical size, overflow guards).

### 2. Smoke test build & run under Xvfb

```sh
cd desktop/platform
clang -std=c11 -O2 -Wall -Wextra -Werror linux_smoke.c linux.c \
    -o /tmp/linux_smoke -lX11 -lXtst -ljpeg

Xvfb :99 -screen 0 640x480x24 &      # background, Xvfb pid saved
sleep 1.5
DISPLAY=:99 /tmp/linux_smoke
kill <xvfb pid>
```

Observed output:

```
X server: :99, root 640x480, depth 24, image byte order LSBFirst
XTEST extension: present (major 2 minor 2)
test window mapped: yes
...
SUMMARY: 496 passed, 0 failed
```

(`linux_smoke` exited 0; run 4 times after the follow-up fixes, 496 passed /
0 failed each time. The first revision had 481 checks; the 15 added checks are
listed below.)

What the 496 checks cover:

- No window manager needed: the test maps an override-redirect 640x480 window
  with a 4-quadrant pattern (red TL, green TR, blue BL, white BR).
- `grace_screen_size()` = 640x480; `grace_last_size()` = 0 before capture.
- Pre-capture input: move(77,66) before any capture maps as native pixels and
  leaves `grace_last_size()` at 0.
- Native capture (`max_width=0`, quality 90, 2 MiB buffer): 5757 bytes, starts
  `FF D8`, ends `FF D9`, `grace_last_size()` = 640x480, decoded JPEG is
  640x480 with quadrant pixels `(254,0,0) (0,255,1) (0,0,254) (255,255,255)`
  — confirms RGB channel order and row orientation (no BGR/RGB swap, no flip).
- `max_width=320` -> 320x240 JPEG with correct quadrant colours;
  `max_width=500` -> 500x375; `max_width=4000` and `max_width=INT_MAX` stay
  640x480; quality `-5`/`999` clamp and succeed.
- Failed captures preserve the logical size: after a 320x240 success,
  `cap=64` -> `-2`, caller buffer untouched, `grace_last_size()` stays
  320x240 (no longer reset to 0); `out=NULL` -> `-1`, `cap=0` -> `-2`, size
  still 320x240.
- XTest available (XTest 2.2 under Xvfb): move (123,45) verified with
  `XQueryPointer`; after a 320x240 capture, (160,120) lands at native
  (320,240); (100000,100000) clamps to (638,478); negative clamps to (0,0).
- Failed capture vs input mapping: after a 320x240 capture, a `cap=2` capture
  returns `-2`, `grace_last_size()` stays 320x240, and move(160,120) still
  lands at native (320,240) — previously the failure reset the logical space
  and the same move would have landed at (160,120).
- Left/middle/right down/up verified via `XQueryPointer` button masks;
  button events do not move the pointer.
- Wheel: `delta=+2` -> two ButtonPress(4) + two ButtonRelease(4);
  `delta=-1` -> one ButtonPress(5) + one ButtonRelease(5); `delta=0` -> none;
  `delta=INT_MIN` -> 100 button-5 press/release pairs; `delta=INT_MAX` -> 100
  button-4 press/release pairs (clamped in 64-bit arithmetic, no overflow).
- Keyboard: every printable ASCII code 32..126 (95 codes) and all 40
  `GRACE_KEY_*` codes (0x100..0x12d) pressed and released; each KeyPress is
  verified with `XLookupString` to deliver the exact expected keysym/character
  and each KeyRelease carries the right keycode. Uppercase/shifted ANSI
  characters (`A Z ! @ ~ ? _`) are checked to carry `ShiftMask`. Auto-repeat
  (`'B'` down, down, up) produces two shifted KeyPresses; overlapping `A`+`Z`
  keeps `Shift_L` held after the first release and releases it after the last;
  untracked key-up does not stick Shift; invalid codes/actions return negative.
- Non-fatal X errors: the test deliberately triggers a real BadWindow on its
  own Xlib connection (`XSelectInput` on a destroyed window, then `XSync`).
  Xlib's default handler would `exit(1)` there; with the shim's
  `XSetErrorHandler` the process survives, and capture, `grace_screen_size()`,
  mouse move and key press/release all still work afterwards.

### 3. X server kill/restart recovery (ad-hoc driver)

A throwaway driver (`/tmp/opencode/restart_test.c`, linked against `linux.c`)
runs under Xvfb on `:97` and checks:

1. initial `grace_screen_size()` = 640x480, `grace_capture_jpeg(max_width=320)`
   succeeds with `last=320x240`, mouse move and key press/release return 0;
2. kills the Xvfb process (`SIGTERM`), waits for it to exit;
3. calls the shim on the dead connection: capture -> `-1`, `grace_screen_size()`
   -> `0`, `grace_mouse` -> `-1`, `grace_key` -> `-1`; no crash/exit, and
   `grace_last_size()` stays 320x240;
4. starts a fresh Xvfb on `:97`; polling `grace_screen_size()` reopens the
   display and returns 640x480;
5. capture succeeds (5427 bytes, 640x480, valid SOI/EOI), mouse move to
   (111,222) is confirmed with a fresh `XQueryPointer`, key `'x'` press and
   release return 0.

```
SUMMARY: 14 passed, 0 failed     (exit 0, 3 consecutive runs)
```

This test caught a real defect in the first version of the reconnect code: the
`setjmp` lived in a helper function whose stack frame was already gone when the
I/O error handler `longjmp`ed (segfault). `x_begin()` is now a macro so
`setjmp` executes in the still-live caller frame; the driver then passed 3/3
runs. (The driver lives in `/tmp` and is not part of the repository.)

Sanitizer pass: both the smoke test and the restart driver were also built
with `clang -O1 -g -fsanitize=address,undefined` (`ASAN_OPTIONS=detect_leaks=0`,
since the intentionally abandoned dead `Display` is a deliberate leak) and
completed with the same results (496/0 and 14/0) and no sanitizer diagnostics.

### 4. macOS / Windows source checks (not real builds)

```sh
clang -std=c11 -O2 -Wall -Wextra -Werror -fsyntax-only -I/tmp/opencode/mac_stub macos.c
clang -std=c11 -O2 -Wall -Wextra -Werror -fsyntax-only -I/tmp/opencode/win_stub windows.c
```

Both passed against locally written stub headers modeling the SDK prototypes
used; this catches C syntax/type errors in the shims but is **not** a substitute
for compiling and running on macOS and Windows.
