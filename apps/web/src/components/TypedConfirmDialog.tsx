import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import { ApiClientError } from '../lib/api.js';
import { useAppState } from '../state/AppStateContext.js';

export function TypedConfirmDialog() {
  const { disarmDialogOpen, setDisarmDialogOpen, submitDisarm } = useAppState();
  const [phrase, setPhrase] = useState('');
  const [reason, setReason] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Per DESIGN.md §10: safety-reducing confirm button never receives initial focus.
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (disarmDialogOpen) {
      setPhrase('');
      setReason('');
      setErrorMessage(null);
      setSubmitting(false);
      cancelButtonRef.current?.focus();
    }
  }, [disarmDialogOpen]);

  if (!disarmDialogOpen) {
    return null;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);
    try {
      await submitDisarm(phrase.trim(), reason.trim());
    } catch (error) {
      if (error instanceof ApiClientError || error instanceof Error) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage('Failed to disarm Emergency Stop.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="disarm-dialog-title"
      data-testid="disarm-dialog"
    >
      <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
            <h2 id="disarm-dialog-title" className="text-base font-semibold text-text-primary">
              Disarm Emergency Stop
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setDisarmDialogOpen(false)}
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
            aria-label="Close disarm dialog"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-2 text-sm text-text-secondary">
          Reducing safety requires explicit confirmation. Type{' '}
          <code className="tabular-nums rounded bg-bg-overlay px-1.5 py-0.5 font-semibold text-text-primary">
            DISARM
          </code>{' '}
          and provide a short audit reason.
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div>
            <label
              htmlFor="disarm-phrase-input"
              className="block text-xs font-medium text-text-secondary"
            >
              Confirmation Phrase (exact: DISARM)
            </label>
            <input
              id="disarm-phrase-input"
              type="text"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              placeholder="DISARM"
              autoComplete="off"
              className="tabular-nums mt-1 w-full rounded-[6px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary placeholder:text-text-muted"
              data-testid="disarm-phrase-input"
            />
          </div>

          <div>
            <label
              htmlFor="disarm-reason-input"
              className="block text-xs font-medium text-text-secondary"
            >
              Audit Reason (min 3 characters)
            </label>
            <input
              id="disarm-reason-input"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Verified feed and position state"
              className="mt-1 w-full rounded-[6px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary placeholder:text-text-muted"
              data-testid="disarm-reason-input"
            />
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-[6px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-text-primary"
              data-testid="disarm-error-message"
            >
              {errorMessage}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              ref={cancelButtonRef}
              type="button"
              onClick={() => setDisarmDialogOpen(false)}
              className="min-h-[40px] rounded-[6px] border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary hover:bg-bg-overlay"
              data-testid="disarm-cancel-btn"
            >
              Keep E-Stop Engaged
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[40px] rounded-[6px] bg-danger px-4 py-2 text-sm font-semibold text-danger-on-fill hover:opacity-90 disabled:opacity-60"
              data-testid="disarm-submit-btn"
            >
              {submitting ? 'Disarming…' : 'Confirm Disarm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
