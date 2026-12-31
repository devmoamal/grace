import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api, type Device } from '../lib/api';
import { estimateFps, formatDimensions } from '../lib/format';
import {
  InputBatcher,
  WheelAccumulator,
  buildWheelEvents,
  isPointInRect,
  mapClientToRemote,
  mouseButtonIndex,
  type InputSendStatus,
  type MouseButton,
  type MouseInputEvent,
  type RemoteInputEvent,
  type RemotePoint,
} from '../lib/input';
import { isModifierCode, keyToCode } from '../lib/keys';
import {
  IconAlertCircle,
  IconArrowLeft,
  IconMaximize,
  IconMinimize,
  IconMouse,
  IconWifiOff,
} from './Icons';
import { useToast } from './Toast';

interface ViewerProps {
  device: Device;
  /** Called when the session ends. An optional message is shown as a toast on the dashboard. */
  onExit: (errorMessage?: string) => void;
}

interface FrameState {
  url: string;
  seq: number;
  width: number;
  height: number;
}

type ConnectionTone = 'live' | 'warn' | 'offline';

/** Target start-to-start cadence for frame polling (~10 fps). */
const FRAME_INTERVAL_MS = 100;
const FRAME_RETRY_BASE_MS = 500;
const DEVICE_POLL_MS = 2000;
/** A frame this recent outranks a device-list snapshot that says "offline". */
const FRESH_FRAME_MS = 2500;
/** No new frame for this long while online → flag the stream as stalled. */
const FRAME_STALL_MS = 4000;
/** Upper bound on waiting for pending input/releases to flush when leaving. */
const LEAVE_FLUSH_TIMEOUT_MS = 600;

