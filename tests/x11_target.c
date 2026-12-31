/*
 * Tiny X11 target used by the Grace end-to-end tests under Xvfb.
 * Draws four colored quadrants filling a 640x480 override-redirect window
 * and appends keyboard/button events to a log file.
 *
 *   clang -O2 -o x11_target x11_target.c -lX11
 *   ./x11_target /tmp/grace-input.log
 */
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/keysym.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static void fill(Display *dpy, Window win, GC gc, unsigned long color,
                 int x, int y, int w, int h) {
    XSetForeground(dpy, gc, color);
    XFillRectangle(dpy, win, gc, x, y, (unsigned)w, (unsigned)h);
}

int main(int argc, char **argv) {
    const char *log_path = argc > 1 ? argv[1] : "/tmp/grace-input.log";
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) { fprintf(stderr, "x11_target: no display\n"); return 1; }
    int screen = DefaultScreen(dpy);
    Window root = RootWindow(dpy, screen);
    int w = 640, h = 480;
    Window win = XCreateSimpleWindow(dpy, root, 0, 0, (unsigned)w, (unsigned)h, 0,
                                     BlackPixel(dpy, screen), BlackPixel(dpy, screen));
    XSetWindowAttributes attrs;
    attrs.override_redirect = True;
    XChangeWindowAttributes(dpy, win, CWOverrideRedirect, &attrs);
    XSelectInput(dpy, win, ExposureMask | KeyPressMask | ButtonPressMask | PointerMotionMask | StructureNotifyMask);
    XMapWindow(dpy, win);
    XMoveWindow(dpy, win, 0, 0);
    XSetInputFocus(dpy, win, RevertToParent, CurrentTime);
    XRaiseWindow(dpy, win);
    GC gc = XCreateGC(dpy, win, 0, NULL);
    unsigned long red = 0xff0000, green = 0x00ff00, blue = 0x0000ff, white = 0xffffff;
    FILE *log = fopen(log_path, "a");
    if (log) { fprintf(log, "READY\n"); fflush(log); }
    fprintf(stderr, "x11_target: window %dx%d on display %s\n", w, h, DisplayString(dpy));
    int running = 1;
    while (running) {
        XEvent ev;
        XNextEvent(dpy, &ev);
        if (ev.type == Expose) {
            fill(dpy, win, gc, red, 0, 0, w / 2, h / 2);
            fill(dpy, win, gc, green, w / 2, 0, w / 2, h / 2);
            fill(dpy, win, gc, blue, 0, h / 2, w / 2, h / 2);
            fill(dpy, win, gc, white, w / 2, h / 2, w / 2, h / 2);
            XFlush(dpy);
        } else if (ev.type == KeyPress) {
            char buf[16];
            KeySym ks;
            memset(buf, 0, sizeof(buf));
            int n = XLookupString(&ev.xkey, buf, (int)sizeof(buf) - 1, &ks, NULL);
            if (log) {
                fprintf(log, "KEY %d", n);
                for (int i = 0; i < n; i++) fprintf(log, " %d", (unsigned char)buf[i]);
                fprintf(log, "\n");
                fflush(log);
            }
        } else if (ev.type == ButtonPress) {
            if (log) { fprintf(log, "BUTTON %u %d %d\n", ev.xbutton.button, ev.xbutton.x, ev.xbutton.y); fflush(log); }
        } else if (ev.type == MotionNotify) {
            /* no-op: avoid heavy logging */
        } else if (ev.type == DestroyNotify) {
            running = 0;
        }
    }
    if (log) fclose(log);
    XCloseDisplay(dpy);
    return 0;
}
