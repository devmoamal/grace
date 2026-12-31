import { describe, expect, it } from 'vitest';
import type { Device } from './api';
import { findNewDevice } from './pairing';

function device(id: string): Device {
  return {
    id,
    name: id,
    os: 'linux',
    online: true,
    createdAt: 0,
    lastSeen: 0,
    width: 1280,
    height: 720,
    seq: 0,
  };
}

describe('findNewDevice', () => {
  it('detects a device paired after an empty baseline (no devices existed)', () => {
    const found = findNewDevice(new Set(), [device('fresh')]);
    expect(found?.id).toBe('fresh');
  });

  it('detects a device that arrived before the first poll', () => {
    const baseline = new Set(['existing']);
    const found = findNewDevice(baseline, [device('existing'), device('fresh')]);
    expect(found?.id).toBe('fresh');
  });

  it('ignores devices that were already present when the dialog opened', () => {
    expect(findNewDevice(new Set(['a', 'b']), [device('b'), device('a')])).toBeNull();
  });

  it('returns null for an empty device list', () => {
    expect(findNewDevice(new Set(['a']), [])).toBeNull();
    expect(findNewDevice(new Set(), [])).toBeNull();
  });
});
