// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Device } from '../lib/api';
import { PairModal } from './PairModal';
import { ToastProvider } from './Toast';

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

function renderModal(props: {
  knownDeviceIds: string[];
  onPaired?: (device: Device) => void;
  strict?: boolean;
}) {
  const onClose = vi.fn();
  const onPaired = vi.fn<(device: Device) => void>(props.onPaired);
  const tree = (
    <ToastProvider>
      <PairModal knownDeviceIds={props.knownDeviceIds} onClose={onClose} onPaired={onPaired} />
    </ToastProvider>
  );
  render(props.strict ? <StrictMode>{tree}</StrictMode> : tree);
  return { onClose, onPaired };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('PairModal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(api, 'createPairing').mockResolvedValue({
      code: 'ABCD-EFGH',
      expiresAt: Math.floor(Date.now() / 1000) + 300,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('detects a device paired before the first poll when the baseline is empty', async () => {
    const pairingSpy = vi.spyOn(api, 'createPairing');
    const listSpy = vi
      .spyOn(api, 'listDevices')
      .mockResolvedValue({ devices: [makeDevice('fresh', 'Fresh Laptop')] });
    const { onPaired } = renderModal({ knownDeviceIds: [], strict: true });
    await flush();

    // StrictMode double-mount must not create two pairing codes.
    expect(pairingSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.pair-code')?.textContent).toBe('ABCD-EFGH');
    expect(listSpy).not.toHaveBeenCalled(); // polling starts after the first delay

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(onPaired).toHaveBeenCalledTimes(1);
    expect(onPaired.mock.calls[0]?.[0]).toMatchObject({ id: 'fresh', name: 'Fresh Laptop' });
  });

  it('ignores baseline devices and reports only the newly paired one', async () => {
    const existing = makeDevice('old', 'Old Machine');
    const fresh = makeDevice('new', 'New Machine');
    vi.spyOn(api, 'listDevices')
      .mockResolvedValueOnce({ devices: [existing] })
      .mockResolvedValueOnce({ devices: [existing, fresh] });
    const { onPaired } = renderModal({ knownDeviceIds: ['old'] });
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(onPaired).not.toHaveBeenCalled(); // known device is not "new"

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(onPaired).toHaveBeenCalledTimes(1);
    expect(onPaired.mock.calls[0]?.[0]).toMatchObject({ id: 'new', name: 'New Machine' });
  });

  it('prefills the agent server address from the page origin and warns about loopback', async () => {
    vi.spyOn(api, 'listDevices').mockResolvedValue({ devices: [] });
    renderModal({ knownDeviceIds: [] });
    await flush();

    const addressInput = screen.getByLabelText('Agent server address') as HTMLInputElement;
    expect(addressInput.value).toBe(window.location.origin);
    expect(screen.getByText(/loopback address/)).toBeTruthy();
    expect(screen.getByText(/http:\/\/moamalserver\.local:8790/)).toBeTruthy();

    const command = document.querySelector('.command-block code');
    expect(command?.textContent).toBe(
      `grace-agent pair --server ${window.location.origin} --code ABCD-EFGH`,
    );
    const copyCommand = screen.getByRole('button', { name: 'Copy pairing command' }) as HTMLButtonElement;
    const copyCode = screen.getByRole('button', { name: /Copy code/ }) as HTMLButtonElement;
    expect(copyCommand.disabled).toBe(false);
    expect(copyCode.disabled).toBe(false);
  });

  it('validates the edited server address and builds the command from it', async () => {
    vi.spyOn(api, 'listDevices').mockResolvedValue({ devices: [] });
    renderModal({ knownDeviceIds: [] });
    await flush();

    const addressInput = screen.getByLabelText('Agent server address') as HTMLInputElement;
    const copyCommand = screen.getByRole('button', { name: 'Copy pairing command' }) as HTMLButtonElement;
    const command = () => document.querySelector('.command-block code')?.textContent ?? '';

    fireEvent.change(addressInput, { target: { value: 'https://grace.example.com' } });
    expect(screen.getByText(/must start with http:\/\//)).toBeTruthy();
    expect(copyCommand.disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Copy code/ }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.change(addressInput, { target: { value: '   ' } });
    expect(screen.getByText(/Enter the server address/)).toBeTruthy();
    expect(copyCommand.disabled).toBe(true);
    expect(command()).toBe('grace-agent pair --server <server-address> --code ABCD-EFGH');

    fireEvent.change(addressInput, { target: { value: 'http://192.168.1.20:8790/' } });
    expect(screen.queryByText(/must start with http:\/\//)).toBeNull();
    expect(copyCommand.disabled).toBe(false);
    expect(command()).toBe('grace-agent pair --server http://192.168.1.20:8790 --code ABCD-EFGH');
  });
});
