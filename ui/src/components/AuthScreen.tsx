import { useState, type FormEvent } from 'react';
import { api, errorMessage, type AuthResponse, type StatusResponse } from '../lib/api';
import {
  validatePassword,
  validatePasswordConfirm,
  validateUsername,
} from '../lib/validation';
import { BrandMark } from './Brand';
import { IconAlertCircle, IconInfo } from './Icons';
import { PasswordField } from './PasswordField';
import { PasswordHints } from './PasswordHints';

interface AuthScreenProps {
  status: StatusResponse;
  notice?: string | null;
  onAuthenticated: (session: AuthResponse) => void;
}

type FieldErrors = {
  username?: string;
  password?: string;
  confirm?: string;
};

/**
 * Grace has exactly one login (a single administrator account):
 *  - `bootstrap: true`  → one-time "Create administrator account" form.
 *  - `bootstrap: false` → "Sign in" only. There is no sign-up, invite, or
 *    second-account flow.
 */
export function AuthScreen({ status, notice, onAuthenticated }: AuthScreenProps) {
  const bootstrap = status.bootstrap;

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const clearFieldError = (key: keyof FieldErrors) => {
    setErrors((previous) => (previous[key] ? { ...previous, [key]: undefined } : previous));
    if (formError) setFormError(null);
  };

  const validateField = (key: keyof FieldErrors): string | null => {
    switch (key) {
      case 'username': {
        const value = username.trim();
        if (!bootstrap) return value ? null : 'Enter your username.';
        return validateUsername(value);
      }
      case 'password':
        if (!bootstrap) return password ? null : 'Enter your password.';
        return validatePassword(password);
      case 'confirm':
        return bootstrap ? validatePasswordConfirm(password, confirm) : null;
      default:
        return null;
    }
  };

  const handleBlur = (key: keyof FieldErrors) => {
    // Validate on blur once the user has typed something (or skipped a required confirmation).
    const value = key === 'username' ? username : key === 'password' ? password : confirm;
    if (!value && !(key === 'confirm' && password)) return;
    const error = validateField(key);
    setErrors((previous) => ({ ...previous, [key]: error ?? undefined }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const nextErrors: FieldErrors = {};
    const trimmedUsername = username.trim();

    if (bootstrap) {
      const usernameError = validateUsername(trimmedUsername);
      if (usernameError) nextErrors.username = usernameError;
      const passwordError = validatePassword(password);
      if (passwordError) nextErrors.password = passwordError;
      const confirmError = validatePasswordConfirm(password, confirm);
      if (confirmError) nextErrors.confirm = confirmError;
    } else {
      if (!trimmedUsername) nextErrors.username = 'Enter your username.';
      if (!password) nextErrors.password = 'Enter your password.';
    }

    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) return;

    setSubmitting(true);
    try {
      const result: AuthResponse = bootstrap
        ? await api.createAdministrator({ username: trimmedUsername, password })
        : await api.login({ username: trimmedUsername, password });
      onAuthenticated(result);
    } catch (error) {
      setFormError(errorMessage(error));
      setSubmitting(false);
    }
  };

  const title = bootstrap ? 'Create administrator account' : 'Sign in';
  const subtitle = bootstrap
    ? 'This server is new. Create the single administrator login for this Grace server.'
    : 'Sign in to your Grace server. This installation has one private administrator login.';
  const submitLabel = bootstrap ? 'Create administrator account' : 'Sign in';
  const busyLabel = bootstrap ? 'Creating account…' : 'Signing in…';
  const usernameErrorId = errors.username
    ? 'auth-username-error'
    : bootstrap
      ? 'auth-username-hint'
      : undefined;

  return (
    <div className="auth-page">
      <div className="auth-shell">
        <header className="auth-brand">
          <BrandMark size={46} />
          <div>
            <div className="auth-wordmark">Grace</div>
            <div className="auth-tagline">Private remote desktop</div>
          </div>
        </header>

        <main className="auth-card">
          <div className="auth-card-head">
            {bootstrap ? <span className="eyebrow">First-run setup</span> : null}
            <h1>{title}</h1>
            <p className="auth-sub">{subtitle}</p>
          </div>

          {notice ? (
            <div className="banner banner-info" role="status">
              <IconInfo size={17} />
              <span>{notice}</span>
            </div>
          ) : null}

          {formError ? (
            <div className="banner banner-error" role="alert">
              <IconAlertCircle size={17} />
              <span>{formError}</span>
            </div>
          ) : null}

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="auth-username">
                Username
              </label>
              <input
                id="auth-username"
                name="username"
                className={`input ${errors.username ? 'is-invalid' : ''}`}
                type="text"
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  clearFieldError('username');
                }}
                onBlur={() => handleBlur('username')}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                placeholder={bootstrap ? 'e.g. alice' : 'Your username'}
                disabled={submitting}
                aria-invalid={errors.username ? true : undefined}
                aria-describedby={usernameErrorId}
              />
              {errors.username ? (
                <p className="field-error" id="auth-username-error">
                  {errors.username}
                </p>
              ) : bootstrap ? (
                <p className="field-hint" id="auth-username-hint">
                  3–32 characters: lowercase letters, numbers, underscores, or hyphens. Starts with
                  a letter.
                </p>
              ) : null}
            </div>

            <PasswordField
              id="auth-password"
              label="Password"
              value={password}
              onChange={(value) => {
                setPassword(value);
                clearFieldError('password');
                if (errors.confirm) clearFieldError('confirm');
              }}
              onBlur={() => handleBlur('password')}
              autoComplete={bootstrap ? 'new-password' : 'current-password'}
              error={errors.password}
              disabled={submitting}
            />

            {bootstrap ? (
              <>
                <PasswordField
                  id="auth-confirm"
                  label="Confirm password"
                  value={confirm}
                  onChange={(value) => {
                    setConfirm(value);
                    clearFieldError('confirm');
                  }}
                  onBlur={() => handleBlur('confirm')}
                  autoComplete="new-password"
                  error={errors.confirm}
                  disabled={submitting}
                />
                <PasswordHints password={password} />
              </>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary btn-lg btn-block"
              disabled={submitting}
              aria-busy={submitting || undefined}
            >
              {submitting ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  {busyLabel}
                </>
              ) : (
                submitLabel
              )}
            </button>
          </form>

          <p className="auth-note">
            {bootstrap
              ? 'One administrator account. After this step, the server accepts no further sign-ups.'
              : 'Single private login. There is no public sign-up on this server.'}
          </p>
        </main>

        <footer className="auth-footer">
          Grace <span aria-hidden="true">·</span> v{status.version}
        </footer>
      </div>
    </div>
  );
}
