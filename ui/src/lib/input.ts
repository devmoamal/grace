/**
 * Input helpers for the remote viewer:
 *  - pointer → remote pixel coordinate mapping (pure)
 *  - wheel delta accumulation + splitting into API-safe notches (pure)
 *  - InputBatcher: ordered, rate-limited, retrying delivery of mouse/key events
 */

export type MouseAction = 0 | 1 | 2 | 4;
export type MouseButton = 0 | 1 | 2;

/** Mouse event as defined by POST /api/devices/{id}/input. */
export interface MouseInputEvent {
  t: 0;
  a: MouseAction;
  x: number;
  y: number;
  b: MouseButton;
  d: number;
}

/** Key event as defined by POST /api/devices/{id}/input. */
export interface KeyInputEvent {
  t: 1;
  a: 0 | 1;
  c: number;
}

export type RemoteInputEvent = MouseInputEvent | KeyInputEvent;

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface RemotePoint {
  x: number;
  y: number;
}

/** Server limit for wheel delta per event (−100..100). */
export const MAX_WHEEL_STEP = 100;

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function isMouseMove(event: RemoteInputEvent): event is MouseInputEvent {
  return event.t === 0 && event.a === 0;
}

/**
 * Terminal events release held input: key-up (t:1, a:1) and mouse button-up
 * (t:0, a:2). They are never dropped on queue eviction or retry give-up.
 */
export function isTerminalInputEvent(event: RemoteInputEvent): boolean {
  return event.t === 1 ? event.a === 1 : event.a === 2;
}

/** Map DOM button numbers to Grace buttons: left 0, middle 1, right 2. */
export function mouseButtonIndex(button: number): MouseButton | null {
  if (button === 0) return 0;
  if (button === 1) return 1;
  if (button === 2) return 2;
  return null;
}

/**
 * Convert viewport coordinates to remote screen pixels, scaling from the
 * displayed frame rect and clamping to the remote bounds. Returns null when
 * the frame or remote dimensions are not known yet.
 */
export function mapClientToRemote(
  rect: RectLike,
  clientX: number,
  clientY: number,
  remoteWidth: number,
  remoteHeight: number,
): RemotePoint | null {
  if (!(rect.width > 0) || !(rect.height > 0) || !(remoteWidth > 0) || !(remoteHeight > 0)) {
    return null;
  }
  const maxX = Math.max(0, Math.ceil(remoteWidth) - 1);
  const maxY = Math.max(0, Math.ceil(remoteHeight) - 1);
  const rawX = ((clientX - rect.left) / rect.width) * remoteWidth;
  const rawY = ((clientY - rect.top) / rect.height) * remoteHeight;
  return {
    x: clamp(Math.round(rawX), 0, maxX),
    y: clamp(Math.round(rawY), 0, maxY),
  };
}

export function isPointInRect(rect: RectLike, clientX: number, clientY: number): boolean {
  return (
    clientX >= rect.left &&
    clientX <= rect.left + rect.width &&
    clientY >= rect.top &&
    clientY <= rect.top + rect.height
  );
}

/** Normalise wheel deltas to pixels. deltaMode: 0 pixels, 1 lines, 2 pages. */
export function wheelDeltaPixels(deltaY: number, deltaMode: number): number {
  if (deltaMode === 1) return deltaY * 40;
  if (deltaMode === 2) return deltaY * 800;
  return deltaY;
}

/**
 * Split a wheel delta (in notches) into chunks each within `maxStep` (±100 by
 * default). The server rejects the whole batch when any event exceeds ±100.
 */
export function splitWheelNotches(notches: number, maxStep = MAX_WHEEL_STEP): number[] {
  if (!Number.isFinite(notches)) return [];
  let remaining = Math.trunc(notches);
  if (remaining === 0) return [];
  const limit = clamp(Math.trunc(maxStep) || MAX_WHEEL_STEP, 1, MAX_WHEEL_STEP);
  const sign = remaining < 0 ? -1 : 1;
  remaining = Math.abs(remaining);
  const chunks: number[] = [];
  while (remaining > 0) {
    const chunk = Math.min(limit, remaining);
    chunks.push(sign * chunk);
    remaining -= chunk;
  }
  return chunks;
}

/**
 * Expand a wheel gesture into wire events: an optional leading mouse move when
 * the agent's last known pointer position differs from the scroll target (the
 * agent must be over the target before the wheel event arrives), followed by
 * one wheel event per ±100-notch chunk so no event exceeds the server limit.
 */
export function buildWheelEvents(
  point: RemotePoint,
  notches: number,
  knownPoint: RemotePoint | null,
): MouseInputEvent[] {
  const chunks = splitWheelNotches(notches);
  if (chunks.length === 0) return [];
  const events: MouseInputEvent[] = [];
  if (!knownPoint || knownPoint.x !== point.x || knownPoint.y !== point.y) {
    events.push({ t: 0, a: 0, x: point.x, y: point.y, b: 0, d: 0 });
  }
  for (const d of chunks) {
    events.push({ t: 0, a: 4, x: point.x, y: point.y, b: 0, d });
  }
  return events;
}

