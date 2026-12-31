import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage, type Device, type User } from '../lib/api';
import { roleLabel } from '../lib/format';
import { AccountModal } from './AccountModal';
import { ActivityTab } from './AdminPanel';
import { BrandMark, BrandWordmark } from './Brand';
import { ConfirmDialog } from './ConfirmDialog';
import { DeviceCard } from './DeviceCard';
import {
  IconActivity,
  IconAlertCircle,
  IconLogOut,
  IconMonitor,
  IconPlus,
} from './Icons';
import { PairModal } from './PairModal';
import { useToast } from './Toast';

type Tab = 'devices' | 'activity';

interface DashboardProps {
  user: User;
  onConnect: (device: Device) => void;
  onSignOut: () => Promise<void>;
}

const DEVICE_POLL_MS = 3000;
const SKELETON_CARDS = [0, 1, 2];

export function Dashboard({ user, onConnect, onSignOut }: DashboardProps) {
  const { notify } = useToast();
  const isAdmin = user.role === 'admin';
  const initial = (user.username.charAt(0) || '?').toUpperCase();

  const [tab, setTab] = useState<Tab>('devices');
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<Device | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const reloadRef = useRef<(initial?: boolean) => void>(() => {});
  // Bumped whenever this component mutates the device list locally (pair/remove).
  // A poll that started before the mutation must not overwrite the newer state.
  const mutationGenRef = useRef(0);

  const activeTab: Tab = isAdmin ? tab : 'devices';

  useEffect(() => {
    if (!isAdmin && tab !== 'devices') setTab('devices');
  }, [isAdmin, tab]);

  // Poll the device list every 3s and whenever the window regains focus.
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;

    const load = async (initialLoad: boolean) => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const genAtStart = mutationGenRef.current;
      let superseded = false;
      try {
        const result = await api.listDevices();
        if (cancelled) return;
        if (genAtStart !== mutationGenRef.current) {
          // A local add/remove happened while this request was in flight; this
          // snapshot is older than our state, so discard it and refetch soon.
          superseded = true;
          return;
        }
        setDevices(result.devices);
        setDevicesError(null);
        setStale(false);
      } catch (err) {
        if (cancelled) return;
        if (genAtStart !== mutationGenRef.current) {
          superseded = true;
          return;
        }
        if (err instanceof ApiError && err.status === 401) return; // global logout
        if (initialLoad) setDevicesError(errorMessage(err));
        else setStale(true);
      } finally {
        inFlight = false;
        if (!cancelled) {
          // A superseded poll refetches immediately instead of waiting 3s.
          timer = window.setTimeout(() => void load(false), superseded ? 40 : DEVICE_POLL_MS);
        }
      }
    };

    const kick = (initialLoad = false) => {
      if (cancelled) return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      void load(initialLoad);
    };

    reloadRef.current = (initialLoad = false) => kick(initialLoad);

    void load(true);

    const onFocus = () => kick(false);
    const onVisibility = () => {
      if (!document.hidden) kick(false);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      reloadRef.current = () => {};
    };
  }, []);

  const handlePaired = useCallback(
    (device: Device) => {
      // Invalidate any poll that started before the new device existed.
      mutationGenRef.current += 1;
      setPairOpen(false);
      setDevices((previous) => {
        if (!previous) return [device];
        return previous.some((item) => item.id === device.id) ? previous : [...previous, device];
      });
      notify(`${device.name} is paired and ready to connect.`, 'success');
      reloadRef.current(false);
    },
    [notify],
  );

  const requestRemove = (device: Device) => {
    setRemoveError(null);
    setRemoveTarget(device);
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    const target = removeTarget;
    setRemoving(true);
    setRemoveError(null);
    try {
      await api.deleteDevice(target.id);
      // Invalidate any poll that started before the delete completed.
      mutationGenRef.current += 1;
      setDevices((previous) =>
        previous ? previous.filter((item) => item.id !== target.id) : previous,
      );
      setRemoveTarget(null);
      notify(`${target.name} was removed.`, 'success');
      reloadRef.current(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      setRemoveError(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  const handleSignOutClick = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  const retryDevices = () => {
    setDevicesError(null);
    setDevices(null);
    reloadRef.current(true);
  };

  const knownDeviceIds = devices ? devices.map((device) => device.id) : [];
  // Pairing needs an accurate baseline, so the dialog (and its buttons) only
  // become available once the initial device list has loaded.
  const canPair = devices !== null;
  const openPairModal = () => {
    if (devices !== null) setPairOpen(true);
  };

  return (
    <div className="dashboard">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <BrandMark size={30} />
            <BrandWordmark />
          </div>

          <nav className="tabs" aria-label="Sections">
            <button
              type="button"
              className="tab"
              aria-current={activeTab === 'devices' ? 'page' : undefined}
              onClick={() => setTab('devices')}
            >
              <IconMonitor size={16} />
              <span>Devices</span>
            </button>
            {isAdmin ? (
              <button
                type="button"
                className="tab"
                aria-current={activeTab === 'activity' ? 'page' : undefined}
                onClick={() => setTab('activity')}
              >
                <IconActivity size={16} />
                <span>Activity</span>
              </button>
            ) : null}
          </nav>

          <div className="topbar-right">
            <button
              type="button"
              className="account-btn"
              onClick={() => setAccountOpen(true)}
              aria-label={`Account settings for ${user.username}`}
              aria-haspopup="dialog"
              title="Account settings"
            >
              <span className="avatar" aria-hidden="true">
                {initial}
              </span>
              <span className="account-name">{user.username}</span>
              <span className={`pill ${isAdmin ? 'pill-admin' : 'pill-member'}`}>
                {roleLabel(user.role)}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm signout-btn"
              onClick={() => void handleSignOutClick()}
              disabled={signingOut}
              aria-label="Sign out"
              title="Sign out"
            >
              {signingOut ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <IconLogOut size={16} />
              )}
              <span className="signout-label">Sign out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="page">
        {activeTab === 'devices' ? (
          <>
            <div className="page-head">
              <div>
                <h1>Devices</h1>
                <p className="page-sub">
                  Computers paired with this Grace server. Connect to any device that is online.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={openPairModal}
                disabled={!canPair}
                title={canPair ? undefined : 'Loading devices…'}
              >
                <IconPlus size={17} />
                Pair device
              </button>
            </div>

            {stale && devices !== null ? (
              <div className="banner banner-warn page-banner" role="status">
                <IconAlertCircle size={17} />
                <span>
                  Can't reach the server right now — showing the last known devices. Retrying…
                </span>
              </div>
            ) : null}

            {devices === null && devicesError ? (
              <div className="panel error-panel" role="alert">
                <div className="empty-icon error-icon" aria-hidden="true">
                  <IconAlertCircle size={24} />
                </div>
                <h2>Couldn't load your devices</h2>
                <p>{devicesError}</p>
                <button type="button" className="btn btn-primary" onClick={retryDevices}>
                  Try again
                </button>
              </div>
            ) : devices === null ? (
              <>
                <span className="sr-only" role="status">
                  Loading devices…
                </span>
                <div className="device-grid" aria-hidden="true">
                  {SKELETON_CARDS.map((index) => (
                    <div key={index} className="device-card device-card-skeleton">
                      <div className="skeleton skeleton-preview" />
                      <div className="device-body">
                        <div className="skeleton skeleton-line w-60" />
                        <div className="skeleton skeleton-line w-40" />
                        <div className="skeleton-actions">
                          <div className="skeleton skeleton-btn" />
                          <div className="skeleton skeleton-btn" />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : devices.length === 0 ? (
              <div className="panel empty-state">
                <div className="empty-illustration" aria-hidden="true">
                  <IconMonitor size={28} />
                </div>
                <h2>No devices paired yet</h2>
                <p>
                  Pair a computer to see it here. Select <strong>Pair device</strong>, then run the
                  short command on the computer you want to reach — Linux, macOS, and Windows are
                  supported.
                </p>
                <button type="button" className="btn btn-primary" onClick={openPairModal}>
                  <IconPlus size={17} />
                  Pair device
                </button>
              </div>
            ) : (
              <div className="device-grid">
                {devices.map((device) => (
                  <DeviceCard
                    key={device.id}
                    device={device}
                    onConnect={onConnect}
                    onRemove={requestRemove}
                  />
                ))}
              </div>
            )}
          </>
        ) : null}

        {activeTab === 'activity' && isAdmin ? <ActivityTab /> : null}
      </main>

      {pairOpen && devices !== null ? (
        <PairModal
          knownDeviceIds={knownDeviceIds}
          onClose={() => setPairOpen(false)}
          onPaired={handlePaired}
        />
      ) : null}

      {removeTarget ? (
        <ConfirmDialog
          title="Remove device?"
          message={
            <>
              Remove <strong>{removeTarget.name}</strong>? Its access token, frames, and pending
              input are deleted, and anyone using it will be disconnected. This can't be undone.
            </>
          }
          confirmLabel="Remove device"
          busyLabel="Removing…"
          busy={removing}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            if (removing) return;
            setRemoveTarget(null);
            setRemoveError(null);
          }}
        />
      ) : null}

      {accountOpen ? (
        <AccountModal user={user} onClose={() => setAccountOpen(false)} onSignOut={onSignOut} />
      ) : null}
    </div>
  );
}
