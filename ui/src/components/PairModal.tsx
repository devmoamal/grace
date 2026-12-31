import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage, type Device, type PairingResponse } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { epochToMillis, formatCountdown } from '../lib/format';
import { findNewDevice } from '../lib/pairing';
import {
  AGENT_ADDRESS_EXAMPLE,
  agentAddressWarning,
  buildAgentPairCommand,
  getOriginHint,
  initialAgentServerAddress,
  normalizeAgentServerAddress,
  validateAgentServerAddress,
} from '../lib/serverAddress';
import {
  IconAlertCircle,
  IconCheck,
  IconClock,
  IconCopy,
  IconRefreshCw,
} from './Icons';
import { Modal } from './Modal';
import { useToast } from './Toast';

interface PairModalProps {
  /**
   * Device ids that already existed when the dialog opened. Dashboard only
   * mounts the dialog once its device list has loaded, so `[]` accurately
   * means "no devices existed yet".
   */
  knownDeviceIds: string[];
  onClose: () => void;
  onPaired: (device: Device) => void;
}

const POLL_INTERVAL_MS = 1000;
const FIRST_POLL_DELAY_MS = 400;
const EXPIRY_URGENT_MS = 60_000;

function readLocation(): { protocol: string; host: string; hostname: string } {
  if (typeof window === 'undefined') return { protocol: '', host: '', hostname: '' };
  return {
    protocol: window.location.protocol,
    host: window.location.host,
    hostname: window.location.hostname,
  };
}

