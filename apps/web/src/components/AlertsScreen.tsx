import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Check,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  CreateAlertRuleRequestSchema,
  type AlertEvent,
  type AlertEventType,
  type AlertMinGrade,
  type AlertRule,
  type AlertSeverity,
  type TestAlertResponse,
} from '@liqora/contracts';
import { guardScreenRoute, parseScreenFromHash } from '../lib/screens.js';
import { formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';
import { formatApiValidationError } from '../state/useJournalAlertsState.js';

const EVENT_TYPES: readonly AlertEventType[] = [
  'SETUP_DETECTED',
  'APPROVAL_WAITING',
  'ORDER_FILLED',
  'ORDER_REJECTED',
  'FEED_STALE',
  'WATCHDOG_CRITICAL',
  'EMERGENCY_STOP_ENGAGED',
  'TILT_LOCK_ENGAGED',
];

const SEVERITIES: readonly AlertSeverity[] = ['INFO', 'WARNING', 'CRITICAL'];
const MIN_GRADES: readonly AlertMinGrade[] = ['A+', 'A', 'B'];

type AlertFeedTab = 'all' | 'active' | 'acknowledged' | 'dismissed';

export function AlertsScreen() {
  const {
    uiSettings,
    isOffline,
    journalAndAlertsEnabled,
    alerts,
    dismissedAlerts,
    unreadAlertsCount,
    alertsLoading,
    alertsError,
    alertsUsingCachedFallback,
    alertRules,
    alertRulesLoading,
    alertRulesError,
    alertRuleSubmitting,
    alertMutatingIds,
    telegramStatus,
    refreshAlertsState,
    acknowledgeAlertAction,
    dismissAlertAction,
    createAlertRuleAction,
    toggleAlertRuleAction,
    deleteAlertRuleAction,
    dispatchTestAlertAction,
    setScreen,
    pushToast,
  } = useAppState();

  const [feedTab, setFeedTab] = useState<AlertFeedTab>('all');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | AlertSeverity>('ALL');
  const [actionError, setActionError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestAlertResponse | null>(null);

  // Rule creation form state
  const [ruleName, setRuleName] = useState<string>('');
  const [ruleEventType, setRuleEventType] = useState<AlertEventType>('SETUP_DETECTED');
  const [ruleMinGrade, setRuleMinGrade] = useState<'' | AlertMinGrade>('A');
  const [ruleSymbols, setRuleSymbols] = useState<string>('BTCUSDT');
  const [ruleCooldownMs, setRuleCooldownMs] = useState<string>('60000');
  const [chInAppToast, setChInAppToast] = useState<boolean>(true);
  const [chAudioChime, setChAudioChime] = useState<boolean>(true);
  const [chBrowser, setChBrowser] = useState<boolean>(false);
  const [chTelegram, setChTelegram] = useState<boolean>(false);
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);
  const ruleSubmitLockRef = useRef(false);

  const displayedAlerts = useMemo<readonly AlertEvent[]>(() => {
    const source =
      feedTab === 'dismissed'
        ? dismissedAlerts
        : feedTab === 'active'
          ? alerts.filter((a) => !a.acknowledged)
          : feedTab === 'acknowledged'
            ? alerts.filter((a) => a.acknowledged)
            : alerts;

    if (severityFilter === 'ALL') {
      return source;
    }
    return source.filter((a) => a.severity === severityFilter);
  }, [alerts, dismissedAlerts, feedTab, severityFilter]);

  const handleAcknowledge = async (id: string) => {
    if (isOffline || alertMutatingIds[id]) {
      return;
    }
    setActionError(null);
    try {
      await acknowledgeAlertAction(id);
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to acknowledge alert.'));
    }
  };

  const handleDismiss = async (id: string) => {
    if (isOffline || alertMutatingIds[id]) {
      return;
    }
    setActionError(null);
    try {
      await dismissAlertAction(id);
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to dismiss alert.'));
    }
  };

  const handleToggleRule = async (rule: AlertRule) => {
    if (isOffline || alertMutatingIds[rule.id]) {
      return;
    }
    setActionError(null);
    try {
      await toggleAlertRuleAction(rule);
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to update alert rule.'));
    }
  };

  const handleDeleteRule = async (id: string) => {
    if (isOffline || alertMutatingIds[id]) {
      return;
    }
    setActionError(null);
    try {
      await deleteAlertRuleAction(id);
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to delete alert rule.'));
    }
  };

  const handleDispatchTest = async () => {
    if (isOffline || alertMutatingIds['test-alert']) {
      return;
    }
    setActionError(null);
    try {
      const res = await dispatchTestAlertAction({ severity: 'INFO' });
      setTestResult(res);
      if (res.dispatched) {
        pushToast('info', 'Test alert dispatched to local feed.');
      } else {
        pushToast('warn', res.skipReason ?? 'Test alert was skipped by active rules.');
      }
    } catch (err) {
      setActionError(formatApiValidationError(err, 'Failed to dispatch test alert.'));
    }
  };

  const handleCreateRule = async (event: FormEvent) => {
    event.preventDefault();
    if (ruleSubmitLockRef.current || alertRuleSubmitting || isOffline) {
      return;
    }
    setRuleFormError(null);

    const parsedCooldown = Number(ruleCooldownMs);
    const symbols = ruleSymbols
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s.length > 0);

    const candidate = {
      name: ruleName.trim(),
      eventType: ruleEventType,
      isEnabled: true,
      minGrade: ruleMinGrade === '' ? null : ruleMinGrade,
      symbols,
      channels: {
        inAppToast: chInAppToast,
        audioChime: chAudioChime,
        browserNotification: chBrowser,
        telegram: chTelegram,
      },
      cooldownMs: Number.isFinite(parsedCooldown) ? parsedCooldown : -1,
    };

    const parsed = CreateAlertRuleRequestSchema.safeParse(candidate);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const path = firstIssue?.path.join('.') || 'rule';
      setRuleFormError(`${path}: ${firstIssue?.message ?? 'Invalid alert rule payload.'}`);
      return;
    }

    ruleSubmitLockRef.current = true;
    try {
      await createAlertRuleAction(parsed.data);
      setRuleName('');
    } catch (err) {
      setRuleFormError(formatApiValidationError(err, 'Failed to create alert rule.'));
    } finally {
      ruleSubmitLockRef.current = false;
    }
  };

  return (
    <section
      className="flex flex-1 flex-col overflow-y-auto bg-bg-base p-4 md:p-6"
      aria-labelledby="alerts-heading"
      data-testid="alerts-screen"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Bell className="h-5 w-5 text-accent" aria-hidden="true" />
              <h1 id="alerts-heading" className="text-xl font-semibold text-text-primary">
                Alerts &amp; Notification Rules
              </h1>
              <span className="rounded-full border border-border-strong bg-bg-surface px-2.5 py-0.5 text-xs font-semibold text-accent-strong">
                Phase 7
              </span>
              <span
                className="tabular-nums rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-text-primary"
                data-testid="alerts-unread-summary"
              >
                {unreadAlertsCount} Unread
              </span>
            </div>
            <p className="mt-1 text-xs text-text-secondary">
              Local alert history, quick acknowledge/dismiss controls, and scrubbed outbound
              Telegram rule routing.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {telegramStatus && (
              <span
                data-testid="alerts-telegram-status"
                className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                  telegramStatus.configured && telegramStatus.enabled
                    ? 'border-ok/40 bg-bg-surface text-ok-text'
                    : 'border-border-strong bg-bg-surface text-text-secondary'
                }`}
              >
                Telegram: {telegramStatus.configured ? 'Configured' : 'Unconfigured'} (
                {telegramStatus.enabled ? 'Enabled' : 'Disabled'}) ·{' '}
                {telegramStatus.permissionScope}
              </span>
            )}

            <button
              type="button"
              onClick={() => {
                void handleDispatchTest();
              }}
              disabled={isOffline || Boolean(alertMutatingIds['test-alert'])}
              data-testid="alerts-test-btn"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-elevated disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Send Test Alert</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void refreshAlertsState();
              }}
              disabled={alertsLoading || isOffline}
              data-testid="alerts-refresh-btn"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-elevated disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${alertsLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Offline / PWA Read-Only Fallback Banner */}
        {(isOffline || alertsUsingCachedFallback) && (
          <div
            role="status"
            data-testid="alerts-offline-banner"
            className="warn-striped-subtle flex items-center gap-2 rounded-[10px] border px-3.5 py-2.5 text-xs font-medium"
          >
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {isOffline
                ? 'Offline / Read-Only Fallback — showing cached alerts and rules. Acknowledge, dismiss, and rule updates are disabled until connection returns.'
                : 'Showing cached alerts and rules (read-only fallback while backend is unreachable).'}
            </span>
          </div>
        )}

        {testResult && (
          <div
            role="status"
            data-testid="alerts-test-result"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-strong bg-bg-surface px-3.5 py-2 text-xs text-text-primary"
          >
            <span>
              Test Alert:{' '}
              <strong>{testResult.dispatched ? 'Dispatched to local feed' : 'Skipped'}</strong>
              {testResult.telegramDelivery
                ? ` · Telegram delivery: ${testResult.telegramDelivery.status}`
                : testResult.skipReason
                  ? ` · ${testResult.skipReason}`
                  : ''}
            </span>
            <button
              type="button"
              onClick={() => setTestResult(null)}
              aria-label="Dismiss test alert result"
              className="rounded p-1 text-text-secondary hover:bg-bg-elevated"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            data-testid="alerts-action-error"
            className="flex items-center justify-between gap-2 rounded-[10px] border border-danger bg-bg-surface px-3.5 py-2 text-xs text-bear-text"
          >
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="rounded p-1 hover:bg-bg-elevated"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left: Alert Feed */}
          <div className="space-y-3 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border-subtle bg-bg-surface p-2.5">
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="Alert feed filter">
                {(
                  [
                    { id: 'all', label: `All (${alerts.length})` },
                    { id: 'active', label: `Unread (${unreadAlertsCount})` },
                    {
                      id: 'acknowledged',
                      label: `Acknowledged (${alerts.filter((a) => a.acknowledged).length})`,
                    },
                    { id: 'dismissed', label: `Dismissed (${dismissedAlerts.length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={feedTab === tab.id}
                    onClick={() => setFeedTab(tab.id)}
                    data-testid={`alerts-tab-${tab.id}`}
                    className={`min-h-[34px] rounded-[6px] px-2.5 py-1 text-xs font-semibold ${
                      feedTab === tab.id
                        ? 'bg-accent-strong text-accent-on-fill'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <select
                aria-label="Filter alerts by severity"
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value as 'ALL' | AlertSeverity)}
                data-testid="alerts-severity-filter"
                className="min-h-[34px] rounded-[6px] border border-border-strong bg-bg-base px-2 text-xs text-text-primary"
              >
                <option value="ALL">All Severities</option>
                {SEVERITIES.map((sev) => (
                  <option key={sev} value={sev}>
                    {sev}
                  </option>
                ))}
              </select>
            </div>

            {alertsError && (
              <div
                role="alert"
                data-testid="alerts-error-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-danger bg-bg-surface px-3.5 py-2.5 text-xs text-bear-text"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{alertsError}</span>
                </div>
                {!isOffline && (
                  <button
                    type="button"
                    onClick={() => {
                      void refreshAlertsState();
                    }}
                    data-testid="alerts-retry-btn"
                    className="rounded-[6px] border border-border-strong bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {alertsLoading && alerts.length === 0 && (
              <div
                data-testid="alerts-loading"
                className="rounded-[12px] border border-border-subtle bg-bg-surface p-6 text-center text-xs text-text-secondary"
              >
                Loading local alert feed…
              </div>
            )}

            {!alertsLoading && displayedAlerts.length === 0 && (
              <div
                data-testid="alerts-empty-state"
                className="rounded-[12px] border border-border-subtle bg-bg-surface p-8 text-center"
              >
                <BellRing className="mx-auto h-7 w-7 text-text-muted" aria-hidden="true" />
                <div className="mt-2 text-sm font-semibold text-text-primary">
                  {feedTab === 'dismissed'
                    ? 'No dismissed alerts in this session'
                    : 'No matching alerts'}
                </div>
                <p className="mt-1 text-xs text-text-secondary">
                  Detected setups, feed health warnings, and safety lock transitions appear here.
                </p>
              </div>
            )}

            <div className="space-y-2.5" data-testid="alerts-feed-list">
              {displayedAlerts.map((alert) => {
                const isMutating = Boolean(alertMutatingIds[alert.id]);
                const isDismissedTab = feedTab === 'dismissed';
                return (
                  <article
                    key={alert.id}
                    data-testid={`alert-card-${alert.id}`}
                    className={`rounded-[12px] border p-3.5 ${
                      alert.severity === 'CRITICAL'
                        ? 'border-danger/70 bg-bg-surface'
                        : alert.severity === 'WARNING'
                          ? 'border-warn/60 bg-bg-surface'
                          : 'border-border-subtle bg-bg-surface'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold ${
                              alert.severity === 'CRITICAL'
                                ? 'bg-danger text-danger-on-fill'
                                : alert.severity === 'WARNING'
                                  ? 'warn-striped-badge'
                                  : 'border border-border-strong bg-bg-elevated text-accent-strong'
                            }`}
                          >
                            {alert.severity === 'CRITICAL' && (
                              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{alert.severity}</span>
                          </span>
                          <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 font-medium text-text-secondary">
                            {alert.eventType}
                          </span>
                          {alert.symbol && (
                            <span className="font-semibold text-text-primary">{alert.symbol}</span>
                          )}
                          {alert.tf && <span className="text-text-secondary">{alert.tf}</span>}
                          {isDismissedTab ? (
                            <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5 text-neutral-text">
                              Dismissed
                            </span>
                          ) : alert.acknowledged ? (
                            <span className="rounded border border-ok/40 bg-bg-elevated px-1.5 py-0.5 font-semibold text-ok-text">
                              Acknowledged
                            </span>
                          ) : (
                            <span className="rounded border border-accent/40 bg-bg-elevated px-1.5 py-0.5 font-semibold text-accent-strong">
                              Unread
                            </span>
                          )}
                        </div>

                        <h2 className="text-sm font-semibold text-text-primary">{alert.title}</h2>
                        <p className="text-xs text-text-secondary">{alert.message}</p>

                        <div className="tabular-nums text-[11px] text-text-muted">
                          {formatTimestampInTimezone(alert.occurredUtcMs, uiSettings.timezone)}
                          {alert.acknowledgedUtcMs !== null &&
                            ` · Ack ${formatTimestampInTimezone(alert.acknowledgedUtcMs, uiSettings.timezone)}`}
                        </div>
                      </div>

                      {!isDismissedTab && (
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {!alert.acknowledged && (
                            <button
                              type="button"
                              disabled={isOffline || isMutating}
                              onClick={() => {
                                void handleAcknowledge(alert.id);
                              }}
                              data-testid={`alert-ack-btn-${alert.id}`}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-ok/50 bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-ok-text hover:bg-bg-overlay disabled:opacity-40"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Acknowledge</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isOffline || isMutating}
                            onClick={() => {
                              void handleDismiss(alert.id);
                            }}
                            data-testid={`alert-dismiss-btn-${alert.id}`}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-[6px] border border-border-subtle bg-bg-elevated px-2.5 py-1 text-xs font-semibold text-text-secondary hover:border-danger hover:text-bear-text disabled:opacity-40"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Dismiss</span>
                          </button>
                          {alert.screenRef && (
                            <button
                              type="button"
                              onClick={() => {
                                const parsed = parseScreenFromHash('', alert.screenRef ?? '');
                                setScreen(guardScreenRoute(parsed, journalAndAlertsEnabled));
                              }}
                              className="inline-flex min-h-[34px] items-center rounded-[6px] border border-border-subtle bg-bg-base px-2.5 py-1 text-xs font-medium text-accent-strong hover:bg-bg-elevated"
                            >
                              Open
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </div>

          {/* Right: Alert Rules & Creation */}
          <div className="space-y-4 lg:col-span-5" data-testid="alert-rules-section">
            <div className="rounded-[12px] border border-border-subtle bg-bg-surface p-4">
              <h2 className="text-sm font-semibold text-text-primary">Configured Alert Rules</h2>
              <p className="mt-0.5 text-xs text-text-secondary">
                Toggle delivery rules or create a new event filter.
              </p>

              {alertRulesError && (
                <div
                  role="alert"
                  className="mt-2 rounded-[8px] border border-danger bg-bg-elevated p-2 text-xs text-bear-text"
                >
                  {alertRulesError}
                </div>
              )}

              {alertRulesLoading && alertRules.length === 0 ? (
                <div className="mt-3 text-xs text-text-secondary">Loading alert rules…</div>
              ) : alertRules.length === 0 ? (
                <div className="mt-3 rounded-[8px] border border-border-subtle bg-bg-elevated p-3 text-xs text-text-secondary">
                  No alert rules configured yet.
                </div>
              ) : (
                <ul className="mt-3 space-y-2" data-testid="alert-rules-list">
                  {alertRules.map((rule) => {
                    const isMutating = Boolean(alertMutatingIds[rule.id]);
                    return (
                      <li
                        key={rule.id}
                        data-testid={`alert-rule-item-${rule.id}`}
                        className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-text-primary">{rule.name}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-text-secondary">
                              <span className="rounded border border-border-subtle bg-bg-base px-1.5 py-0.5">
                                {rule.eventType}
                              </span>
                              {rule.minGrade && <span>Min {rule.minGrade}</span>}
                              <span>
                                {rule.symbols.length > 0 ? rule.symbols.join(', ') : 'All symbols'}
                              </span>
                              <span className="tabular-nums">
                                Cooldown {Math.round(rule.cooldownMs / 1000)}s
                              </span>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={rule.isEnabled}
                              aria-label={`Toggle ${rule.name}`}
                              disabled={isOffline || isMutating}
                              onClick={() => {
                                void handleToggleRule(rule);
                              }}
                              data-testid={`alert-rule-toggle-${rule.id}`}
                              className={`min-h-[32px] rounded-[6px] border px-2.5 py-1 text-[11px] font-semibold disabled:opacity-40 ${
                                rule.isEnabled
                                  ? 'border-ok/40 bg-bg-surface text-ok-text'
                                  : 'border-border-strong bg-bg-base text-text-secondary'
                              }`}
                            >
                              {rule.isEnabled ? 'Enabled' : 'Disabled'}
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete rule ${rule.name}`}
                              disabled={isOffline || isMutating}
                              onClick={() => {
                                void handleDeleteRule(rule.id);
                              }}
                              data-testid={`alert-rule-delete-${rule.id}`}
                              className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-[6px] border border-border-subtle bg-bg-base text-text-secondary hover:border-danger hover:text-bear-text disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Create New Alert Rule Form */}
            <form
              onSubmit={(e) => {
                void handleCreateRule(e);
              }}
              data-testid="alert-rule-form"
              className="space-y-3 rounded-[12px] border border-border-subtle bg-bg-surface p-4 text-xs"
              noValidate
            >
              <div className="flex items-center gap-2">
                <Plus className="h-4 w-4 text-accent" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-text-primary">Create Alert Rule</h2>
              </div>

              {ruleFormError && (
                <div
                  role="alert"
                  data-testid="alert-rule-form-error"
                  className="rounded-[8px] border border-danger bg-bg-elevated p-2.5 text-xs font-medium text-bear-text"
                >
                  {ruleFormError}
                </div>
              )}

              <div>
                <label htmlFor="ar-name" className="mb-1 block font-semibold text-text-secondary">
                  Rule Name
                </label>
                <input
                  id="ar-name"
                  type="text"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="High-grade BTC setups"
                  data-testid="alert-rule-name-input"
                  className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="ar-event"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Event Type
                  </label>
                  <select
                    id="ar-event"
                    value={ruleEventType}
                    onChange={(e) => setRuleEventType(e.target.value as AlertEventType)}
                    data-testid="alert-rule-event-select"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2 text-text-primary"
                  >
                    {EVENT_TYPES.map((ev) => (
                      <option key={ev} value={ev}>
                        {ev}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="ar-grade"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Minimum Grade
                  </label>
                  <select
                    id="ar-grade"
                    value={ruleMinGrade}
                    onChange={(e) => setRuleMinGrade(e.target.value as '' | AlertMinGrade)}
                    data-testid="alert-rule-grade-select"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2 text-text-primary"
                  >
                    <option value="">Any Grade</option>
                    {MIN_GRADES.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="ar-symbols"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Symbols (comma-separated)
                  </label>
                  <input
                    id="ar-symbols"
                    type="text"
                    value={ruleSymbols}
                    onChange={(e) => setRuleSymbols(e.target.value)}
                    placeholder="BTCUSDT, ETHUSDT"
                    data-testid="alert-rule-symbols-input"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>

                <div>
                  <label
                    htmlFor="ar-cooldown"
                    className="mb-1 block font-semibold text-text-secondary"
                  >
                    Cooldown (ms)
                  </label>
                  <input
                    id="ar-cooldown"
                    type="number"
                    min={0}
                    max={86400000}
                    value={ruleCooldownMs}
                    onChange={(e) => setRuleCooldownMs(e.target.value)}
                    data-testid="alert-rule-cooldown-input"
                    className="min-h-[36px] w-full rounded-[8px] border border-border-strong bg-bg-base px-2.5 text-text-primary"
                  />
                </div>
              </div>

              <fieldset className="space-y-1.5">
                <legend className="font-semibold text-text-secondary">Delivery Channels</legend>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex items-center gap-2 text-text-primary">
                    <input
                      type="checkbox"
                      checked={chInAppToast}
                      onChange={(e) => setChInAppToast(e.target.checked)}
                    />
                    <span>In-App Toast</span>
                  </label>
                  <label className="flex items-center gap-2 text-text-primary">
                    <input
                      type="checkbox"
                      checked={chAudioChime}
                      onChange={(e) => setChAudioChime(e.target.checked)}
                    />
                    <span>Audio Chime</span>
                  </label>
                  <label className="flex items-center gap-2 text-text-primary">
                    <input
                      type="checkbox"
                      checked={chBrowser}
                      onChange={(e) => setChBrowser(e.target.checked)}
                    />
                    <span>Browser Notify</span>
                  </label>
                  <label className="flex items-center gap-2 text-text-primary">
                    <input
                      type="checkbox"
                      checked={chTelegram}
                      onChange={(e) => setChTelegram(e.target.checked)}
                    />
                    <span>Telegram</span>
                  </label>
                </div>
              </fieldset>

              <button
                type="submit"
                disabled={alertRuleSubmitting || isOffline}
                aria-busy={alertRuleSubmitting}
                data-testid="alert-rule-submit-btn"
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-[8px] bg-accent-strong px-4 py-2 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{alertRuleSubmitting ? 'Creating Rule…' : 'Add Alert Rule'}</span>
              </button>
            </form>
          </div>
        </div>
      </div>
    </section>
  );
}
