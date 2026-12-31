import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  api,
  errorMessage,
  setCsrfToken,
  setUnauthorizedHandler,
  type AuthResponse,
  type Device,
  type StatusResponse,
  type User,
} from './lib/api';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/Brand';
import { Dashboard } from './components/Dashboard';
import { IconAlertCircle } from './components/Icons';
import { useToast } from './components/Toast';
import { Viewer } from './components/Viewer';

export default function App() {
  const { notify } = useToast();
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<Device | null>(null);

  // Refs mirror session state for async callbacks without stale closures.
  const userRef = useRef<User | null>(null);
  const statusRef = useRef<StatusResponse | null>(null);

  const updateStatus = useCallback((next: StatusResponse | null) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  /**
   * Boot: call GET /api/status and GET /api/auth/me in parallel. A 200 from
   * /auth/me restores the in-memory csrf token and session; a 401 shows auth.
   */
  const bootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    const [statusResult, meResult] = await Promise.allSettled([api.getStatus(), api.getMe()]);

    if (meResult.status === 'fulfilled') {
      const session = meResult.value;
      userRef.current = session.user;
      setCsrfToken(session.csrf);
      setUser(session.user);
      if (statusResult.status === 'fulfilled') {
        updateStatus(statusResult.value);
      } else {
        try {
          updateStatus(await api.getStatus());
        } catch {
          // Session is valid even if /status is briefly unavailable.
        }
      }
      setBooting(false);
      return;
    }

    const meError = meResult.reason;
    if (meError instanceof ApiError && meError.status === 401) {
      if (statusResult.status === 'fulfilled') {
        updateStatus(statusResult.value);
        setBootError(null);
      } else {
        setBootError(errorMessage(statusResult.reason));
      }
    } else {
      setBootError(errorMessage(meError));
    }
    setBooting(false);
  }, [updateStatus]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  /** Global 401 handler for auth-required API calls. */
  const handleUnauthorized = useCallback(() => {
    if (userRef.current === null) return;
    userRef.current = null;
    setCsrfToken(null);
    setUser(null);
    setActiveDevice(null);
    setNotice('Your session has expired. Please sign in again.');
    if (statusRef.current === null) {
      // Rare: status failed at boot but the session was valid. Load it before showing auth.
      setBooting(true);
      setBootError(null);
      api
        .getStatus()
        .then((fresh) => updateStatus(fresh))
        .catch((error) => setBootError(errorMessage(error)))
        .finally(() => setBooting(false));
    } else {
      void api
        .getStatus()
        .then(updateStatus)
        .catch(() => {
          // Keep the cached status; the sign-in screen only needs bootstrap/version.
        });
    }
  }, [updateStatus]);

  useEffect(() => {
    setUnauthorizedHandler(handleUnauthorized);
    return () => setUnauthorizedHandler(null);
  }, [handleUnauthorized]);

  const handleAuthenticated = useCallback(
    (session: AuthResponse) => {
      userRef.current = session.user;
      setCsrfToken(session.csrf);
      setUser(session.user);
      setActiveDevice(null);
      setNotice(null);
      setBootError(null);
      // Creating the first administrator ends bootstrap mode on the server.
      const current = statusRef.current;
      if (current?.bootstrap) {
        updateStatus({ ...current, bootstrap: false, registration: 'closed' });
      }
    },
    [updateStatus],
  );

  const handleSignOut = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      // A 401 means the session was already gone; the global handler cleans up.
      if (!(error instanceof ApiError && error.status === 401)) {
        notify(errorMessage(error), 'error');
        return;
      }
    }
    userRef.current = null;
    setCsrfToken(null);
    setUser(null);
    setActiveDevice(null);
    setNotice(null);
    try {
      // Refresh the server status so the sign-in screen reflects bootstrap/closed.
      updateStatus(await api.getStatus());
    } catch {
      // Keep the cached status so the sign-in form still renders.
    }
  }, [notify, updateStatus]);

  const handleViewerExit = useCallback(
    (message?: string) => {
      setActiveDevice(null);
      if (message) notify(message, 'error');
    },
    [notify],
  );

  if (booting) return <BootScreen />;

  if (user) {
    if (activeDevice) {
      return <Viewer device={activeDevice} onExit={handleViewerExit} />;
    }
    return <Dashboard user={user} onConnect={setActiveDevice} onSignOut={handleSignOut} />;
  }

  if (bootError) {
    return <BootError message={bootError} onRetry={() => void bootstrap()} />;
  }

  if (status) {
    return <AuthScreen status={status} notice={notice} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <BootError
      message="Something went wrong while starting Grace. Please try again."
      onRetry={() => void bootstrap()}
    />
  );
}

function BootScreen() {
  return (
    <div className="boot-page" role="status" aria-live="polite">
      <div className="boot-brand">
        <BrandMark size={46} />
        <span className="boot-wordmark">Grace</span>
      </div>
      <div className="boot-status">
        <span className="spinner spinner-lg" aria-hidden="true" />
        <span>Checking your session…</span>
      </div>
    </div>
  );
}

function BootError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="boot-page">
      <div className="boot-card">
        <div className="boot-brand">
          <BrandMark size={42} />
          <span className="boot-wordmark">Grace</span>
        </div>
        <div className="banner banner-error" role="alert">
          <IconAlertCircle size={17} />
          <span>{message}</span>
        </div>
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}