export function Viewer({ device, onExit }: ViewerProps) {
  const { notify } = useToast();

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);

  const [frame, setFrame] = useState<FrameState | null>(null);
  const [dims, setDims] = useState<{ width: number; height: number }>(() => ({
    width: device.width > 0 ? device.width : 0,
    height: device.height > 0 ? device.height : 0,
  }));
  const [fit, setFit] = useState<{ width: number; height: number } | null>(null);
  const [online, setOnline] = useState(device.online);
  const [streamIssue, setStreamIssue] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [inputStatus, setInputStatus] = useState<InputSendStatus>('idle');
  const [inputActive, setInputActive] = useState(false);
  const [fps, setFps] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Mutable mirrors used by loops and native listeners.
  const onlineRef = useRef(device.online);
  const dimsRef = useRef(dims);
  const seqRef = useRef(0);
  const frameTimesRef = useRef<number[]>([]);
  const lastFrameAtRef = useRef(0);
  const startedAtRef = useRef(performance.now());
  const onlineSinceRef = useRef(performance.now());
  const leavingRef = useRef(false);
  const mountedRef = useRef(true);
  const onExitRef = useRef(onExit);

  // Input state.
  const batcherRef = useRef<InputBatcher | null>(null);
  const pressedKeysRef = useRef<Set<number>>(new Set());
  const pressedButtonsRef = useRef<Set<MouseButton>>(new Set());
  const lastPointRef = useRef<RemotePoint | null>(null);
  /** Last pointer position the agent knows about, in queue order. */
  const agentPointRef = useRef<RemotePoint | null>(null);
  const wheelAccRef = useRef<WheelAccumulator | null>(null);
  const wheelAcc = (wheelAccRef.current ??= new WheelAccumulator());
  const wheelTimerRef = useRef<number | null>(null);
  const releaseAllRef = useRef<() => void>(() => {});

  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyOnline = useCallback((next: boolean) => {
    if (next !== onlineRef.current && next) onlineSinceRef.current = performance.now();
    onlineRef.current = next;
    setOnline(next);
    if (!next) setStalled(false);
  }, []);

  /**
   * Leave the viewer cleanly: release every held key/button (even if the device
   * just went offline) and flush the input queue before unmounting, so releases
   * are never dropped by teardown.
   */
  const leave = useCallback(async (errorMessage?: string) => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    releaseAllRef.current();
    const batcher = batcherRef.current;
    if (batcher) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(finish, LEAVE_FLUSH_TIMEOUT_MS);
        batcher
          .flushNow()
          .catch(() => undefined)
          .finally(finish);
      });
    }
    if (!mountedRef.current) return;
    onExitRef.current(errorMessage);
  }, []);

  // Revoke the previous frame's object URL once a new frame has been committed.
  useEffect(() => {
    if (!frame) return;
    const { url } = frame;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [frame]);

  // Fit the remote frame inside the stage while preserving aspect ratio.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const compute = () => {
      const stageWidth = stage.clientWidth;
      const stageHeight = stage.clientHeight;
      const remoteWidth = dimsRef.current.width;
      const remoteHeight = dimsRef.current.height;
      if (stageWidth <= 0 || stageHeight <= 0 || remoteWidth <= 0 || remoteHeight <= 0) {
        setFit((previous) => (previous === null ? previous : null));
        return;
      }
      const scale = Math.min(stageWidth / remoteWidth, stageHeight / remoteHeight);
      const width = Math.max(1, Math.floor(remoteWidth * scale));
      const height = Math.max(1, Math.floor(remoteHeight * scale));
      setFit((previous) =>
        previous && previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    compute();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(compute);
      observer.observe(stage);
    }
    window.addEventListener('resize', compute);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', compute);
    };
  }, [dims.width, dims.height]);

  // When the device drops offline, release anything still held (releases are
  // queued even though the device is offline) and reset local input state.
  useEffect(() => {
    if (online) return;
    releaseAllRef.current();
    lastPointRef.current = null;
    agentPointRef.current = null;
    wheelAcc.reset();
    if (wheelTimerRef.current !== null) {
      window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = null;
    }
    setStalled(false);
  }, [online, wheelAcc]);

  // Frame polling loop: GET /frame?after=<seq> every ~100ms, never overlapping.
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    let wake = false;
    let failures = 0;
    const controller = new AbortController();

    const schedule = (delay: number) => {
      if (cancelled) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void run();
      }, delay);
    };

    const run = async (): Promise<void> => {
      if (cancelled || inFlight) return;
      if (document.hidden) return; // polling resumes on visibilitychange

      inFlight = true;
      const startedAt = performance.now();
      let failed = false;

      try {
        const result = await api.fetchFrame(device.id, seqRef.current, controller.signal);
        if (cancelled) return;
        failures = 0;
        if (result.kind === 'frame') {
          seqRef.current = Math.max(seqRef.current, result.seq);
          const receivedAt = performance.now();
          lastFrameAtRef.current = receivedAt;
          const nextWidth = result.width > 0 ? result.width : dimsRef.current.width;
          const nextHeight = result.height > 0 ? result.height : dimsRef.current.height;
          if (nextWidth !== dimsRef.current.width || nextHeight !== dimsRef.current.height) {
            const nextDims = { width: nextWidth, height: nextHeight };
            dimsRef.current = nextDims;
            setDims(nextDims);
          }
          setFrame({
            url: URL.createObjectURL(result.blob),
            seq: result.seq,
            width: nextWidth,
            height: nextHeight,
          });
          const times = frameTimesRef.current;
          times.push(receivedAt);
          const cutoff = receivedAt - 4000;
          while (times.length > 0 && times[0]! < cutoff) times.shift();
          setStalled((previous) => (previous ? false : previous));
          if (!onlineRef.current) applyOnline(true);
        }
        setStreamIssue((previous) => (previous ? false : previous));
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof ApiError) {
          if (err.status === 401) {
            cancelled = true; // global handler logs out
            return;
          }
          if (err.status === 404) {
            cancelled = true;
            void leave('This device is no longer available. It may have been removed.');
            return;
          }
        }
        failed = true;
        failures += 1;
        setStreamIssue(true);
      } finally {
        inFlight = false;
      }

      if (cancelled || document.hidden) return;

      let targetDelay: number;
      if (failed) {
        targetDelay = Math.min(2000, FRAME_RETRY_BASE_MS * 2 ** Math.min(failures - 1, 2));
      } else if (!onlineRef.current) {
        targetDelay = 450;
      } else {
        targetDelay = FRAME_INTERVAL_MS;
      }
      const elapsed = performance.now() - startedAt;
      let wait = Math.max(12, targetDelay - elapsed);
      if (wake) {
        wake = false;
        if (!failed) wait = 0;
      }
      schedule(wait);
    };

    const onVisibility = () => {
      if (cancelled) return;
      if (document.hidden) {
        // Stop polling while the tab is hidden; wake() will restart the loop.
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
      } else if (inFlight) {
        wake = true;
      } else {
        schedule(0);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    void run();

    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [applyOnline, device.id, leave]);

  // Twice a second: recompute FPS (decays when frames stop) and detect a
  // stalled stream (device online but no new frame for several seconds).
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      const times = frameTimesRef.current;
      const cutoff = now - 4000;
      while (times.length > 0 && times[0]! < cutoff) times.shift();
      setFps(estimateFps(times, now));

      const reference = Math.max(
        lastFrameAtRef.current,
        onlineSinceRef.current,
        startedAtRef.current,
      );
      const isStalled = onlineRef.current && now - reference >= FRAME_STALL_MS;
      setStalled((previous) => (previous === isStalled ? previous : isStalled));
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // Poll the device list for online/offline status and removal while viewing.
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      let nextDelay = DEVICE_POLL_MS;
      try {
        const { devices } = await api.listDevices();
        if (cancelled) return;
        const found = devices.find((item) => item.id === device.id);
        if (!found) {
          cancelled = true;
          void leave('This device is no longer available. It may have been removed.');
          return;
        }
        const framesAreFresh = performance.now() - lastFrameAtRef.current < FRESH_FRAME_MS;
        const nextOnline = found.online || framesAreFresh;
        if (nextOnline !== onlineRef.current) applyOnline(nextOnline);
        // The server's frame counter went backwards (server restart / reset):
        // start again from after=0 so the latest frame is fetched.
        if (found.seq < seqRef.current) seqRef.current = 0;
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          cancelled = true; // global logout
          return;
        }
        nextDelay = 4000;
      } finally {
        inFlight = false;
        if (!cancelled) timer = window.setTimeout(() => void poll(), nextDelay);
      }
    };

    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [applyOnline, device.id, leave]);

  // Input batching: POST queued mouse/key events every ~35ms with CSRF.
  useEffect(() => {
    const batcher = new InputBatcher({
      send: (events) => api.sendInput(device.id, events),
      onStatus: (status) => setInputStatus(status),
    });
    batcherRef.current = batcher;
    return () => {
      batcherRef.current = null;
      batcher.dispose();
    };
  }, [device.id]);

  // Native mouse, wheel and keyboard handlers for the focused stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const enqueue = (event: RemoteInputEvent) => {
      batcherRef.current?.enqueue(event);
    };

    /** Queue a mouse event and remember the agent's latest known pointer position. */
    const enqueueMouse = (event: MouseInputEvent) => {
      agentPointRef.current = { x: event.x, y: event.y };
      enqueue(event);
    };

    const localPoint = (clientX: number, clientY: number, clampToFrame: boolean): RemotePoint | null => {
      const element = frameRef.current;
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      if (!clampToFrame && !isPointInRect(rect, clientX, clientY)) return null;
      return mapClientToRemote(rect, clientX, clientY, dimsRef.current.width, dimsRef.current.height);
    };

    /**
     * Release every held button and key. Terminal releases are queued even if
     * the device just went offline so the remote never keeps stuck modifiers.
     */
    const releaseAll = () => {
      const point = lastPointRef.current;
      if (pressedButtonsRef.current.size > 0) {
        const releasePoint = point ?? { x: 0, y: 0 };
        for (const btn of pressedButtonsRef.current) {
          enqueueMouse({ t: 0, a: 2, x: releasePoint.x, y: releasePoint.y, b: btn, d: 0 });
        }
      }
      pressedButtonsRef.current.clear();
      const heldKeys = Array.from(pressedKeysRef.current);
      pressedKeysRef.current.clear();
      for (const code of heldKeys) {
        enqueue({ t: 1, a: 1, c: code });
      }
    };
    releaseAllRef.current = releaseAll;

    /**
     * Wheel events need the agent's pointer at the scroll position and each
     * event's delta must stay within ±100 or the server rejects the whole batch.
     */
    const enqueueWheel = (point: RemotePoint, notches: number) => {
      for (const event of buildWheelEvents(point, notches, agentPointRef.current)) {
        enqueueMouse(event);
      }
    };

    const onMouseDown = (event: MouseEvent) => {
      if (leavingRef.current) return;
      // Clicking the stage captures keyboard focus for the session.
      stage.focus({ preventScroll: true });
      if (!onlineRef.current) return;
      const buttonIndex = mouseButtonIndex(event.button);
      if (buttonIndex === null) return;
      const point = localPoint(event.clientX, event.clientY, false);
      if (!point) return;
      event.preventDefault();
      lastPointRef.current = point;
      pressedButtonsRef.current.add(buttonIndex);
      enqueueMouse({ t: 0, a: 0, x: point.x, y: point.y, b: 0, d: 0 });
      enqueueMouse({ t: 0, a: 1, x: point.x, y: point.y, b: buttonIndex, d: 0 });
    };

    const onMouseMove = (event: MouseEvent) => {
      if (leavingRef.current || !onlineRef.current) return;
      const dragging = pressedButtonsRef.current.size > 0;
      const point = localPoint(event.clientX, event.clientY, dragging);
      if (!point) return;
      lastPointRef.current = point;
      enqueueMouse({ t: 0, a: 0, x: point.x, y: point.y, b: 0, d: 0 });
    };

    const onMouseUp = (event: MouseEvent) => {
      const buttonIndex = mouseButtonIndex(event.button);
      if (buttonIndex === null) return;
      // Only release buttons we saw pressed; this also sends the release when
      // the device went offline between press and release.
      if (!pressedButtonsRef.current.delete(buttonIndex)) return;
      const point = localPoint(event.clientX, event.clientY, true) ?? lastPointRef.current;
      if (!point) return;
      lastPointRef.current = point;
      enqueueMouse({ t: 0, a: 2, x: point.x, y: point.y, b: buttonIndex, d: 0 });
    };

    const onWheel = (event: WheelEvent) => {
      if (leavingRef.current) return;
      const element = frameRef.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      if (!isPointInRect(rect, event.clientX, event.clientY)) return;
      if (!onlineRef.current) return;
      event.preventDefault();
      const point = mapClientToRemote(
        rect,
        event.clientX,
        event.clientY,
        dimsRef.current.width,
        dimsRef.current.height,
      );
      if (!point) return;
      lastPointRef.current = point;
      const notches = wheelAcc.push(event.deltaY, event.deltaMode);
      if (notches !== 0) enqueueWheel(point, notches);
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => {
        wheelTimerRef.current = null;
        const leftover = wheelAcc.flush();
        const last = lastPointRef.current;
        if (leftover !== 0 && onlineRef.current && !leavingRef.current && last) {
          enqueueWheel(last, leftover);
        }
      }, 140);
    };

    const onContextMenu = (event: Event) => {
      event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;

      // Local escape hatch, handled before forwarding: release held input,
      // give up keyboard capture and return focus to the toolbar/page.
      const isReleaseChord =
        event.ctrlKey &&
        event.shiftKey &&
        (event.key === 'Escape' || event.key === 'Esc' || event.code === 'Escape');
      if (isReleaseChord) {
        event.preventDefault();
        event.stopPropagation();
        releaseAll();
        void batcherRef.current?.flushNow();
        stage.blur();
        setInputActive(false);
        // Move focus straight to the toolbar so keyboard users can Tab to
        // Fullscreen/Disconnect (or press Enter on Back) without getting stuck.
        backButtonRef.current?.focus({ preventScroll: true });
        return;
      }

      const code = keyToCode(event.key, event.code, event.location);
      if (code === null) return;
      event.preventDefault();
      if (leavingRef.current || !onlineRef.current) return;
      // OS modifier auto-repeat is noise; regular key auto-repeat is forwarded.
      if (event.repeat && isModifierCode(code)) return;
      pressedKeysRef.current.add(code);
      enqueue({ t: 1, a: 0, c: code });
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const code = keyToCode(event.key, event.code, event.location);
      if (code === null) return;
      event.preventDefault();
      // Only send releases for keys we captured as pressed; they are queued
      // even if the device just went offline so nothing stays stuck remotely.
      if (!pressedKeysRef.current.delete(code)) return;
      enqueue({ t: 1, a: 1, c: code });
    };

    const onWindowBlur = () => {
      releaseAll();
    };

    stage.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('contextmenu', onContextMenu);
    stage.addEventListener('dragstart', onContextMenu);
    stage.addEventListener('keydown', onKeyDown);
    stage.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      stage.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('contextmenu', onContextMenu);
      stage.removeEventListener('dragstart', onContextMenu);
      stage.removeEventListener('keydown', onKeyDown);
      stage.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      releaseAllRef.current = () => {};
      if (wheelTimerRef.current !== null) {
        window.clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
      }
      wheelAcc.reset();
    };
  }, [wheelAcc]);

  // Fullscreen handling.
  useEffect(() => {
    const onChange = () => {
      const active = document.fullscreenElement === rootRef.current;
      setIsFullscreen(active);
      // Keep keyboard capture on the stage after entering or leaving fullscreen.
      stageRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const root = rootRef.current;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (root?.requestFullscreen) {
        await root.requestFullscreen();
      } else {
        notify('Fullscreen is not supported in this browser.', 'error');
      }
    } catch {
      notify('Fullscreen is not available right now.', 'error');
    }
  }, [notify]);

  const inputBusy = inputStatus !== 'idle';
  const statusTone: ConnectionTone = !online
    ? 'offline'
    : streamIssue || stalled || inputBusy
      ? 'warn'
      : 'live';
  const statusLabel = !online
    ? 'Offline'
    : streamIssue
      ? 'Reconnecting'
      : stalled
        ? 'Stalled'
        : inputBusy
          ? 'Input interrupted'
          : 'Live';
  const hasDims = dims.width > 0 && dims.height > 0;
  const showFrame = frame !== null && fit !== null;

  return (
    <div ref={rootRef} className="viewer">
      <header className="viewer-topbar">
        <div className="viewer-left">
          <button
            ref={backButtonRef}
            type="button"
            className="viewer-back"
            onClick={() => void leave()}
            aria-label="Back to devices"
            title="Back to devices"
          >
            <IconArrowLeft size={19} />
          </button>
          <div className="viewer-device">
            <span className="viewer-name" title={device.name}>
              {device.name}
            </span>
            <span className={`viewer-status is-${statusTone}`} role="status" aria-live="polite">
              <span className="viewer-status-dot" aria-hidden="true" />
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="viewer-right">
          <span
            className="viewer-metrics"
            aria-label={`${fps} frames per second, remote resolution ${
              hasDims ? `${dims.width} by ${dims.height}` : 'unknown'
            }`}
          >
            <span>
              <strong>{fps}</strong> fps
            </span>
            <span className="viewer-metrics-sep" aria-hidden="true">
              ·
            </span>
            <span>{formatDimensions(dims.width, dims.height)}</span>
          </span>
          <button
            type="button"
            className="viewer-btn viewer-btn-fullscreen"
            onClick={() => void toggleFullscreen()}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? <IconMinimize size={16} /> : <IconMaximize size={16} />}
            <span className="viewer-btn-label">
              {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            </span>
          </button>
          <button type="button" className="viewer-btn viewer-btn-disconnect" onClick={() => void leave()}>
            Disconnect
          </button>
        </div>
      </header>

      <main className="viewer-main">
        <div
          ref={stageRef}
          className="viewer-stage"
          tabIndex={0}
          role="region"
          aria-label={`Remote screen for ${device.name}. Click the screen to enable keyboard and mouse control. Press Control plus Shift plus Escape to release the keyboard and return to the toolbar.`}
          onFocus={() => setInputActive(true)}
          onBlur={() => {
            setInputActive(false);
            releaseAllRef.current();
          }}
        >
          {showFrame && frame && fit ? (
            <div ref={frameRef} className="screen-frame" style={{ width: fit.width, height: fit.height }}>
              <img
                className={`screen-img ${online ? '' : 'is-dimmed'}`}
                src={frame.url}
                alt={`Live screen of ${device.name}`}
                draggable={false}
              />
              {online ? (
                <>
                  {streamIssue ? (
                    <div className="stage-chip" role="status">
                      <span className="spinner" aria-hidden="true" />
                      Connection interrupted — retrying…
                    </div>
                  ) : stalled ? (
                    <div className="stage-chip stage-chip-static" role="status">
                      <IconAlertCircle size={15} />
                      No new frames — device may be stalled
                    </div>
                  ) : inputStatus === 'retrying' ? (
                    <div className="stage-chip" role="status">
                      <span className="spinner" aria-hidden="true" />
                      Input interrupted — retrying…
                    </div>
                  ) : inputStatus === 'error' ? (
                    <div className="stage-chip stage-chip-static" role="status">
                      <IconAlertCircle size={15} />
                      Input interrupted — releases pending
                    </div>
                  ) : null}
                  {!inputActive ? (
                    <div className="stage-hint">
                      <IconMouse size={15} />
                      <span>Click the screen to enable keyboard &amp; mouse</span>
                      <span className="stage-hint-chord">
                        <span aria-hidden="true">·</span> Ctrl+Shift+Esc to release
                      </span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="stage-overlay stage-offline" role="status">
                  <span className="stage-overlay-icon">
                    <IconWifiOff size={22} />
                  </span>
                  <span className="stage-overlay-title">Device offline — waiting to reconnect</span>
                  <span className="stage-overlay-text">
                    The last frame stays here and the live view resumes automatically.
                  </span>
                </div>
              )}
            </div>
          ) : !online ? (
            <div className="stage-waiting stage-waiting-offline" role="status">
              <span className="stage-overlay-icon">
                <IconWifiOff size={22} />
              </span>
              <span className="stage-overlay-title">Device offline — waiting to reconnect</span>
              <span className="stage-overlay-text">
                Live view will start automatically when the device comes back.
              </span>
            </div>
          ) : stalled ? (
            <div className="stage-waiting" role="status">
              <IconAlertCircle size={22} />
              <span>No new frames — device may be stalled</span>
            </div>
          ) : (
            <div className="stage-waiting" role="status">
              <span className="spinner spinner-lg" aria-hidden="true" />
              <span>
                {streamIssue
                  ? 'Connection interrupted — retrying…'
                  : `Waiting for the first frame from ${device.name}…`}
              </span>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
