import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage, type AuditEvent } from '../lib/api';
import { formatDateTime, pluralize } from '../lib/format';
import { IconActivity, IconAlertCircle, IconRefreshCw } from './Icons';

// ---------------------------------------------------------------------------
// Activity tab (admin): recent audit events
// ---------------------------------------------------------------------------

export function ActivityTab() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest request may update state, so overlapping refreshes can
  // never overwrite a newer response with stale data.
  const loadSeqRef = useRef(0);

  const loadEvents = useCallback(async (mode: 'initial' | 'refresh') => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    if (mode === 'initial') setLoading(true);
    else setRefreshing(true);
    try {
      const result = await api.listAudit(100);
      if (seq !== loadSeqRef.current) return; // superseded by a newer request
      setEvents(result.events);
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      if (err instanceof ApiError && err.status === 401) return; // global logout
      setError(errorMessage(err));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadEvents('initial');
  }, [loadEvents]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Activity</h1>
          <p className="page-sub">
            The most recent security and device events on this server, newest first.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void loadEvents('refresh')}
          disabled={refreshing || loading}
        >
          <IconRefreshCw size={16} className={refreshing ? 'spin' : undefined} />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <section className="panel table-card" aria-labelledby="activity-list-heading">
        <div className="table-head">
          <div>
            <h2 id="activity-list-heading">Recent events</h2>
            <p className="table-head-sub">
              {events
                ? pluralize(events.length, 'event')
                : loading
                  ? 'Loading…'
                  : 'Audit log'}
            </p>
          </div>
        </div>

        {loading && events === null ? (
          <div className="table-state" role="status">
            <span className="spinner spinner-lg" aria-hidden="true" />
            <span>Loading activity…</span>
          </div>
        ) : error && events === null ? (
          <div className="table-state">
            <div className="banner banner-error" role="alert">
              <IconAlertCircle size={17} />
              <span>{error}</span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void loadEvents('initial')}
            >
              Try again
            </button>
          </div>
        ) : events && events.length === 0 ? (
          <div className="empty-panel">
            <div className="empty-icon" aria-hidden="true">
              <IconActivity size={22} />
            </div>
            <h3>No activity yet</h3>
            <p>Sign-ins, device pairings, and administrative actions will appear here.</p>
          </div>
        ) : events ? (
          <>
            {error ? (
              <div className="table-inline-banner">
                <div className="banner banner-error" role="alert">
                  <IconAlertCircle size={17} />
                  <span>{error}</span>
                </div>
              </div>
            ) : null}
            <div className="table-scroll">
              <table className="data-table data-table-audit">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">User</th>
                    <th scope="col">Action</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event, index) => (
                    <tr key={`${event.at}-${event.username}-${event.action}-${index}`}>
                      <td data-label="Time" className="cell-nowrap">
                        {formatDateTime(event.at)}
                      </td>
                      <td data-label="User" className="cell-user">
                        {event.username || 'system'}
                      </td>
                      <td data-label="Action">
                        <code className="action-pill">{event.action}</code>
                      </td>
                      <td data-label="Detail" className="cell-detail">
                        {event.detail ? event.detail : <span className="cell-empty">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}
