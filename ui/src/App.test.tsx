// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ToastProvider } from './components/Toast';
import { ApiError, api, type AuthResponse, type StatusResponse } from './lib/api';

const BOOTSTRAP_STATUS: StatusResponse = {
  bootstrap: true,
  appName: 'Grace',
  version: '1.0.0',
  registration: 'bootstrap',
};

const CLOSED_STATUS: StatusResponse = {
  bootstrap: false,
  appName: 'Grace',
  version: '1.0.0',
  registration: 'closed',
};

const SESSION: AuthResponse = {
  user: { id: 'u1', username: 'alice', role: 'admin' },
  csrf: 'csrf-1',
};

function mockBoot(status: StatusResponse) {
  const statusSpy = vi.spyOn(api, 'getStatus').mockResolvedValue(status);
  vi.spyOn(api, 'getMe').mockRejectedValue(
    new ApiError(401, 'unauthenticated', 'Authentication required'),
  );
  vi.spyOn(api, 'listDevices').mockResolvedValue({ devices: [] });
  vi.spyOn(api, 'fetchFrame').mockResolvedValue({ kind: 'none' });
  vi.spyOn(api, 'listAudit').mockResolvedValue({ events: [] });
  return statusSpy;
}

async function signInThroughUi() {
  await screen.findByRole('heading', { name: 'Sign in' });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Grace-Login-2026!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Devices' });
  await screen.findByText('No devices paired yet');
}

describe('App — single-login shell and sign out', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('boots into the first-run administrator form when bootstrap is true and there is no session', async () => {
    mockBoot(BOOTSTRAP_STATUS);
    const { container } = render(
      <ToastProvider>
        <App />
      </ToastProvider>,
    );

    await screen.findByRole('heading', { name: 'Create administrator account' });
    expect(screen.getByLabelText('Confirm password')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(screen.getByText('Grace')).toBeTruthy();
  });

  it('boots into Sign in only when registration is closed and there is no session', async () => {
    mockBoot(CLOSED_STATUS);
    const { container } = render(
      <ToastProvider>
        <App />
      </ToastProvider>,
    );

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByLabelText('Confirm password')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/Have an invite code/i)).toBeNull();
    expect(container.querySelectorAll('input')).toHaveLength(2);
    const text = (container.textContent ?? '').toLowerCase();
    for (const forbidden of ['invite', 'register', 'create account']) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('signs out locally, refreshes /api/status and shows the sign-in screen', async () => {
    const statusSpy = mockBoot(CLOSED_STATUS);
    vi.spyOn(api, 'login').mockResolvedValue(SESSION);
    const logoutSpy = vi.spyOn(api, 'logout').mockResolvedValue({ ok: true });

    render(
      <ToastProvider>
        <App />
      </ToastProvider>,
    );
    await signInThroughUi();

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(logoutSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(statusSpy).toHaveBeenCalledTimes(2));
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByLabelText('Confirm password')).toBeNull();
  });
});
