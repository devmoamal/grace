import { useEffect, useRef, useState } from 'react';
import { ApiError, api, type Device } from '../lib/api';
import { formatOs, formatRelativeTime } from '../lib/format';
import { IconArrowRight, IconMonitorOff, IconTrash } from './Icons';

interface DeviceCardProps {
  device: Device;
  onConnect: (device: Device) => void;
  onRemove: (device: Device) => void;
}

const THUMBNAIL_INTERVAL_MS = 1500;

/**
 * Small live preview for a device card. Polls the frame endpoint at most once
 * every 1.5s, only while the device is online, never overlapping requests, and
 * pauses while the tab is hidden. Object URLs are revoked as frames are replaced.
 *
 * `deviceSeq` comes from the 3s device-list poll. If it drops below the last
 * frame sequence we fetched, the server's frame counter was reset (for example
 * after a server restart), so the next request starts again from `after=0`.
 */
function useThumbnail(deviceId: string, online: boolean, deviceSeq: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const seqRef = useRef(0);

  // Revoke the previous object URL after the new one has been committed.
  useEffect(() => {
    if (!url) return;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [url]);

  // The device list is authoritative when the server restarted and seq went backwards.
  useEffect(() => {
    if (Number.isFinite(deviceSeq) && deviceSeq < seqRef.current) {
      seqRef.current = 0;
    }
  }, [deviceSeq]);

  useEffect(() => {
    if (!online) {
      setUrl(null);
      return;
    }

    let cancelled = false;
    let stopped = false;
    let timer: number | null = null;
    // Fetch the newest available frame when polling starts or resumes.
    seqRef.current = 0;
    const controller = new AbortController();

    const tick = async () => {
      if (cancelled || stopped) return;
      if (document.hidden) {
        timer = window.setTimeout(() => void tick(), THUMBNAIL_INTERVAL_MS);
        return;
      }
      try {
        const result = await api.fetchFrame(deviceId, seqRef.current, controller.signal);
        if (cancelled) return;
        if (result.kind === 'frame') {
          seqRef.current = result.seq;
          setUrl(URL.createObjectURL(result.blob));
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
          stopped = true;
          return;
        }
      }
      if (!cancelled && !stopped) {
        timer = window.setTimeout(() => void tick(), THUMBNAIL_INTERVAL_MS);
      }
    };

    void tick();

    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [deviceId, online]);

  return url;
}

export function DeviceCard({ device, onConnect, onRemove }: DeviceCardProps) {
  const thumbnail = useThumbnail(device.id, device.online, device.seq);
  const osLabel = formatOs(device.os);
  const lastSeen = formatRelativeTime(device.lastSeen);

  return (
    <article className="device-card" aria-label={device.name}>
      <div className={`device-preview ${device.online ? 'is-online' : 'is-offline'}`}>
        {device.online ? (
          thumbnail ? (
            <img
              className="device-thumb"
              src={thumbnail}
              alt={`Live preview of ${device.name}`}
              draggable={false}
            />
          ) : (
            <div className="device-preview-placeholder">
              <span className="pulse-dot" aria-hidden="true" />
              <span>Waiting for the first frame…</span>
            </div>
          )
        ) : (
          <div className="device-preview-placeholder">
            <IconMonitorOff size={26} />
            <span>No live preview while offline</span>
          </div>
        )}
        <span className={`status-chip ${device.online ? 'is-online' : 'is-offline'}`}>
          <span className="status-dot" aria-hidden="true" />
          {device.online ? 'Online' : 'Offline'}
        </span>
      </div>

      <div className="device-body">
        <div className="device-heading">
          <h3 className="device-name" title={device.name}>
            {device.name}
          </h3>
          <p className="device-meta">
            <span>{osLabel}</span>
            <span className="meta-sep" aria-hidden="true">
              ·
            </span>
            <span>Last seen {lastSeen}</span>
          </p>
        </div>

        <div className="device-actions">
          {device.online ? (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onConnect(device)}
            >
              Connect
              <IconArrowRight size={15} />
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled
              title="This device is offline"
            >
              <IconMonitorOff size={15} />
              Offline
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger-ghost btn-sm"
            onClick={() => onRemove(device)}
            aria-label={`Remove ${device.name}`}
          >
            <IconTrash size={15} />
            Remove
          </button>
        </div>
      </div>
    </article>
  );
}