export function PairModal({ knownDeviceIds, onClose, onPaired }: PairModalProps) {
  const { notify } = useToast();
  const [pairing, setPairing] = useState<PairingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<'code' | 'command' | null>(null);
  const [originHint] = useState(() => {
    const location = readLocation();
    return getOriginHint(location.protocol, location.hostname);
  });
  const [serverAddress, setServerAddress] = useState(() => {
    const location = readLocation();
    return initialAgentServerAddress(location.protocol, location.host);
  });

  // Refs keep the pairing request StrictMode-safe (no duplicate codes on double-mount)
  // and ignore late responses after the dialog has closed.
  const aliveRef = useRef(true);
  const startedRef = useRef(false);
  const requestIdRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);
  const onPairedRef = useRef(onPaired);
  const initialKnownIdsRef = useRef(knownDeviceIds);

  useEffect(() => {
    onPairedRef.current = onPaired;
  }, [onPaired]);

  const createPairing = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);
    setError(null);
    setCopied(null);
    try {
      const result = await api.createPairing();
      if (!aliveRef.current || requestId !== requestIdRef.current) return;
      setPairing(result);
      setNow(Date.now());
    } catch (err) {
      if (!aliveRef.current || requestId !== requestIdRef.current) return;
      if (err instanceof ApiError && err.status === 401) return; // global logout handles it
      setError(errorMessage(err));
    } finally {
      if (aliveRef.current && requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    if (!startedRef.current) {
      startedRef.current = true;
      void createPairing();
    }
    return () => {
      aliveRef.current = false;
    };
  }, [createPairing]);

  // Tick the countdown twice a second so the displayed second is always fresh.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  // Poll the device list while the dialog is open. The baseline is the exact
  // set of device ids present when the dialog opened (possibly empty), so a
  // device that pairs before the very first poll is still detected.
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const baseline = new Set(initialKnownIdsRef.current);

    const poll = async () => {
      try {
        const { devices } = await api.listDevices();
        if (cancelled) return;
        const fresh = findNewDevice(baseline, devices);
        if (fresh) {
          cancelled = true;
          onPairedRef.current(fresh);
          return;
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) return; // stop; App logs out
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };

    timer = window.setTimeout(() => void poll(), FIRST_POLL_DELAY_MS);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const expiresMs = pairing ? epochToMillis(pairing.expiresAt) : 0;
  const hasExpiry = expiresMs > 0;
  const remainingMs = hasExpiry ? expiresMs - now : 0;
  const expired = pairing !== null && hasExpiry && remainingMs <= 0;
  const urgent = !expired && hasExpiry && remainingMs <= EXPIRY_URGENT_MS;

  const addressWarning = agentAddressWarning(originHint);
  const addressError = validateAgentServerAddress(serverAddress);
  const commandAddress = normalizeAgentServerAddress(serverAddress) || '<server-address>';
  const command = pairing ? buildAgentPairCommand(serverAddress, pairing.code) : '';

  const clearCopied = () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopied(null);
  };

  const handleAddressChange = (value: string) => {
    setServerAddress(value);
    clearCopied();
  };

  const handleCopy = async (kind: 'code' | 'command', text: string) => {
    if (kind === 'command' && addressError) return;
    const ok = await copyText(text);
    if (!ok) {
      notify('Could not copy automatically. Select the text and copy it manually.', 'error');
      return;
    }
    setCopied(kind);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(null);
    }, 2000);
  };

  return (
    <Modal
      title="Pair device"
      subtitle="Add a computer to Grace with a one-time code."
      onClose={onClose}
      size="lg"
    >
      {pairing ? (
        <>
          {error ? (
            <div className="banner banner-error pair-banner" role="alert">
              <IconAlertCircle size={17} />
              <span>{error}</span>
            </div>
          ) : null}

          <div className={`pair-code-panel ${expired ? 'is-expired' : ''}`}>
            <span className="pair-code-label">One-time pairing code</span>
            <code className={`pair-code ${expired ? 'is-expired' : ''}`}>{pairing.code}</code>

            {hasExpiry ? (
              <div
                className={`pair-expiry ${expired ? 'is-expired' : urgent ? 'is-urgent' : ''}`}
                aria-live="off"
              >
                {expired ? (
                  <>
                    <IconClock size={15} />
                    <span>Code expired</span>
                  </>
                ) : (
                  <>
                    <IconClock size={15} />
                    <span>
                      Expires in <strong className="mono">{formatCountdown(remainingMs)}</strong>
                    </span>
                  </>
                )}
              </div>
            ) : null}

            <div className="pair-code-actions">
              {expired ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void createPairing()}
                  disabled={loading}
                >
                  {loading ? (
                    <>
                      <span className="spinner" aria-hidden="true" />
                      Generating…
                    </>
                  ) : (
                    <>
                      <IconRefreshCw size={15} />
                      Generate new code
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleCopy('code', pairing.code)}
                  disabled={loading}
                >
                  {copied === 'code' ? (
                    <>
                      <IconCheck size={15} />
                      Copied
                    </>
                  ) : (
                    <>
                      <IconCopy size={15} />
                      Copy code
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {expired ? (
            <p className="pair-expired-note" role="status">
              Pairing codes work once and last 5 minutes. Generate a new code to keep pairing.
            </p>
          ) : null}

          {addressWarning ? (
            <div className="banner banner-warn pair-warning" role="note">
              <IconAlertCircle size={17} />
              <span>{addressWarning}</span>
            </div>
          ) : null}

          <ol className="pair-steps">
            <li>
              <div className="step-title">Run this command on the computer you want to share</div>
              <div className="field pair-address-field">
                <label className="field-label" htmlFor="pair-server-address">
                  Agent server address
                </label>
                <input
                  id="pair-server-address"
                  name="agent-server-address"
                  className={`input input-address ${addressError ? 'is-invalid' : ''}`}
                  type="text"
                  inputMode="url"
                  value={serverAddress}
                  onChange={(event) => handleAddressChange(event.target.value)}
                  placeholder={AGENT_ADDRESS_EXAMPLE}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={addressError ? true : undefined}
                  aria-describedby={
                    addressError ? 'pair-server-address-error' : 'pair-server-address-hint'
                  }
                />
                {addressError ? (
                  <p className="field-error" id="pair-server-address-error">
                    {addressError}
                  </p>
                ) : (
                  <p className="field-hint" id="pair-server-address-hint">
                    The address other computers use to reach this server. The agent connects over
                    plain HTTP.
                  </p>
                )}
              </div>
              <p className="step-text">
                Works on Linux, macOS, and Windows. Open a terminal (or PowerShell) and run:
              </p>
              <div className="command-block">
                <code>
                  <span className="cmd-token">grace-agent pair</span>{' '}
                  <span className="cmd-token">--server</span> {commandAddress}{' '}
                  <span className="cmd-token">--code</span>{' '}
                  <span className="cmd-token">{pairing.code}</span>
                </code>
                <button
                  type="button"
                  className="command-copy"
                  onClick={() => void handleCopy('command', command)}
                  disabled={addressError !== null}
                  aria-label="Copy pairing command"
                  title={addressError ?? 'Copy pairing command'}
                >
                  {copied === 'command' ? <IconCheck size={15} /> : <IconCopy size={15} />}
                  <span>{copied === 'command' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </li>
            <li>
              <div className="step-title">Keep the agent window open</div>
              <p className="step-text">
                The agent connects out to this Grace server automatically, so there are no ports to
                forward. Leave it running while you use the device.
              </p>
            </li>
            <li>
              <div className="step-title">Wait for the device to appear</div>
              <p className="step-text">
                As soon as the computer pairs, this dialog closes on its own and the device shows up
                in your list.
              </p>
            </li>
          </ol>

          {!expired ? (
            <div className="pair-waiting" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Waiting for the device to pair — this dialog closes automatically.</span>
            </div>
          ) : null}
        </>
      ) : loading ? (
        <div className="pair-loading" role="status">
          <span className="spinner spinner-lg" aria-hidden="true" />
          <span>Generating a one-time pairing code…</span>
        </div>
      ) : (
        <div className="pair-error">
          <div className="banner banner-error" role="alert">
            <IconAlertCircle size={17} />
            <span>{error ?? 'Could not create a pairing code.'}</span>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void createPairing()}>
            Try again
          </button>
        </div>
      )}
    </Modal>
  );
}
