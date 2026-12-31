// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, type AuthResponse, type StatusResponse } from '../lib/api';
import { AuthScreen } from './AuthScreen';

const SESSION: AuthResponse = {
  user: { id: 'u1', username: 'alice', role: 'admin' },
  csrf: 'csrf-1',
};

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

function renderScreen(status: StatusResponse, notice: string | null = null) {
  const onAuthenticated = vi.fn();
  const utils = render(
    <AuthScreen status={status} notice={notice} onAuthenticated={onAuthenticated} />,
  );
  return { ...utils, onAuthenticated };
}

describe('AuthScreen — single-login Grace', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the one-time "Create administrator account" form during bootstrap', async () => {
    const createSpy = vi.spyOn(api, 'createAdministrator').mockResolvedValue(SESSION);
    const loginSpy = vi.spyOn(api, 'login');
    const { container, onAuthenticated } = renderScreen(BOOTSTRAP_STATUS);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Create administrator account');
    expect(screen.getByText('First-run setup')).toBeTruthy();
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(screen.getByLabelText('Username')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByLabelText('Confirm password')).toBeTruthy();
    expect(screen.getByText('12–256 characters')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.querySelectorAll('input')).toHaveLength(3);

    // Empty submit → client-side validation for all three fields.
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator account' }));
    expect(screen.getByText('Enter a username.')).toBeTruthy();
    expect(screen.getByText('Enter a password.')).toBeTruthy();
    expect(screen.getByText('Re-enter your password.')).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();

    // Weak password + mismatched confirmation never reach the API.
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator account' }));
    expect(screen.getByText('Use 12-256 characters.')).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Abcdefgh123!' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Abcdefgh123?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator account' }));
    expect(screen.getByText('Passwords do not match.')).toBeTruthy();
    expect(createSpy).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.pw-hint.is-met')).toHaveLength(3);

    // Valid form → creates the single administrator (no invite field anywhere).
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Abcdefgh123!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator account' }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(SESSION));
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith({ username: 'alice', password: 'Abcdefgh123!' });
    expect(loginSpy).not.toHaveBeenCalled();
    expect((container.textContent ?? '').toLowerCase()).not.toContain('invite');
  });

  it('shows only the Sign in form once closed, with no register or invite switch', async () => {
    const loginSpy = vi.spyOn(api, 'login').mockResolvedValue(SESSION);
    const createSpy = vi.spyOn(api, 'createAdministrator');
    const { container, onAuthenticated } = renderScreen(CLOSED_STATUS);

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign in');
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(screen.getByText(/Sign in to your Grace server/i)).toBeTruthy();
    expect(container.querySelector('.auth-footer')?.textContent).toBe('Grace · v1.0.0');
    expect(screen.getByLabelText('Username')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByLabelText('Confirm password')).toBeNull();
    expect(screen.queryByText('First-run setup')).toBeNull();
    expect(container.querySelectorAll('input')).toHaveLength(2);
    expect(container.querySelectorAll('form')).toHaveLength(1);
    // No link or secondary auth action: only the submit and the show/hide password toggle exist.
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(screen.queryByText(/Have an invite code/i)).toBeNull();
    expect(screen.queryByText(/Create your account/i)).toBeNull();
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submit?.textContent).toBe('Sign in');
    expect(container.querySelectorAll('button[type="submit"]')).toHaveLength(1);

    const text = (container.textContent ?? '').toLowerCase();
    for (const forbidden of [
      'invite',
      'register',
      'create account',
      'create your account',
      'create administrator account',
      'confirm password',
    ]) {
      expect(text).not.toContain(forbidden);
    }

    // Required-field validation.
    fireEvent.click(submit!);
    expect(screen.getByText('Enter your username.')).toBeTruthy();
    expect(screen.getByText('Enter your password.')).toBeTruthy();
    expect(loginSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Grace-Login-2026!' } });
    fireEvent.click(submit!);
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(SESSION));
    expect(loginSpy).toHaveBeenCalledWith({ username: 'alice', password: 'Grace-Login-2026!' });
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('shows friendly server errors on failed sign in and keeps the form usable', async () => {
    const loginSpy = vi
      .spyOn(api, 'login')
      .mockRejectedValueOnce(new ApiError(401, 'invalid_credentials', 'Invalid username or password'));
    renderScreen(CLOSED_STATUS);

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Wrong-Password-2026!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Invalid username or password');
    const submit = screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);

    loginSpy.mockResolvedValueOnce(SESSION);
    fireEvent.click(submit);
    await waitFor(() => expect(loginSpy).toHaveBeenCalledTimes(2));
  });

  it('shows a session-expired notice when provided', () => {
    renderScreen(CLOSED_STATUS, 'Your session has expired. Please sign in again.');
    expect(screen.getByRole('status').textContent).toContain('Your session has expired');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sign in');
    expect(screen.queryByRole('link')).toBeNull();
  });
});
