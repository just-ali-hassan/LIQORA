import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Lock, ShieldAlert, X, Zap } from 'lucide-react';
import type { TurboSoakGateProgress } from '@liqora/contracts';

export interface ArmTurboDraftSummary {
  readonly allowedSymbols: readonly string[];
  readonly allowedTimeframes: readonly string[];
  readonly minGrade: string;
  readonly maxOrdersPerDay: number;
  readonly maxConsecutiveLosses: number;
  readonly cooldownMinutes: number;
  readonly maxRiskPerTradePct: number;
  readonly maxDailyLossPct: number;
  readonly executionTarget: 'testnet' | 'live';
  readonly armTtlMs: number;
  readonly pinnedStrategyId: string;
  readonly pinnedStrategyVersion: number;
  readonly pinnedStrategyHash: string;
  readonly policyHash: string;
}

export interface ArmTurboConfirmModalProps {
  readonly open: boolean;
  readonly summary: ArmTurboDraftSummary | null;
  readonly soakGate: TurboSoakGateProgress | null;
  readonly liveTradingEnabled: boolean;
  readonly submitting: boolean;
  readonly errorMessage: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: (confirmationPhrase: string) => void;
}

export function formatDurationMs(ms: number): string {
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) {
    return `${mins}m`;
  }
  if (mins === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${mins}m`;
}

export function ArmTurboConfirmModal({
  open,
  summary,
  soakGate,
  liveTradingEnabled,
  submitting,
  errorMessage,
  onCancel,
  onConfirm,
}: ArmTurboConfirmModalProps) {
  // Safety invariant (`DESIGN.md §10`): Cancel button receives initial focus, never the arming button.
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [confirmationPhrase, setConfirmationPhrase] = useState<string>('');

  useEffect(() => {
    if (open) {
      setConfirmationPhrase('');
      cancelBtnRef.current?.focus();
    }
  }, [open]);

  if (!open || !summary) {
    return null;
  }

  const targetLabel =
    summary.executionTarget === 'testnet' ? 'TESTNET / SANDBOX' : 'PRODUCTION (GATED)';

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onConfirm(confirmationPhrase.trim());
  };

  return (
    <div
      className="fixed inset-0 z-60 flex items-center justify-center bg-bg-base/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="arm-turbo-modal-title"
      data-testid="arm-turbo-confirm-modal"
    >
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-[14px] border border-border-strong bg-bg-surface p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Zap className="h-5 w-5 shrink-0 text-accent-strong" aria-hidden="true" />
            <h2 id="arm-turbo-modal-title" className="text-base font-semibold text-text-primary">
              Confirm Arming Turbo Mode
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm text-text-secondary hover:bg-bg-overlay hover:text-text-primary"
            aria-label="Close Arm Turbo confirmation modal"
            data-testid="arm-turbo-close-btn"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span
            className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-elevated px-2.5 py-0.5 font-bold text-text-primary"
            data-testid="arm-turbo-target-badge"
          >
            Target: {targetLabel}
          </span>
          <span
            className="inline-flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2.5 py-0.5 font-semibold text-text-secondary"
            data-testid="arm-turbo-lock-badge"
          >
            <Lock className="h-3 w-3" aria-hidden="true" />
            <span>
              {liveTradingEnabled ? 'EXEC ARMED' : 'EXEC LOCKED · LIVE_TRADING_ENABLED=false'}
            </span>
          </span>
          <span
            className="tabular-nums rounded border border-border-subtle bg-bg-elevated px-2.5 py-0.5 font-semibold text-text-primary"
            data-testid="arm-turbo-ttl-badge"
          >
            Expiry TTL: {formatDurationMs(summary.armTtlMs)}
          </span>
        </div>

        {soakGate && !soakGate.eligible && (
          <div
            role="status"
            className="warn-striped-subtle mt-3 rounded-[8px] border border-warn p-2.5 text-xs"
            data-testid="arm-turbo-soak-warning"
          >
            <strong>SOAK GATE UNMET:</strong> Server requires &gt;= {soakGate.minSoakDaysRequired}d
            and &gt;= {soakGate.minApprovalTradesRequired} completed Approval Mode trades before
            arming is permitted.
          </div>
        )}

        <p className="mt-3 text-xs leading-relaxed text-text-secondary">
          Arming Turbo permits closed-candle autonomous order dispatch strictly inside the bounded
          policy below, subject to Risk Engine vetoes, Tilt Guardrails, and 1-tap Emergency Stop.
        </p>

        <dl className="mt-3 grid grid-cols-2 gap-2.5 rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
          <div>
            <dt className="text-text-secondary">Allowed Symbols</dt>
            <dd className="mt-0.5 font-semibold text-text-primary">
              {summary.allowedSymbols.join(', ')}
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Timeframes &amp; Min Grade</dt>
            <dd className="mt-0.5 font-semibold text-text-primary">
              {summary.allowedTimeframes.join(', ')} · Grade &gt;= {summary.minGrade}
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Daily Order / Loss Breakers</dt>
            <dd className="tabular-nums mt-0.5 font-semibold text-text-primary">
              Max {summary.maxOrdersPerDay}/day · {summary.maxConsecutiveLosses} consec. losses
            </dd>
          </div>
          <div>
            <dt className="text-text-secondary">Risk Caps &amp; Cooldown</dt>
            <dd className="tabular-nums mt-0.5 font-semibold text-text-primary">
              {summary.maxRiskPerTradePct}%/trade · {summary.maxDailyLossPct}%/day ·{' '}
              {summary.cooldownMinutes}m cooldown
            </dd>
          </div>
          <div className="col-span-2 border-t border-border-subtle pt-2">
            <dt className="text-text-secondary">
              Pinned Strategy ({summary.pinnedStrategyId} v{summary.pinnedStrategyVersion})
            </dt>
            <dd
              className="tabular-nums mt-0.5 break-all font-mono text-[11px] font-semibold text-text-primary"
              data-testid="arm-turbo-strategy-hash"
            >
              {summary.pinnedStrategyHash}
            </dd>
          </div>
          <div className="col-span-2 border-t border-border-subtle pt-2">
            <dt className="text-text-secondary">Canonical policyHash (SHA-256)</dt>
            <dd
              className="tabular-nums mt-0.5 break-all font-mono text-[11px] font-semibold text-text-primary"
              data-testid="arm-turbo-policy-hash"
            >
              {summary.policyHash}
            </dd>
          </div>
        </dl>

        <form onSubmit={handleSubmit} className="mt-3 space-y-3">
          <div>
            <label
              htmlFor="arm-turbo-phrase-input"
              className="block text-xs font-medium text-text-secondary"
            >
              Type <strong className="font-mono text-text-primary">TURBO</strong> to confirm
              automated execution arming
            </label>
            <input
              id="arm-turbo-phrase-input"
              type="text"
              value={confirmationPhrase}
              onChange={(e) => setConfirmationPhrase(e.target.value)}
              placeholder="TURBO"
              autoComplete="off"
              className="tabular-nums mt-1 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary placeholder:text-text-muted"
              data-testid="arm-turbo-phrase-input"
            />
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-bear-text"
              data-testid="arm-turbo-error"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              ref={cancelBtnRef}
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium text-text-primary hover:bg-bg-overlay disabled:opacity-60"
              data-testid="arm-turbo-cancel-btn"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-60"
              data-testid="arm-turbo-submit-btn"
            >
              {submitting ? 'Arming…' : 'Confirm & Arm Turbo'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
