import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InputBatcher,
  MAX_WHEEL_STEP,
  WheelAccumulator,
  buildWheelEvents,
  clamp,
  isPointInRect,
  isTerminalInputEvent,
  mapClientToRemote,
  mouseButtonIndex,
  splitWheelNotches,
  type InputSendStatus,
  type KeyInputEvent,
  type MouseInputEvent,
  type RemoteInputEvent,
} from './input';

const keyDown = (c: number): KeyInputEvent => ({ t: 1, a: 0, c });
const keyUp = (c: number): KeyInputEvent => ({ t: 1, a: 1, c });
const move = (x: number, y = 0): MouseInputEvent => ({ t: 0, a: 0, x, y, b: 0, d: 0 });
const button = (a: 1 | 2, x: number, y: number, b: 0 | 1 | 2 = 0): MouseInputEvent => ({ t: 0, a, x, y, b, d: 0 });
const wheel = (x: number, y: number, d: number): MouseInputEvent => ({ t: 0, a: 4, x, y, b: 0, d });

describe('event classification', () => {
  it('recognises terminal releases (key-up and mouse button-up)', () => {
    expect(isTerminalInputEvent(keyUp(65))).toBe(true);
    expect(isTerminalInputEvent(button(2, 1, 2, 0))).toBe(true);
    expect(isTerminalInputEvent(button(2, 1, 2, 2))).toBe(true);
    expect(isTerminalInputEvent(keyDown(65))).toBe(false);
    expect(isTerminalInputEvent(button(1, 1, 2))).toBe(false);
    expect(isTerminalInputEvent(move(1, 2))).toBe(false);
    expect(isTerminalInputEvent(wheel(1, 2, 1))).toBe(false);
  });
});

describe('clamp', () => {
  it('clamps values into a range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
    expect(clamp(Number.NaN, 2, 10)).toBe(2);
  });
});

describe('mouseButtonIndex', () => {
  it('maps left, middle and right buttons and ignores others', () => {
    expect(mouseButtonIndex(0)).toBe(0);
    expect(mouseButtonIndex(1)).toBe(1);
    expect(mouseButtonIndex(2)).toBe(2);
    expect(mouseButtonIndex(3)).toBeNull();
    expect(mouseButtonIndex(4)).toBeNull();
    expect(mouseButtonIndex(-1)).toBeNull();
  });
});

