// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Device, type User } from '../lib/api';
import { Dashboard } from './Dashboard';
import { ToastProvider } from './Toast';

const admin: User = { id: 'u1', username: 'alice', role: 'admin', createdAt: 1_800_000_000 };

function makeDevice(id: string, name = id): Device {
  return {
    id,
    name,
    os: 'linux',
    online: true,
    createdAt: 1_800_000_000,
    lastSeen: 1_800_000_000,
    width: 1280,
    height: 720,
    seq: 1,
  };
}

describe('Dashboard pairing guard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Device cards poll frames as soon as they mount; keep that quiet in jsdom.
    vi.spyOn(api, 'fetchFrame').mockResolvedValue({ kind: 'none' });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps Pair device disabled until devices load, then opens the dialog with an accurate baseline', async () => {
    let resolveList: ((value: { devices: Device[] }) => void) | null = null;
    const listSpy = vi.spyOn(api, 'listDevices').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }),
    );
    const pairingSpy = vi.spyOn(api, 'createPairing').mockResolvedValue({
      code: 'WXYZ-2345',
      expiresAt: Math.floor(Date.now() / 1000) + 30000,
    });

    render(
      <ToastProvider>
        <Dashboard user={admin} onConnect={() => undefined} onSignOut={async () => undefined} />
      </ToastProvider>,
    );

    const headerPair = screen.getByRole('button', { name: 'Pair device' }) as HTMLButtonElement;
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(headerPair.disabled).toBe(true);

    // A click while loading must not open the dialog (no timing-dependent baseline).
    fireEvent.click(headerPair);
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      resolveList?.({ devices: [] });
      await Promise.resolve();
    });

    expect(headerPair.disabled).toBe(false);
    expect(screen.getByText('No devices paired yet')).toBeTruthy();

    fireEvent.click(headerPair);
    await act(async () => {
      await Promise.resolve();
    });

    // Now the dialog opens with devices already loaded ([] is an exact baseline).
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(pairingSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.pair-code')?.textContent).toBe('WXYZ-2345');
  });

  it('enables Pair device with the existing devices as baseline', async () => {
    vi.spyOn(api, 'listDevices').mockResolvedValue({ devices: [makeDevice('dev-1', 'Studio Mac')] });
    vi.spyOn(api, 'createPairing').mockResolvedValue({
      code: 'WXYZ-2345',
      expiresAt: Math.floor(Date.now() / 1000) + 30000,
    });

    render(
      <ToastProvider>
        <Dashboard user={admin} onConnect={() => undefined} onSignOut={async () => undefined} />
      </ToastProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    const headerPair = screen.getByRole('button', { name: 'Pair device' }) as HTMLButtonElement;
    expect(headerPair.disabled).toBe(false);
    expect(screen.getByText('Studio Mac')).toBeTruthy();
  });
});
