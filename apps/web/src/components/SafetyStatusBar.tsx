import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Lock,
  Moon,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
  Zap,
} from 'lucide-react';
import {
  useApprovalExecutionEnabled,
  useJournalAndAlertsEnabled,
  useTurboExecutionEnabled,
} from '../lib/feature-flags.js';
import {
  formatCompactProvenanceLabel,
  formatMobileFeedLabel,
  formatProvenanceLabel,
} from '../lib/provenance.js';
import { formatClockInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

export function SafetyStatusBar() {
  const {
    systemStatus,
    uiSettings,
    nowUtcMs,
    emergencyStopEngaged,
    activeFeedProvenance,
    wsConnected,
    backendError,
    triggerEmergencyStop,
    setDisarmDialogOpen,
    mobileStatusSheetOpen,
    setMobileStatusSheetOpen,
    unreadAlertsCount,
    pendingApprovalsCount,
    turboStatus,
    openTurboControls,
    setScreen,
  } = useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const approvalExecutionEnabled = useApprovalExecutionEnabled();
  const turboExecutionEnabled = useTurboExecutionEnabled();

  const mode = systemStatus?.mode ?? 'SIGNAL';
  const liveTradingEnabled = systemStatus?.liveTradingEnabled ?? false;
  const autoTradingGate = systemStatus?.autoTradingGate ?? false;
  const isExecutionArmed = liveTradingEnabled && autoTradingGate;
  const watchdogStatus = systemStatus?.watchdog.status ?? (backendError ? 'DEGRADED' : 'OK');
  const feedState = activeFeedProvenance.feedState;
  const isMock = activeFeedProvenance.isMock;
  const clockLabel = formatClockInTimezone(nowUtcMs, uiSettings.timezone);

  const modeText = `${mode} MODE`;
  const mobileModeText = mode === 'SIGNAL' ? 'SIG' : mode === 'APPROVAL' ? 'APR' : 'TRB';

  const feedLabel = feedState;
  const mobileFeedLabel = formatMobileFeedLabel(feedState);
  const sourceLabel = formatProvenanceLabel(activeFeedProvenance);
  const mobileSourceLabel = formatCompactProvenanceLabel(activeFeedProvenance);

  return (
    <header
      className="relative z-100 shrink-0 border-b border-border-subtle bg-bg-surface"
      data-testid="safety-status-bar"
    >
      {/* Desktop Status Bar (36px, >= 768px) */}
      <div className="hidden h-9 items-center justify-between gap-2 px-3 md:flex">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {/* 1. Mode Chip */}
          <span
            className="inline-flex items-center gap-1.5 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 font-semibold tracking-wide text-text-primary"
            data-testid="status-mode-chip"
          >
            <Activity className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{modeText}</span>
          </span>

          {/* 2. Feed Health Chip */}
          {feedState === 'HEALTHY' && (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-2 py-0.5 font-medium text-ok-text"
              data-testid="status-feed-chip"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{feedLabel}</span>
            </span>
          )}
          {feedState === 'MARKET_CLOSED' && (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 font-medium text-neutral-text"
              data-testid="status-feed-chip"
            >
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{feedLabel}</span>
            </span>
          )}
          {feedState === 'STALE' && (
            <span
              className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-semibold"
              data-testid="status-feed-chip"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{feedLabel}</span>
            </span>
          )}

          {/* 3. Source Provenance Badge */}
          {isMock ? (
            <span
              className="warn-striped-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 font-bold tracking-wide"
              data-testid="status-source-badge"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{sourceLabel}</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-ok/40 bg-bg-elevated px-2 py-0.5 font-semibold tracking-wide text-ok-text"
              data-testid="status-source-badge"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{sourceLabel}</span>
            </span>
          )}

          {/* 4. Execution Lock Chip */}
          {isExecutionArmed ? (
            <span
              className="inline-flex items-center gap-1 rounded-sm bg-danger px-2 py-0.5 font-semibold text-danger-on-fill"
              data-testid="status-lock-chip"
              aria-label="Execution armed"
            >
              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>EXEC ARMED</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-border-subtle bg-bg-elevated px-2 py-0.5 font-medium text-text-secondary"
              data-testid="status-lock-chip"
              aria-label="Execution locked"
              title="Real execution is hard-locked (LIVE_TRADING_ENABLED=false)"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>EXEC LOCKED</span>
            </span>
          )}

          {/* 5. Watchdog Chip */}
          <span
            className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-medium ${
              watchdogStatus === 'CRITICAL'
                ? 'border-danger bg-danger text-danger-on-fill font-semibold'
                : watchdogStatus === 'DEGRADED'
                  ? 'warn-striped-subtle font-semibold'
                  : 'border-border-subtle bg-bg-elevated text-ok-text'
            }`}
            data-testid="status-watchdog-chip"
          >
            {watchdogStatus === 'OK' ? (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>WD {watchdogStatus}</span>
          </span>

          {!wsConnected && (
            <span
              className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 text-text-secondary"
              title="WebSocket status stream disconnected or reconnecting"
            >
              <span>WS SYNC</span>
            </span>
          )}
        </div>

        {/* Right: Turbo Badge + Pending Approvals + Active Alerts + Timezone Clock + Emergency Stop */}
        <div className="flex shrink-0 items-center gap-2.5">
          {turboExecutionEnabled &&
            turboStatus &&
            (turboStatus.state.status === 'ARMED' ||
              turboStatus.state.status === 'AUTO_DISARMED') && (
              <button
                type="button"
                onClick={openTurboControls}
                data-testid="status-turbo-badge"
                title={
                  turboStatus.state.status === 'ARMED'
                    ? 'Turbo Execution ARMED on Testnet/Sandbox — click to inspect or disarm'
                    : `Turbo AUTO-DISARMED (${turboStatus.state.disarmReason ?? 'SAFETY'}) — click to review`
                }
                className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-bold ${
                  turboStatus.state.status === 'ARMED'
                    ? 'border-accent bg-accent-strong text-accent-on-fill hover:opacity-90'
                    : 'warn-striped-badge border-warn hover:opacity-90'
                }`}
              >
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {turboStatus.state.status === 'ARMED' ? 'TURBO ARMED' : `TURBO AUTO-DISARMED`}
                </span>
              </button>
            )}
          {approvalExecutionEnabled && pendingApprovalsCount > 0 && (
            <button
              type="button"
              onClick={() => setScreen('execution')}
              data-testid="header-approvals-indicator"
              className="relative inline-flex items-center gap-1 rounded-sm border border-warn bg-bg-elevated px-2 py-0.5 text-xs font-semibold text-warn-text hover:bg-bg-overlay"
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Approvals</span>
              <span
                data-testid="header-approvals-pending-badge"
                className="tabular-nums rounded-full bg-warn px-1.5 py-0.2 text-[10px] font-bold text-warn-on-fill"
              >
                {pendingApprovalsCount > 99 ? '99+' : pendingApprovalsCount}
              </span>
            </button>
          )}
          {journalAndAlertsEnabled && (
            <button
              type="button"
              onClick={() => setScreen('alerts')}
              data-testid="header-alerts-indicator"
              className="relative inline-flex items-center gap-1 rounded-sm border border-border-strong bg-bg-elevated px-2 py-0.5 text-xs font-medium text-text-primary hover:bg-bg-overlay"
            >
              <Bell className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              <span>Alerts</span>
              {unreadAlertsCount > 0 && (
                <span
                  data-testid="header-alerts-unread-badge"
                  className="tabular-nums rounded-full bg-danger px-1.5 py-0.2 text-[10px] font-bold text-danger-on-fill"
                >
                  {unreadAlertsCount > 99 ? '99+' : unreadAlertsCount}
                  <span className="sr-only"> unread</span>
                </span>
              )}
            </button>
          )}
          <span
            className="tabular-nums inline-flex items-center gap-1.5 text-xs font-medium text-text-primary"
            data-testid="status-clock"
          >
            <Clock className="h-3.5 w-3.5 text-text-secondary" aria-hidden="true" />
            <span>{clockLabel}</span>
          </span>

          {emergencyStopEngaged ? (
            <div className="flex items-center gap-1.5">
              <span
                className="estop-instant inline-flex items-center gap-1 rounded-sm bg-danger px-2.5 py-1 text-xs font-bold tracking-wide text-danger-on-fill"
                data-testid="estop-active-indicator"
              >
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                <span>E-STOP ACTIVE</span>
              </span>
              <button
                type="button"
                onClick={() => setDisarmDialogOpen(true)}
                className="rounded-sm border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-medium text-text-primary hover:bg-bg-overlay"
                data-testid="estop-disarm-trigger"
              >
                Disarm…
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                void triggerEmergencyStop();
              }}
              className="estop-instant inline-flex items-center gap-1.5 rounded-sm border border-danger bg-bg-elevated px-2.5 py-1 text-xs font-bold tracking-wide text-text-primary hover:bg-danger hover:text-danger-on-fill"
              data-testid="estop-button"
            >
              <ShieldAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
              <span>Emergency Stop</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Compact Bar (32px visual row, 44x44px hit target for STOP) */}
      <div className="flex h-11 items-center justify-between gap-1 px-2 md:hidden">
        <button
          type="button"
          onClick={() => setMobileStatusSheetOpen(true)}
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left text-[11px]"
          data-testid="mobile-status-summary-btn"
        >
          <span className="shrink-0 rounded-sm border border-border-strong bg-bg-elevated px-1.5 py-0.5 font-semibold text-text-primary">
            {mobileModeText}
            <span className="sr-only"> ({modeText})</span>
          </span>
          <span
            className={`shrink-0 rounded-sm px-1.5 py-0.5 font-semibold ${
              feedState === 'STALE'
                ? 'warn-striped-badge'
                : feedState === 'MARKET_CLOSED'
                  ? 'border border-border-strong bg-bg-elevated text-neutral-text'
                  : 'border border-ok/40 bg-bg-elevated text-ok-text'
            }`}
          >
            {mobileFeedLabel}
            <span className="sr-only"> ({feedState})</span>
          </span>
          {isMock ? (
            <span
              className="warn-striped-badge shrink-0 rounded-sm px-1.5 py-0.5 font-bold"
              data-testid="mobile-status-source-badge"
            >
              {mobileSourceLabel}
              <span className="sr-only"> DATA</span>
            </span>
          ) : (
            <span
              className="shrink-0 rounded-sm border border-ok/40 bg-bg-elevated px-1.5 py-0.5 font-semibold text-ok-text"
              data-testid="mobile-status-source-badge"
            >
              {mobileSourceLabel}
              <span className="sr-only"> PUBLIC</span>
            </span>
          )}
          <span className="shrink-0 rounded-sm border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-text-secondary">
            {isExecutionArmed ? 'ARMED' : 'LOCK'}
            <span className="sr-only"> ({isExecutionArmed ? 'EXEC ARMED' : 'EXEC LOCKED'})</span>
          </span>
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              watchdogStatus === 'CRITICAL'
                ? 'bg-danger'
                : watchdogStatus === 'DEGRADED'
                  ? 'bg-warn'
                  : 'bg-ok'
            }`}
          />
          <span className="sr-only">Watchdog {watchdogStatus}, open safety status details</span>
        </button>

        {journalAndAlertsEnabled && (
          <button
            type="button"
            onClick={() => setScreen('alerts')}
            data-testid="mobile-alerts-indicator"
            className="relative inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-sm border border-border-subtle bg-bg-elevated text-text-primary"
          >
            <Bell className="h-4 w-4 text-accent" aria-hidden="true" />
            <span className="sr-only">Alerts</span>
            {unreadAlertsCount > 0 && (
              <span
                data-testid="mobile-alerts-unread-badge"
                className="tabular-nums absolute top-1 right-1 rounded-full bg-danger px-1 text-[9px] font-bold text-danger-on-fill"
              >
                {unreadAlertsCount > 99 ? '99+' : unreadAlertsCount}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </button>
        )}

        {emergencyStopEngaged ? (
          <button
            type="button"
            onClick={() => setDisarmDialogOpen(true)}
            className="estop-instant inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-sm bg-danger px-2.5 text-[11px] font-bold text-danger-on-fill"
            aria-label="Emergency Stop active, tap to disarm"
            data-testid="mobile-estop-disarm-trigger"
          >
            DISARM
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              void triggerEmergencyStop();
            }}
            className="estop-instant inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-sm border border-danger bg-bg-elevated px-2.5 text-[11px] font-bold text-text-primary"
            aria-label="Trigger Emergency Stop"
            data-testid="mobile-estop-button"
          >
            STOP
          </button>
        )}
      </div>

      {/* Engaged Emergency Stop Persistent Banner */}
      {emergencyStopEngaged && (
        <div
          role="alert"
          aria-live="assertive"
          className="estop-instant flex flex-wrap items-center justify-between gap-2 bg-danger px-3 py-1.5 text-xs font-semibold text-danger-on-fill"
          data-testid="estop-banner"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>EMERGENCY STOP ACTIVE — new orders blocked</span>
          </div>
          <button
            type="button"
            onClick={() => setDisarmDialogOpen(true)}
            className="min-h-[44px] rounded-sm border border-danger-on-fill/50 bg-danger px-2.5 py-1 text-xs font-semibold text-danger-on-fill hover:opacity-90 md:min-h-[28px] md:py-0.5"
          >
            Disarm Emergency Stop
          </button>
        </div>
      )}

      {/* Mobile Full Status Detail Sheet */}
      {mobileStatusSheetOpen && (
        <div
          className="fixed inset-0 z-100 flex items-end bg-bg-base/80 md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="System Safety Status Details"
        >
          <div className="w-full rounded-t-[14px] border-t border-border-strong bg-bg-surface p-4 text-sm shadow-lg">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-text-primary">System Safety Status</h2>
              <button
                type="button"
                onClick={() => setMobileStatusSheetOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-sm border border-border-subtle text-text-secondary"
                aria-label="Close safety status sheet"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <dl className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Operating Mode</dt>
                <dd className="mt-1 font-semibold text-text-primary">{modeText}</dd>
              </div>
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Data Provenance</dt>
                <dd className={`mt-1 font-semibold ${isMock ? 'text-warn-text' : 'text-ok-text'}`}>
                  {sourceLabel}
                </dd>
              </div>
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Feed State</dt>
                <dd className="mt-1 font-semibold text-text-primary">{feedState}</dd>
              </div>
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Watchdog</dt>
                <dd className="mt-1 font-semibold text-text-primary">{watchdogStatus}</dd>
              </div>
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Execution Gate</dt>
                <dd className="mt-1 font-semibold text-text-primary">
                  {isExecutionArmed ? 'EXEC ARMED' : 'EXEC LOCKED'}
                </dd>
              </div>
              <div className="rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                <dt className="text-text-secondary">Display Clock</dt>
                <dd className="tabular-nums mt-1 font-semibold text-text-primary">{clockLabel}</dd>
              </div>
              {turboExecutionEnabled && turboStatus && (
                <div className="col-span-2 rounded-md border border-border-subtle bg-bg-elevated p-2.5">
                  <dt className="text-text-secondary">Turbo Execution</dt>
                  <dd className="mt-1 flex items-center justify-between gap-2 font-semibold text-text-primary">
                    <span data-testid="mobile-sheet-turbo-status">{turboStatus.state.status}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileStatusSheetOpen(false);
                        openTurboControls();
                      }}
                      className="inline-flex min-h-[44px] items-center rounded border border-border-strong bg-bg-surface px-3 py-1 text-[11px] font-semibold text-accent-strong"
                    >
                      Open Turbo
                    </button>
                  </dd>
                </div>
              )}
            </dl>
          </div>
        </div>
      )}
    </header>
  );
}
