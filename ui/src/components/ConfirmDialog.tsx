import type { ReactNode } from 'react';
import { IconAlertCircle } from './Icons';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Small confirmation dialog used for destructive actions. Focus starts on Cancel. */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  busyLabel = 'Working…',
  cancelLabel = 'Cancel',
  busy = false,
  error,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const handleClose = () => {
    if (!busy) onCancel();
  };

  return (
    <Modal title={title} onClose={handleClose} size="sm" initialFocusSelector="[data-confirm-cancel]">
      <div className="confirm-body">
        <p className="confirm-message">{message}</p>
        {error ? (
          <div className="banner banner-error" role="alert">
            <IconAlertCircle size={17} />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleClose}
            disabled={busy}
            data-confirm-cancel
          >
            {cancelLabel}
          </button>
          <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" />
                {busyLabel}
              </>
            ) : (
              confirmLabel
            )}
          </button>
        </div>
      </div>
    </Modal>
  );
}
