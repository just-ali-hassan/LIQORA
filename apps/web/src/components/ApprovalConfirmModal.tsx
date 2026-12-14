import { useEffect, useRef } from 'react';
import { Lock, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ApprovalTicket } from '@liqora/contracts';

export interface ApprovalConfirmModalProps {
  readonly ticket: ApprovalTicket | null;
  readonly liveTradingEnabled: boolean;
  readonly nowUtcMs: number;
  readonly submitting: boolean;
  readonly errorMessage: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: (ticket: ApprovalTicket) => void;
}

export function ApprovalConfirmModal({
  ticket,
  liveTradingEnabled,
  nowUtcMs,
  submitting,
  errorMessage,
  onCancel,
  onConfirm,
}: ApprovalConfirmModalProps) {
  // Per DESIGN.md §10: execution-dispatch button never receives initial focus.
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (ticket) {
      cancelBtnRef.current?.focus();
    }
  }, [ticket]);

  if (!ticket) {
    return null;
  }

  const remainingSec = Math.max(0, Math.ceil((ticket.expiresAtUtc - nowUtcMs) / 1_000));
  const targetLabel =
    ticket.executionTarget === 'testnet' ? 'TESTNET / SANDBOX' : 'PRODUCTION (GATED)';

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-confirm-title"
      data-testid="approval-confirm-modal"
    >
      <div className="w-full max-w-lg rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 shrink-0 text-accent-strong" aria-hidden="true" />
            <h2 id="approval-confirm-title" className="text-base font-semibold text-text-primary">
              Confirm Execution Dispatch
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
            aria-label="Close approval confirmation modal"
            data-testid="approval-confirm-close-btn"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-elevated px-2.5 py-0.5 font-bold text-text-primary"
            data-testid="approval-confirm-target-badge"
          >
            <span>Target: {targetLabel}</span>
          </span>
          <span
            className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2.5 py-0.5 font-semibold text-text-secondary"
            data-testid="approval-confirm-lock-badge"
          >
            <Lock className="h-3 w-3" aria-hidden="true" />
            <span>
              {liveTradingEnabled ? 'EXEC ARMED' : 'EXEC LOCKED · LIVE_TRADING_ENABLED=false'}
            </span>
          </span>
          <span
            className={`tabular-nums rounded px-2 py-0.5 font-semibold ${
              remainingSec === 0
                ? 'bg-danger text-danger-on-fill'
                : 'border border-border-subtle bg-bg-elevated text-text-primary'
            }`}
            data-testid="approval-confirm-ttl"
          >
            {remainingSec === 0 ? 'TTL EXPIRED' : `TTL ${remainingSec}s`}
          </span>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-text-secondary">
          Review exact order parameters and canonical payload hash below. Confirming mints a
          single-use 30-second HMAC approval token on the backend and dispatches this order to{' '}
          <strong className="text-text-primary">{targetLabel}</strong>.
        </p>

        <dl className="mt-3 grid grid-cols-2 gap-2.5 rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
          <div>
            <dt className="text-text-secondary">Instrument &amp; Side</dt>
            <dd className="tabular-nums mt-0.5 font-bold text-text-primary">
              {ticket.symbol} · {ticket.side} ({ticket.orderType})
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Quantity &amp; Risk</dt>
            <dd className="tabular-nums mt-0.5 font-bold text-text-primary">
              {ticket.quantity} (${ticket.riskAmount} · {ticket.riskPercent.toFixed(2)}%)
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Entry Price</dt>
            <dd className="tabular-nums mt-0.5 font-semibold text-text-primary">
              {ticket.entryPrice}
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Stop Loss / Take Profit</dt>
            <dd className="tabular-nums mt-0.5 font-semibold text-text-primary">
              {ticket.stopLoss} / {ticket.takeProfit}
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">R:R Ratio</dt>
            <dd className="tabular-nums mt-0.5 font-semibold text-ok-text">
              {ticket.riskSnapshot.rrRatio.toFixed(2)} : 1
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Idempotency Key</dt>
            <dd
              className="tabular-nums mt-0.5 truncate font-semibold text-text-primary"
              title={ticket.idempotencyKey}
              data-testid="approval-confirm-idempotency"
            >
              {ticket.idempotencyKey}
            </dd>
          </div>
          <div className="col-span-2 border-t border-border-subtle pt-2">
            <dt className="text-text-secondary">Canonical approvalHash (SHA-256)</dt>
            <dd
              className="tabular-nums mt-0.5 break-all font-mono text-[11px] font-semibold text-text-primary"
              data-testid="approval-confirm-hash"
            >
              {ticket.approvalHash}
            </dd>
          </div>
        </dl>

        {errorMessage && (
          <div
            role="alert"
            className="mt-3 flex items-start gap-2 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-bear-text"
            data-testid="approval-confirm-error"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary hover:bg-bg-overlay disabled:opacity-60"
            data-testid="approval-confirm-cancel-btn"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(ticket)}
            disabled={submitting}
            className="min-h-[44px] rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
            data-testid="approval-confirm-submit-btn"
          >
            {submitting ? 'Dispatching…' : 'Confirm & Dispatch'}
          </button>
        </div>
      </div>
    </div>
  );
}