/**
 * Accumulates fine-grained wheel/trackpad deltas into whole notches.
 * Positive notches mean wheel-up, matching Grace's `d` convention, while
 * browser `deltaY` is positive when scrolling down. Callers must split large
 * results with `splitWheelNotches` before queueing them.
 */
export class WheelAccumulator {
  private remainder = 0;

  constructor(private readonly pixelsPerNotch = 100, private readonly flushThreshold = 25) {}

  /** Returns whole notches to send now (may be 0 while a gesture accumulates). */
  push(deltaY: number, deltaMode = 0): number {
    if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
    const pixels = -wheelDeltaPixels(deltaY, deltaMode);
    this.remainder += pixels;
    const notches = Math.trunc(this.remainder / this.pixelsPerNotch);
    if (notches === 0) return 0; // avoid returning -0
    this.remainder -= notches * this.pixelsPerNotch;
    return notches;
  }

  /** At the end of a gesture, turn a meaningful leftover into one notch. */
  flush(): number {
    const leftover = this.remainder;
    this.remainder = 0;
    if (Math.abs(leftover) < this.flushThreshold) return 0;
    return Math.sign(leftover);
  }

  reset(): void {
    this.remainder = 0;
  }
}

export type InputSendStatus = 'idle' | 'retrying' | 'error';

export interface InputBatcherOptions {
  /** Performs one POST of at most `maxBatch` events. Rejecting signals failure. */
  send: (events: RemoteInputEvent[]) => Promise<unknown>;
  /** Called whenever delivery health changes: idle → retrying → error → idle. */
  onStatus?: (status: InputSendStatus) => void;
  /** Flush cadence in milliseconds (default 35). */
  intervalMs?: number;
  /** Maximum queued events not yet in flight (default 200). */
  maxQueue?: number;
  /** API limit: maximum events per request (default 64). */
  maxBatch?: number;
  /** Attempts per batch before stale non-terminal events are dropped (default 3). */
  maxAttempts?: number;
  /** Base backoff between retries in milliseconds (default 300). */
  retryDelayMs?: number;
  /**
   * Slower cadence for sticky terminal releases (key-up/button-up) once fast
   * retries are exhausted (default retryDelayMs × maxAttempts).
   */
  releaseRetryMs?: number;
}

/** Eviction priority: lower numbers are dropped first when the queue is full. */
function dropPriority(event: RemoteInputEvent): number {
  if (event.t === 0) {
    if (event.a === 0) return 0; // mouse move — redundant, evict first
    if (event.a === 4) return 1; // wheel
    if (event.a === 1) return 2; // button down
    return 4; // button up (terminal)
  }
  return event.a === 0 ? 3 : 4; // key down, key up (terminal)
}

/**
 * Batches remote input into ~35ms POSTs.
 *
 * Ordering & delivery guarantees:
 *  - events are sent FIFO in chunks of at most 64
 *  - only one request is ever in flight; new events wait in the queue
 *  - a failed batch is retried on its own, ahead of anything that arrived
 *    while it was in flight, so order is preserved
 *  - when retries are exhausted, stale non-terminal events are dropped
 *  - terminal releases (key-up / button-up) are never silently dropped: they
 *    stay queued and are retried at a slower cadence (`error` status) until
 *    they succeed or the batcher is disposed
 *  - the queue cap evicts mouse moves first, then wheel/button-down/key-down
 *    events, and terminal releases last
 *  - when nothing remains after a give-up, the status returns to `idle`
 */
export class InputBatcher {
  readonly intervalMs: number;
  readonly maxQueue: number;
  readonly maxBatch: number;
  readonly maxAttempts: number;
  readonly retryDelayMs: number;
  readonly releaseRetryMs: number;

  private readonly send: (events: RemoteInputEvent[]) => Promise<unknown>;
  private readonly onStatus?: (status: InputSendStatus) => void;
  private readonly queue: RemoteInputEvent[] = [];
  private retryBatch: RemoteInputEvent[] | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private disposed = false;
  private attempts = 0;
  private status: InputSendStatus = 'idle';
  private idleWaiters: Array<() => void> = [];