describe('mapClientToRemote', () => {
  const rect = { left: 100, top: 50, width: 960, height: 540 };

  it('scales a displayed frame rect to remote pixels', () => {
    expect(mapClientToRemote(rect, 580, 320, 1920, 1080)).toEqual({ x: 960, y: 540 });
    expect(mapClientToRemote(rect, 100, 50, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(mapClientToRemote(rect, 580, 50, 1920, 1080)).toEqual({ x: 960, y: 0 });
  });

  it('clamps points outside the frame to the remote bounds', () => {
    expect(mapClientToRemote(rect, 0, 0, 1920, 1080)).toEqual({ x: 0, y: 0 });
    expect(mapClientToRemote(rect, 5000, 5000, 1920, 1080)).toEqual({ x: 1919, y: 1079 });
    expect(mapClientToRemote(rect, 1060, 590, 1920, 1080)).toEqual({ x: 1919, y: 1079 });
    expect(mapClientToRemote(rect, 99, 49, 1920, 1080)).toEqual({ x: 0, y: 0 });
  });

  it('rounds to integer pixels', () => {
    // 1/960 of 1920 = 2px per css px; half-pixel offsets round up.
    expect(mapClientToRemote(rect, 100.25, 50.25, 1920, 1080)).toEqual({ x: 1, y: 1 });
  });

  it('returns null when the frame or remote size is unknown', () => {
    expect(mapClientToRemote({ left: 0, top: 0, width: 0, height: 100 }, 10, 10, 1920, 1080)).toBeNull();
    expect(mapClientToRemote(rect, 100, 100, 0, 1080)).toBeNull();
    expect(mapClientToRemote(rect, 100, 100, 1920, 0)).toBeNull();
  });

  it('handles a 1x1 remote without going negative', () => {
    expect(mapClientToRemote(rect, 580, 320, 1, 1)).toEqual({ x: 0, y: 0 });
  });
});

describe('isPointInRect', () => {
  const rect = { left: 10, top: 10, width: 100, height: 50 };
  it('checks inclusive bounds', () => {
    expect(isPointInRect(rect, 10, 10)).toBe(true);
    expect(isPointInRect(rect, 110, 60)).toBe(true);
    expect(isPointInRect(rect, 9.9, 20)).toBe(false);
    expect(isPointInRect(rect, 50, 60.1)).toBe(false);
  });
});

describe('WheelAccumulator', () => {
  it('turns one mouse-wheel notch into ±1 (positive = up)', () => {
    const acc = new WheelAccumulator();
    expect(acc.push(100)).toBe(-1); // scroll down
    expect(acc.push(-100)).toBe(1); // scroll up
    expect(acc.push(0)).toBe(0);
  });

  it('accumulates fine trackpad deltas', () => {
    const acc = new WheelAccumulator();
    expect(acc.push(30)).toBe(0);
    expect(acc.push(30)).toBe(0);
    expect(acc.push(30)).toBe(0);
    expect(acc.push(30)).toBe(-1);
    expect(acc.flush()).toBe(0);
  });

  it('flushes a meaningful leftover as one notch', () => {
    const acc = new WheelAccumulator();
    expect(acc.push(40)).toBe(0);
    expect(acc.flush()).toBe(-1);
    expect(acc.flush()).toBe(0); // reset after flush
    expect(acc.push(-40)).toBe(0);
    expect(acc.flush()).toBe(1);
  });

  it('drops tiny leftovers and handles line/page delta modes', () => {
    const acc = new WheelAccumulator();
    expect(acc.push(3, 1)).toBe(-1); // 3 lines = 120px → one notch, 20px remainder
    expect(acc.flush()).toBe(0); // remainder below threshold
    expect(acc.push(1, 2)).toBe(-8); // one page = 800px = 8 notches
    expect(acc.push(120)).toBe(-1);
    expect(acc.push(-140)).toBe(1);
    expect(acc.flush()).toBe(0);
  });

  it('resets', () => {
    const acc = new WheelAccumulator();
    acc.push(40);
    acc.reset();
    expect(acc.flush()).toBe(0);
  });
});

describe('splitWheelNotches', () => {
  it('keeps small deltas as a single event', () => {
    expect(splitWheelNotches(0)).toEqual([]);
    expect(splitWheelNotches(1)).toEqual([1]);
    expect(splitWheelNotches(-1)).toEqual([-1]);
    expect(splitWheelNotches(100)).toEqual([100]);
    expect(splitWheelNotches(-100)).toEqual([-100]);
  });

  it('splits large deltas into chunks no larger than ±100', () => {
    expect(splitWheelNotches(101)).toEqual([100, 1]);
    expect(splitWheelNotches(-250)).toEqual([-100, -100, -50]);
    expect(splitWheelNotches(300)).toEqual([100, 100, 100]);
    expect(splitWheelNotches(250)).toEqual([100, 100, 50]);
  });

  it('never exceeds the server limit even when given a larger maxStep', () => {
    expect(MAX_WHEEL_STEP).toBe(100);
    expect(splitWheelNotches(250, 500)).toEqual([100, 100, 50]);
    expect(splitWheelNotches(120, 50)).toEqual([50, 50, 20]);
    expect(splitWheelNotches(7, 0)).toEqual([7]);
  });

  it('handles invalid input', () => {
    expect(splitWheelNotches(Number.NaN)).toEqual([]);
    expect(splitWheelNotches(Number.POSITIVE_INFINITY)).toEqual([]);
    expect(splitWheelNotches(12.9)).toEqual([12]);
  });

  it('splits a huge accumulated wheel gesture into valid events', () => {
    const acc = new WheelAccumulator();
    const notches = acc.push(-25_000); // 250 notches up
    expect(notches).toBe(250);
    const chunks = splitWheelNotches(notches);
    expect(chunks).toEqual([100, 100, 50]);
    expect(chunks.every((chunk) => Math.abs(chunk) <= 100 && chunk !== 0)).toBe(true);
  });
});

describe('buildWheelEvents', () => {
  const point = { x: 320, y: 180 };

  it('skips a leading move when the agent already knows the pointer position', () => {
    expect(buildWheelEvents(point, -1, { x: 320, y: 180 })).toEqual([
      { t: 0, a: 4, x: 320, y: 180, b: 0, d: -1 },
    ]);
  });

  it('moves the pointer to the wheel target first when the position may differ', () => {
    const expected = [
      { t: 0, a: 0, x: 320, y: 180, b: 0, d: 0 },
      { t: 0, a: 4, x: 320, y: 180, b: 0, d: 1 },
    ];
    expect(buildWheelEvents(point, 1, { x: 10, y: 10 })).toEqual(expected);
    expect(buildWheelEvents(point, 1, null)).toEqual(expected);
  });

  it('splits large wheel gestures into valid events after a single move', () => {
    const events = buildWheelEvents(point, -250, { x: 10, y: 10 });
    expect(events).toEqual([
      { t: 0, a: 0, x: 320, y: 180, b: 0, d: 0 },
      { t: 0, a: 4, x: 320, y: 180, b: 0, d: -100 },
      { t: 0, a: 4, x: 320, y: 180, b: 0, d: -100 },
      { t: 0, a: 4, x: 320, y: 180, b: 0, d: -50 },
    ]);
    expect(events.filter((e) => e.a === 4).every((e) => Math.abs(e.d) <= 100 && e.d !== 0)).toBe(true);
  });

  it('returns no events for a zero delta', () => {
    expect(buildWheelEvents(point, 0, null)).toEqual([]);
  });
});

describe('InputBatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('batches events and sends them in order after ~35ms', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    batcher.enqueue(keyDown(97));
    batcher.enqueue(button(1, 10, 20));
    batcher.enqueue(move(15, 25));
    batcher.enqueue(keyUp(97));
    expect(sends).toHaveLength(0);
    expect(batcher.size).toBe(4);
    await vi.advanceTimersByTimeAsync(34);
    expect(sends).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sends).toEqual([[keyDown(97), button(1, 10, 20), move(15, 25), keyUp(97)]]);
    expect(batcher.size).toBe(0);
  });

  it('coalesces consecutive mouse moves to the latest position', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    batcher.enqueue(move(1, 1));
    batcher.enqueue(move(2, 2));
    batcher.enqueue(move(3, 3));
    batcher.enqueue(keyDown(65));
    batcher.enqueue(move(4, 4));
    batcher.enqueue(move(5, 5));
    batcher.enqueue(button(2, 5, 5));
    batcher.enqueue(move(6, 6));
    await vi.advanceTimersByTimeAsync(35);
    expect(sends).toEqual([[move(3, 3), keyDown(65), move(5, 5), button(2, 5, 5), move(6, 6)]]);
  });

  it('never coalesces key transitions, including auto-repeat', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    batcher.enqueue(keyDown(97));
    batcher.enqueue(keyDown(97));
    batcher.enqueue(keyDown(97));
    batcher.enqueue(keyUp(97));
    await vi.advanceTimersByTimeAsync(35);
    expect(sends).toEqual([[keyDown(97), keyDown(97), keyDown(97), keyUp(97)]]);
  });

  it('splits batches at the 64-event API limit', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    for (let i = 0; i < 150; i += 1) batcher.enqueue(keyDown(1000 + i));
    await vi.advanceTimersByTimeAsync(200);
    expect(sends.map((batch) => batch.length)).toEqual([64, 64, 22]);
    const flat = sends.flat();
    expect(flat).toHaveLength(150);
    expect(flat[0]).toEqual(keyDown(1000));
    expect(flat[149]).toEqual(keyDown(1149));
    expect(batcher.getStatus()).toBe('idle');
  });

  it('caps the queue at 200 without dropping key events', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    const keys: KeyInputEvent[] = [];
    for (let i = 0; i < 190; i += 1) {
      const event = keyDown(1000 + i);
      keys.push(event);
      batcher.enqueue(event);
    }
    // Mouse traffic far beyond the cap: moves and buttons are evicted first.
    for (let i = 0; i < 30; i += 1) {
      batcher.enqueue(button(1, i, i));
      batcher.enqueue(move(i, i));
      batcher.enqueue(wheel(i, i, 1));
    }
    expect(batcher.size).toBe(200);
    for (let i = 0; i < 10; i += 1) {
      const event = keyUp(1000 + i);
      keys.push(event);
      batcher.enqueue(event);
    }
    expect(batcher.size).toBe(200);

    await vi.advanceTimersByTimeAsync(500);
    const flat = sends.flat();
    expect(sends.every((batch) => batch.length <= 64)).toBe(true);
    expect(flat).toEqual(keys); // every key transition, in order, no mouse events left
    expect(flat.some((event) => event.t === 0)).toBe(false);
  });

  it('evicts mouse moves, then wheel, then presses — terminal releases last', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      send: async (events) => { sends.push(events); },
      maxQueue: 4,
      intervalMs: 1000,
    });
    batcher.enqueue(keyUp(65)); // terminal, and the oldest event in the queue
    batcher.enqueue(move(1, 1));
    batcher.enqueue(move(2, 2)); // coalesces with the previous move
    batcher.enqueue(keyDown(66)); // [keyUp65, move2, keyDown66]
    batcher.enqueue(wheel(1, 1, -1)); // full: [keyUp65, move2, keyDown66, wheel]
    batcher.enqueue(button(1, 5, 5)); // evicts the mouse move (priority 0)
    batcher.enqueue(keyDown(67)); // evicts the wheel (priority 1)
    batcher.enqueue(button(2, 5, 5)); // evicts the button-down (priority 2)

    expect(batcher.size).toBe(4);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toEqual([keyUp(65), keyDown(66), keyDown(67), button(2, 5, 5, 0)]);
  });

  it('replaces the oldest mouse moves when the queue is full of moves', () => {
    const batcher = new InputBatcher({ send: async () => undefined, maxQueue: 3 });
    batcher.enqueue(move(1, 1));
    batcher.enqueue(button(1, 1, 1));
    batcher.enqueue(wheel(1, 1, 1));
    // Queue is full; the oldest mouse move is the preferred eviction.
    batcher.enqueue(keyDown(65));
    expect(batcher.size).toBe(3);
    // Move coalescing replaces the trailing move in place when possible.
    const batcher2 = new InputBatcher({ send: async () => undefined, maxQueue: 2 });
    batcher2.enqueue(move(1, 1));
    batcher2.enqueue(move(2, 2));
    expect(batcher2.size).toBe(1);
    batcher.dispose();
    batcher2.dispose();
  });

  it('evicts non-key events before key events when the queue is full', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      send: async (events) => { sends.push(events); },
      maxQueue: 4,
      intervalMs: 1000,
    });
    batcher.enqueue(button(1, 1, 1));
    batcher.enqueue(keyDown(65));
    batcher.enqueue(wheel(1, 1, 1));
    batcher.enqueue(keyDown(66));
    batcher.enqueue(button(2, 2, 2)); // full: drops the wheel
    batcher.enqueue(keyUp(66)); // full: drops the oldest button-down
    await vi.advanceTimersByTimeAsync(1000);
    expect(sends).toEqual([[keyDown(65), keyDown(66), button(2, 2, 2), keyUp(66)]]);
  });

  it('retries a failed batch before newer events and reports status', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const attempts: RemoteInputEvent[][] = [];
    const delivered: RemoteInputEvent[] = [];
    const statuses: InputSendStatus[] = [];
    let rejectFirst: ((error: Error) => void) | null = null;
    const batcher = new InputBatcher({
      retryDelayMs: 100,
      onStatus: (status) => statuses.push(status),
      send: (events) => {
        attempts.push(events);
        if (attempts.length === 1) {
          return new Promise<void>((_, reject) => { rejectFirst = reject; });
        }
        delivered.push(...events);
        return Promise.resolve();
      },
    });

    batcher.enqueue(keyDown(65));
    await vi.advanceTimersByTimeAsync(35);
    expect(attempts).toHaveLength(1);
    // A newer event arrives while the first request is still in flight.
    batcher.enqueue(keyUp(65));
    await vi.advanceTimersByTimeAsync(200);
    expect(attempts).toHaveLength(1); // never overlaps requests
    rejectFirst!(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses).toEqual(['retrying']);
    expect(batcher.size).toBe(2);
    await vi.advanceTimersByTimeAsync(100); // retry sends only the failed batch
    expect(attempts[1]).toEqual([keyDown(65)]);
    expect(delivered).toEqual([keyDown(65)]);
    expect(statuses).toEqual(['retrying', 'idle']);
    await vi.advanceTimersByTimeAsync(35); // newer event follows in order
    expect(attempts[2]).toEqual([keyUp(65)]);
    expect(delivered).toEqual([keyDown(65), keyUp(65)]);
    expect(batcher.size).toBe(0);
    batcher.dispose();
  });

  it('gives up on stale non-terminal events after maxAttempts and returns to idle when empty', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    let failing = true;
    const statuses: InputSendStatus[] = [];
    const delivered: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      retryDelayMs: 100,
      maxAttempts: 3,
      onStatus: (status) => statuses.push(status),
      send: async (events) => {
        if (failing) throw new Error('offline');
        delivered.push(events);
      },
    });

    batcher.enqueue(keyDown(65));
    await vi.advanceTimersByTimeAsync(35); // attempt 1 fails → retry in 100ms
    expect(statuses).toEqual(['retrying']);
    await vi.advanceTimersByTimeAsync(100); // attempt 2 fails → retry in 200ms
    expect(batcher.getStatus()).toBe('retrying');
    await vi.advanceTimersByTimeAsync(200); // attempt 3 fails → dropped, nothing remains
    expect(batcher.getStatus()).toBe('idle');
    expect(statuses).toEqual(['retrying', 'idle']);
    expect(batcher.size).toBe(0);
    expect(delivered).toHaveLength(0);

    // No timers keep running or firing once the queue is empty.
    await vi.advanceTimersByTimeAsync(5000);
    expect(batcher.getStatus()).toBe('idle');

    failing = false;
    batcher.enqueue(keyUp(65));
    await vi.advanceTimersByTimeAsync(35);
    expect(delivered).toEqual([[keyUp(65)]]);
    expect(batcher.getStatus()).toBe('idle');
    batcher.dispose();
  });

  it('gives up on a stale batch while newer key events survive', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    let rejectFirst: ((error: Error) => void) | null = null;
    const delivered: RemoteInputEvent[][] = [];
    const attempts: RemoteInputEvent[][] = [];
    const statuses: InputSendStatus[] = [];
    let calls = 0;
    const batcher = new InputBatcher({
      retryDelayMs: 100,
      maxAttempts: 2,
      onStatus: (status) => statuses.push(status),
      send: (events) => {
        calls += 1;
        attempts.push(events);
        if (calls === 1) {
          return new Promise<void>((_, reject) => { rejectFirst = reject; });
        }
        if (calls === 2) return Promise.reject(new Error('still offline'));
        delivered.push(events);
        return Promise.resolve();
      },
    });

    batcher.enqueue(keyDown(65)); // batch 1 (non-terminal)
    await vi.advanceTimersByTimeAsync(35);
    batcher.enqueue(keyUp(65)); // queued while batch 1 is in flight
    rejectFirst!(new Error('offline'));
    await vi.advanceTimersByTimeAsync(100); // retry batch 1 on its own -> fails again
    expect(attempts[1]).toEqual([keyDown(65)]);
    // Batch 1 was dropped; the newer key-up is still queued and retried next.
    expect(batcher.getStatus()).toBe('retrying');
    expect(batcher.size).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(attempts[2]).toEqual([keyUp(65)]);
    expect(delivered).toEqual([[keyUp(65)]]);
    expect(batcher.getStatus()).toBe('idle');
    expect(statuses).toEqual(['retrying', 'idle']);
    batcher.dispose();
  });

  it('never drops terminal releases on retry give-up and retries them slowly', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    let failing = true;
    const delivered: RemoteInputEvent[][] = [];
    const statuses: InputSendStatus[] = [];
    const attempts: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      retryDelayMs: 100,
      maxAttempts: 2,
      releaseRetryMs: 1000,
      onStatus: (status) => statuses.push(status),
      send: async (events) => {
        attempts.push(events);
        if (failing) throw new Error('offline');
        delivered.push(events);
      },
    });

    batcher.enqueue(keyDown(65));
    batcher.enqueue(keyUp(65));
    batcher.enqueue(keyUp(66)); // a later release that must stay ordered after the first batch

    // attempt 1 at 35ms fails → retrying, retry in 100ms
    await vi.advanceTimersByTimeAsync(35);
    expect(attempts[0]).toEqual([keyDown(65), keyUp(65), keyUp(66)]);
    expect(statuses).toEqual(['retrying']);

    // attempt 2 at +100ms fails → exhausted: key-down dropped, both key-ups kept
    await vi.advanceTimersByTimeAsync(100);
    expect(batcher.getStatus()).toBe('error');
    expect(batcher.size).toBe(2);
    expect(statuses).toEqual(['retrying', 'error']);

    // Slow retries at 1000ms keep the error state steady (no spinner flapping).
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts[2]).toEqual([keyUp(65), keyUp(66)]);
    expect(batcher.getStatus()).toBe('error');
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts[3]).toEqual([keyUp(65), keyUp(66)]);
    expect(batcher.getStatus()).toBe('error');
    expect(statuses).toEqual(['retrying', 'error']);
    expect(delivered).toHaveLength(0);

    // Once the network recovers, the pending key-ups are delivered exactly once.
    failing = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toEqual([[keyUp(65), keyUp(66)]]);
    expect(batcher.getStatus()).toBe('idle');
    expect(statuses).toEqual(['retrying', 'error', 'idle']);
    expect(batcher.size).toBe(0);

    // The stale key-down is never replayed later.
    await vi.advanceTimersByTimeAsync(5000);
    expect(delivered).toEqual([[keyUp(65), keyUp(66)]]);
    batcher.dispose();
  });

  it('flushNow delivers pending events immediately and in order', async () => {
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({ send: async (events) => { sends.push(events); } });
    batcher.enqueue(keyDown(66));
    batcher.enqueue(button(1, 10, 10, 0));
    batcher.enqueue(keyUp(66));
    batcher.enqueue(button(2, 10, 10, 0));
    expect(sends).toHaveLength(0);
    await batcher.flushNow();
    expect(sends).toEqual([[keyDown(66), button(1, 10, 10, 0), keyUp(66), button(2, 10, 10, 0)]]);
    expect(batcher.size).toBe(0);
    expect(batcher.getStatus()).toBe('idle');

    // Nothing pending: resolves immediately without calling send again.
    await batcher.flushNow();
    expect(sends).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sends).toHaveLength(1);
    batcher.dispose();
  });

  it('flushNow waits for an in-flight request and then drains the queue in order', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const gates: Array<() => void> = [];
    const sends: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      send: (events) => {
        sends.push(events);
        return new Promise<void>((resolve) => gates.push(resolve));
      },
    });

    batcher.enqueue(keyDown(65));
    await vi.advanceTimersByTimeAsync(35);
    expect(sends).toEqual([[keyDown(65)]]);

    // Held key released while the first batch is still in flight.
    batcher.enqueue(keyUp(65));
    const draining = batcher.flushNow();
    expect(sends).toHaveLength(1); // still waiting for the in-flight request

    gates[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(sends).toEqual([[keyDown(65)], [keyUp(65)]]);
    gates[1]!();
    await draining;
    expect(batcher.getStatus()).toBe('idle');
    expect(batcher.size).toBe(0);
    batcher.dispose();
  });

  it('flushNow stops on failure and leaves retry handling scheduled', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const send = vi.fn(async () => {
      throw new Error('offline');
    });
    const batcher = new InputBatcher({ send, retryDelayMs: 100, maxAttempts: 3 });
    batcher.enqueue(keyUp(65));
    await batcher.flushNow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(batcher.getStatus()).toBe('retrying');
    expect(batcher.size).toBe(1);
    batcher.dispose();
  });

  it('stops sending after dispose', async () => {
    const send = vi.fn(async () => undefined);
    const batcher = new InputBatcher({ send });
    batcher.enqueue(keyDown(65));
    batcher.dispose();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).not.toHaveBeenCalled();
    batcher.enqueue(keyUp(65));
    await batcher.flushNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).not.toHaveBeenCalled();
  });

  it('schedules follow-up batches only after the previous request settles', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    const gates: Array<() => void> = [];
    const calls: RemoteInputEvent[][] = [];
    const batcher = new InputBatcher({
      maxBatch: 2,
      intervalMs: 35,
      send: (events) => {
        calls.push(events);
        return new Promise<void>((resolve) => { gates.push(resolve); });
      },
    });
    batcher.enqueue(keyDown(1));
    batcher.enqueue(keyDown(2));
    batcher.enqueue(keyDown(3));
    batcher.enqueue(keyDown(4));
    batcher.enqueue(keyDown(5));
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toHaveLength(1); // waits for the in-flight request
    gates[0]!();
    await vi.advanceTimersByTimeAsync(35);
    expect(calls).toHaveLength(2);
    gates[1]!();
    await vi.advanceTimersByTimeAsync(35);
    expect(calls).toHaveLength(3);
    gates[2]!();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([[keyDown(1), keyDown(2)], [keyDown(3), keyDown(4)], [keyDown(5)]]);
    batcher.dispose();
  });
});
