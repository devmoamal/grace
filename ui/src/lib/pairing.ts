import type { Device } from './api';

/**
 * Find a device that was not present when the pair dialog opened.
 * The baseline is captured once on mount, so a device that pairs before the
 * dialog's first poll is still detected (including when the baseline is empty).
 */
export function findNewDevice(knownIds: ReadonlySet<string>, devices: readonly Device[]): Device | null {
  return devices.find((device) => !knownIds.has(device.id)) ?? null;
}