  constructor(options: InputBatcherOptions) {
    this.send = options.send;
    this.onStatus = options.onStatus;
    this.intervalMs = Math.max(1, options.intervalMs ?? 35);
    this.maxQueue = Math.max(1, options.maxQueue ?? 200);
    this.maxBatch = Math.min(64, Math.max(1, options.maxBatch ?? 64));
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 300);
    this.releaseRetryMs = Math.max(
      this.retryDelayMs,
      options.releaseRetryMs ?? this.retryDelayMs * this.maxAttempts,
    );
  }

  /** Number of events waiting to be sent (includes sticky terminal releases). */
  get size(): number {
    return this.queue.length + (this.retryBatch?.length ?? 0);
  }

  getStatus(): InputSendStatus {
    return this.status;
  }

  enqueue(event: RemoteInputEvent): void {
    if (this.disposed) return;
    if (isMouseMove(event)) {
      // Coalesce consecutive moves: only the latest pointer position matters.
      const last = this.queue[this.queue.length - 1];
      if (last && isMouseMove(last)) {
        this.queue[this.queue.length - 1] = event;
      } else {
        this.pushWithCap(event);
      }
    } else {
      this.pushWithCap(event);
    }
    if (!this.inFlight && this.timer === null) {
      this.schedule(this.intervalMs);
    }
  }

  /**
   * Deliver everything pending right now (used before leaving the viewer so
   * key/button releases are not lost). Waits for an in-flight request first
   * and stops early if a request fails; normal retry handling then resumes.
   */
  async flushNow(): Promise<void> {
    if (this.disposed) return;
    // Bounded loop: each round sends at least one batch (≤64 events).
    for (let round = 0; round < 512; round += 1) {
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      if (this.disposed) return;
      if (this.inFlight) {
        await this.waitUntilIdle();
        continue;
      }
      if (this.retryBatch === null && this.queue.length === 0) return;
      const ok = await this.flushOnce();
      if (this.disposed || !ok) return;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queue.length = 0;
    this.retryBatch = null;
    this.releaseIdleWaiters();
  }

  private pushWithCap(event: RemoteInputEvent): void {
    if (this.queue.length >= this.maxQueue) this.dropOneForSpace();
    this.queue.push(event);
  }

  /** Evict the oldest event of the lowest priority (mouse moves first, releases last). */
  private dropOneForSpace(): void {
    let index = -1;
    let lowestPriority = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.queue.length; i += 1) {
      const event = this.queue[i];
      if (!event) continue;
      const priority = dropPriority(event);
      if (priority < lowestPriority) {
        lowestPriority = priority;
        index = i;
        if (priority === 0) break; // nothing is evicted before a mouse move
      }
    }
    if (index >= 0) this.queue.splice(index, 1);
  }

  private schedule(delay: number): void {
    if (this.disposed) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  private setStatus(status: InputSendStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status);
  }

  private waitUntilIdle(): Promise<void> {
    if (!this.inFlight) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private releaseIdleWaiters(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private takeNextBatch(): RemoteInputEvent[] | null {
    if (this.retryBatch !== null) {
      const batch = this.retryBatch;
      this.retryBatch = null;
      return batch;
    }
    if (this.queue.length > 0) return this.queue.splice(0, this.maxBatch);
    return null;
  }

  /** Timer-driven flush: send one batch and schedule the next one. */
  private async flush(): Promise<void> {
    if (this.disposed || this.inFlight) return;
    const ok = await this.flushOnce();
    if (this.disposed) return;
    if (ok && this.queue.length > 0 && !this.inFlight && this.timer === null) {
      this.schedule(this.intervalMs);
    }
  }

  /** Send one batch (if any). Returns true when it was delivered. */
  private async flushOnce(): Promise<boolean> {
    const batch = this.takeNextBatch();
    if (!batch) return false;
    this.inFlight = true;
    let ok = false;
    try {
      await this.send(batch);
      ok = true;
    } catch {
      ok = false;
    }
    this.inFlight = false;
    this.releaseIdleWaiters();
    if (this.disposed) return false;

    if (ok) {
      this.attempts = 0;
      this.setStatus('idle');
      return true;
    }
    this.handleFailure(batch);
    return false;
  }

  private handleFailure(batch: RemoteInputEvent[]): void {
    this.attempts += 1;
    const allTerminal = batch.every(isTerminalInputEvent);

    if (this.attempts < this.maxAttempts) {
      this.retryBatch = batch;
      if (allTerminal && this.status === 'error') {
        // Sticky releases already exhausted their fast retries: keep a steady slow cadence.
        this.schedule(this.releaseRetryMs);
      } else {
        this.setStatus('retrying');
        this.schedule(this.retryDelayMs * this.attempts);
      }
      return;
    }

    // Retries exhausted: drop stale non-terminal events, but keep every release.
    const terminals = batch.filter(isTerminalInputEvent);
    this.attempts = 0;
    if (terminals.length > 0) {
      this.retryBatch = terminals;
      this.setStatus('error');
      this.schedule(this.releaseRetryMs);
      return;
    }

    this.retryBatch = null;
    if (this.queue.length > 0) {
      // Newer events are still waiting; give them a fresh set of attempts.
      this.setStatus('retrying');
      this.schedule(this.retryDelayMs);
    } else {
      // Nothing left to deliver: leave the error/retry state instead of showing it forever.
      this.setStatus('idle');
    }
  }
}
