import { useState, type FormEvent } from 'react';
import { ApiError, api, errorMessage, type User } from '../lib/api';
import { formatMemberSince, roleDescription, roleLabel } from '../lib/format';
import { validatePassword, validatePasswordConfirm } from '../lib/validation';
import {
  IconAlertCircle,
  IconCheckCircle,
  IconLogOut,
  IconShield,
} from './Icons';
import { Modal } from './Modal';
import { PasswordField } from './PasswordField';
import { PasswordHints } from './PasswordHints';

interface AccountModalProps {
  user: User;
  onClose: () => void;
  onSignOut: () => Promise<void>;
}

interface PasswordErrors {
  current?: string;
  next?: string;
  confirm?: string;
}

export function AccountModal({ user, onClose, onSignOut }: AccountModalProps) {
  const isAdmin = user.role === 'admin';
  const memberSince = formatMemberSince(user.createdAt);
  const initial = (user.username.charAt(0) || '?').toUpperCase();

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const clearFeedback = () => {
    if (formError) setFormError(null);
    if (success) setSuccess(false);
  };

  const clearError = (key: keyof PasswordErrors) => {
    setErrors((previous) => (previous[key] ? { ...previous, [key]: undefined } : previous));
    clearFeedback();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const nextErrors: PasswordErrors = {};
    if (!current) nextErrors.current = 'Enter your current password.';
    const nextError = validatePassword(next);
    if (nextError) nextErrors.next = nextError;
    const confirmError = validatePasswordConfirm(next, confirm);
    if (confirmError) nextErrors.confirm = confirmError;
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) return;

    setSubmitting(true);
    setFormError(null);
    setSuccess(false);
    try {
      await api.changePassword({ currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setConfirm('');
      setErrors({});
      setSuccess(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return; // session expired → App logs out
      setFormError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Modal
      title="Account"
      onClose={onClose}
      size="md"
      initialFocusSelector="#account-current-password"
    >
      <div className="account">
        <div className="account-profile">
          <div className="avatar avatar-lg" aria-hidden="true">
            {initial}
          </div>
          <div className="account-profile-text">
            <div className="account-profile-name">
              <span className="account-username">{user.username}</span>
              <span className={`pill ${isAdmin ? 'pill-admin' : 'pill-member'}`}>
                {roleLabel(user.role)}
              </span>
            </div>
            <p className="account-profile-desc">{roleDescription(user.role)}</p>
            {memberSince ? <p className="account-profile-since">Member since {memberSince}</p> : null}
          </div>
        </div>

        <section className="account-section" aria-labelledby="account-password-heading">
          <div className="account-section-head">
            <h3 id="account-password-heading">Change password</h3>
            <p>
              Choose a strong password you don't use elsewhere. Changing it signs out your other
              sessions.
            </p>
          </div>

          {success ? (
            <div className="banner banner-success" role="status">
              <IconCheckCircle size={17} />
              <span>Your password has been changed. Your other sessions have been signed out.</span>
            </div>
          ) : null}

          {formError ? (
            <div className="banner banner-error" role="alert">
              <IconAlertCircle size={17} />
              <span>{formError}</span>
            </div>
          ) : null}

          <form className="account-form" onSubmit={handleSubmit} noValidate>
            <PasswordField
              id="account-current-password"
              label="Current password"
              value={current}
              onChange={(value) => {
                setCurrent(value);
                clearError('current');
              }}
              autoComplete="current-password"
              error={errors.current}
              disabled={submitting}
            />
            <PasswordField
              id="account-new-password"
              label="New password"
              value={next}
              onChange={(value) => {
                setNext(value);
                clearError('next');
              }}
              autoComplete="new-password"
              error={errors.next}
              disabled={submitting}
            />
            <PasswordField
              id="account-confirm-password"
              label="Confirm new password"
              value={confirm}
              onChange={(value) => {
                setConfirm(value);
                clearError('confirm');
              }}
              autoComplete="new-password"
              error={errors.confirm}
              disabled={submitting}
            />
            <PasswordHints password={next} />

            <div className="account-form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting}
                aria-busy={submitting || undefined}
              >
                {submitting ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    Updating password…
                  </>
                ) : (
                  'Update password'
                )}
              </button>
            </div>
          </form>
        </section>

        <div className="account-footer">
          <div className="account-footer-text">
            <div className="account-footer-title">
              <IconShield size={15} /> Sign out
            </div>
            <p>End your session on this browser.</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleSignOut()}
            disabled={signingOut || submitting}
          >
            {signingOut ? (
              <span className="spinner" aria-hidden="true" />
            ) : (
              <IconLogOut size={16} />
            )}
            Sign out
          </button>
        </div>
      </div>
    </Modal>
  );
}
