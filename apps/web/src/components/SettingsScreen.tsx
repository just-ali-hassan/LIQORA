import {
  Bell,
  Bot,
  CheckCircle2,
  Database,
  ExternalLink,
  Eye,
  HardDriveDownload,
  Layers,
  Lock,
  LogOut,
  Moon,
  Palette,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { FEATURE_FLAGS } from '@liqora/contracts';
import { useJournalAndAlertsEnabled, useMobileVpsHardeningEnabled } from '../lib/feature-flags.js';
import { TIMEZONE_OPTIONS, formatTimestampInTimezone } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

function truncateDigest(hex: string): string {
  if (hex.length <= 18) {
    return hex;
  }
  return `${hex.slice(0, 10)}…${hex.slice(-6)}`;
}

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function SettingsScreen() {
  const {
    uiSettings,
    updateUi,
    systemStatus,
    systemHealth,
    settingsBundle,
    setScreen,
    isOffline,
    authSession,
    signOutOwner,
    revokeAllSessionsAction,
    systemIntegrity,
    systemBackups,
    systemOpsLoading,
    backupCreating,
    backupError,
    refreshSystemOps,
    createVerifiedBackupAction,
  } = useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const mobileVpsHardeningEnabled = useMobileVpsHardeningEnabled();
  const aiStatus = systemHealth?.ai;
  const geminiConfigured =
    aiStatus?.gemini.configured ?? settingsBundle?.providers.gemini.configured ?? false;
  const ollamaConfigured =
    aiStatus?.ollama.configured ?? settingsBundle?.providers.ollama.configured ?? false;

  const liveTradingEnabled = systemStatus?.liveTradingEnabled ?? false;
  const integrityValid = Boolean(
    systemIntegrity &&
    systemIntegrity.sqliteQuickCheck === 'ok' &&
    systemIntegrity.auditVerification.valid,
  );
  const backupsList = systemBackups?.backups ?? [];

  return (
    <section
      className="flex-1 overflow-x-hidden overflow-y-auto bg-bg-base p-4 md:p-8"
      aria-labelledby="settings-heading"
      data-testid="settings-screen"
    >
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 id="settings-heading" className="text-xl font-semibold text-text-primary">
              Settings
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              Appearance, accessibility palettes, display timezone, system ops &amp; backups, and
              open-source attributions.
            </p>
          </div>
          <span
            data-testid="settings-phase-badge"
            className="rounded-full border border-border-strong bg-bg-surface px-3 py-1 text-xs font-semibold text-text-secondary"
          >
            {mobileVpsHardeningEnabled
              ? FEATURE_FLAGS.MOBILE_VPS_HARDENING.plannedLabel
              : 'Phase 1 Partial'}
          </span>
        </div>

        {/* Appearance & Theme */}
        <div className="rounded-[14px] border border-border-subtle bg-bg-surface p-5">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="text-base font-semibold text-text-primary">Appearance &amp; Palette</h2>
          </div>

          <div className="mt-4 space-y-4">
            {/* Theme Selector */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-text-primary">Interface Theme</div>
                <div className="text-xs text-text-secondary">
                  Obsidian Dark (default) or High-Clarity Light theme
                </div>
              </div>
              <div
                className="inline-flex rounded-[8px] border border-border-strong bg-bg-base p-1"
                role="group"
                aria-label="Interface theme"
              >
                <button
                  type="button"
                  onClick={() => {
                    void updateUi({ theme: 'dark' });
                  }}
                  aria-pressed={uiSettings.theme === 'dark'}
                  data-testid="theme-dark-btn"
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-semibold md:min-h-[36px] ${
                    uiSettings.theme === 'dark'
                      ? 'bg-accent-strong text-accent-on-fill'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Dark</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void updateUi({ theme: 'light' });
                  }}
                  aria-pressed={uiSettings.theme === 'light'}
                  data-testid="theme-light-btn"
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-semibold md:min-h-[36px] ${
                    uiSettings.theme === 'light'
                      ? 'bg-accent-strong text-accent-on-fill'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Light</span>
                </button>
              </div>
            </div>

            {/* Color-Blind Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4">
              <div>
                <div className="text-sm font-medium text-text-primary">
                  Color-Blind Safe Candle Palette
                </div>
                <div className="text-xs text-text-secondary">
                  Swaps bull/bear candles to Blue/Orange without competing with chrome warning
                  stripes
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={uiSettings.colorBlindMode}
                onClick={() => {
                  void updateUi({ colorBlindMode: !uiSettings.colorBlindMode });
                }}
                data-testid="color-blind-toggle"
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-[8px] border px-3.5 py-1.5 text-xs font-semibold md:min-h-[40px] ${
                  uiSettings.colorBlindMode
                    ? 'border-accent bg-accent-strong text-accent-on-fill'
                    : 'border-border-strong bg-bg-elevated text-text-primary hover:bg-bg-overlay'
                }`}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {uiSettings.colorBlindMode ? 'Enabled (Blue / Orange)' : 'Disabled (Default)'}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Display Timezone */}
        <div className="rounded-[14px] border border-border-subtle bg-bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-text-primary">Display Timezone</h2>
              <p className="mt-1 text-xs text-text-secondary">
                Formats status clock, chart axis, and analysis timestamps. Internal candle and audit
                storage remains strictly UTC.
              </p>
            </div>

            <div>
              <label htmlFor="timezone-select" className="sr-only">
                Display Timezone
              </label>
              <select
                id="timezone-select"
                value={uiSettings.timezone}
                onChange={(e) => {
                  const val = e.target.value as typeof uiSettings.timezone;
                  void updateUi({ timezone: val });
                }}
                data-testid="timezone-select"
                className="min-h-[44px] rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary md:min-h-[40px]"
              >
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Phase 10: System Ops, Backup & Integrity */}
        {mobileVpsHardeningEnabled ? (
          <div
            className="rounded-[14px] border border-border-subtle bg-bg-surface p-5"
            data-testid="settings-system-ops-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                <h2 className="text-base font-semibold text-text-primary">
                  System Ops, Backup &amp; Integrity
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {systemIntegrity && (
                  <span
                    data-testid="system-integrity-badge"
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${
                      integrityValid
                        ? 'border-ok/40 bg-bg-elevated text-ok-text'
                        : 'border-danger bg-danger text-danger-on-fill'
                    }`}
                  >
                    {integrityValid ? (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{integrityValid ? 'INTACT' : 'TAMPER DETECTED'}</span>
                  </span>
                )}
                <span className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong">
                  Phase 10
                </span>
              </div>
            </div>

            <p className="mt-1.5 text-xs text-text-secondary">
              SQLite WAL &amp; quick_check diagnostics, SHA-256 audit hash-chain verification,
              on-demand verified hot backups, and deployment/session posture.
            </p>

            {/* Tamper / Integrity Alert */}
            {systemIntegrity && !integrityValid && (
              <div
                role="alert"
                data-testid="integrity-tamper-alert"
                className="mt-3 rounded-[10px] border border-danger bg-bg-elevated p-3 text-xs text-bear-text"
              >
                <div className="font-bold">
                  TAMPER DETECTED — SQLite quick_check or audit hash chain failed
                </div>
                <div className="tabular-nums mt-1 text-text-primary">
                  quick_check: {systemIntegrity.sqliteQuickCheck} · brokenAtSeq:{' '}
                  {systemIntegrity.auditVerification.brokenAtSeq ?? '—'} · brokenAtEventId:{' '}
                  {systemIntegrity.auditVerification.brokenAtEventId ?? '—'}
                </div>
                {systemIntegrity.auditVerification.reason && (
                  <div className="mt-1 text-text-secondary">
                    {systemIntegrity.auditVerification.reason}
                  </div>
                )}
              </div>
            )}

            {/* Integrity & Security Posture Grid */}
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div
                className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                data-testid="system-wal-integrity-summary"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-text-primary">
                    SQLite WAL &amp; Audit Chain
                  </span>
                  <span className="tabular-nums font-mono text-[11px] text-text-secondary">
                    {systemIntegrity ? `v${systemIntegrity.schemaVersion}` : 'Loading…'}
                  </span>
                </div>
                {systemIntegrity ? (
                  <dl className="mt-2 space-y-1 text-[11px] text-text-secondary">
                    <div className="flex justify-between gap-2">
                      <dt>Journal / quick_check</dt>
                      <dd className="tabular-nums font-semibold text-text-primary">
                        {systemIntegrity.walStatus.journalMode.toUpperCase()} ·{' '}
                        {systemIntegrity.sqliteQuickCheck}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>WAL Frame File</dt>
                      <dd className="tabular-nums font-semibold text-text-primary">
                        {systemIntegrity.walStatus.walExists
                          ? formatByteSize(systemIntegrity.walStatus.walByteSize)
                          : 'Clean / 0 B'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt>Audit Hash Chain</dt>
                      <dd className="tabular-nums font-semibold text-text-primary">
                        {systemIntegrity.auditVerification.checkedRows} rows · seq{' '}
                        {systemIntegrity.auditVerification.lastSeq}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <div className="mt-2 text-[11px] text-text-secondary">
                    {systemOpsLoading ? 'Checking integrity…' : 'Integrity status unavailable'}
                  </div>
                )}
              </div>

              <div
                className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                data-testid="system-security-posture-summary"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-text-primary">
                    Deployment &amp; Lock Posture
                  </span>
                  <ShieldCheck className="h-3.5 w-3.5 text-ok-text" aria-hidden="true" />
                </div>
                <dl className="mt-2 space-y-1 text-[11px] text-text-secondary">
                  <div className="flex justify-between gap-2">
                    <dt>Access Mode</dt>
                    <dd className="font-semibold text-text-primary">
                      {authSession?.authRequired
                        ? authSession.trustProxyTls
                          ? 'VPS / TLS Auth Active'
                          : 'LAN Auth Active'
                        : '127.0.0.1 Loopback (Local)'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>Bind Address</dt>
                    <dd className="tabular-nums font-semibold text-text-primary">
                      {authSession?.bindingAddress ?? '127.0.0.1:8787'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>Execution Lock</dt>
                    <dd className="tabular-nums inline-flex items-center gap-1 font-semibold text-text-primary">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      <span>
                        {liveTradingEnabled
                          ? 'EXEC ARMED'
                          : 'EXEC LOCKED · LIVE_TRADING_ENABLED=false'}
                      </span>
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {/* Remote Owner Session Controls (shown when remote/VPS auth is active) */}
            {authSession?.authRequired && (
              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-border-strong bg-bg-elevated p-3 text-xs"
                data-testid="remote-session-controls"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-text-primary">Remote Owner Session</div>
                  <div className="tabular-nums truncate text-[11px] text-text-secondary">
                    Session {authSession.sessionId ?? 'active'}
                    {authSession.expiresUtcMs
                      ? ` · Expires ${formatTimestampInTimezone(authSession.expiresUtcMs, uiSettings.timezone)}`
                      : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isOffline}
                    onClick={() => {
                      void signOutOwner();
                    }}
                    data-testid="auth-sign-out-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                  <button
                    type="button"
                    disabled={isOffline}
                    onClick={() => {
                      void revokeAllSessionsAction();
                    }}
                    data-testid="auth-revoke-all-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-danger/60 bg-bg-surface px-3 py-1.5 text-xs font-semibold text-bear-text hover:bg-bg-overlay disabled:opacity-50"
                  >
                    <span>Revoke All Sessions</span>
                  </button>
                </div>
              </div>
            )}

            {/* Verified Backups Actions & Manifest List */}
            <div className="mt-4 border-t border-border-subtle pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-text-primary">
                    Verified Hot Backups ({backupsList.length})
                  </div>
                  <div className="text-xs text-text-secondary">
                    Online SQLite <code>db.backup()</code> + SHA-256 + audit tip + attachment
                    manifest (retention {systemBackups?.retentionLimit ?? 14})
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void refreshSystemOps();
                    }}
                    disabled={systemOpsLoading || isOffline}
                    data-testid="refresh-system-ops-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay disabled:opacity-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Refresh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void createVerifiedBackupAction();
                    }}
                    disabled={backupCreating || isOffline}
                    data-testid="create-verified-backup-btn"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] bg-accent-strong px-3.5 py-1.5 text-xs font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
                  >
                    <HardDriveDownload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{backupCreating ? 'Creating Backup…' : 'Create Verified Backup'}</span>
                  </button>
                </div>
              </div>

              {backupError && (
                <div
                  role="alert"
                  data-testid="system-ops-backup-error"
                  className="mt-3 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-bear-text"
                >
                  {backupError}
                </div>
              )}

              {backupsList.length === 0 ? (
                <p
                  className="mt-3 rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs text-text-secondary"
                  data-testid="verified-backups-empty"
                >
                  No verified backups recorded yet. Click Create Verified Backup to capture an
                  online SQLite + audit-chain snapshot.
                </p>
              ) : (
                <ul className="mt-3 space-y-2" data-testid="verified-backups-list">
                  {backupsList.map((backup) => (
                    <li
                      key={backup.backupId}
                      data-testid={`backup-manifest-${backup.backupId}`}
                      className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="tabular-nums font-semibold text-text-primary">
                          {backup.backupId}
                        </span>
                        <span className="rounded border border-border-strong bg-bg-surface px-2 py-0.5 text-[11px] font-semibold text-text-secondary uppercase">
                          {backup.kind}
                        </span>
                      </div>
                      <div className="tabular-nums mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-text-secondary">
                        <span>
                          {formatTimestampInTimezone(backup.createdAtUtc, uiSettings.timezone)}
                        </span>
                        <span>Size: {formatByteSize(backup.dbByteSize)}</span>
                        <span>Attachments: {backup.attachmentCount}</span>
                        <span>Audit Tip Seq: {backup.auditTipSeq}</span>
                      </div>
                      <div className="tabular-nums mt-1 break-all font-mono text-[10px] text-text-muted">
                        SHA-256: {truncateDigest(backup.dbSha256)} · Tip:{' '}
                        {truncateDigest(backup.auditTipHash)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div
            className="rounded-[14px] border border-border-subtle bg-bg-surface p-5"
            data-testid="settings-system-ops-planned"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-neutral-text" aria-hidden="true" />
                <h2 className="text-base font-semibold text-text-primary">
                  System Ops, Backup &amp; Integrity
                </h2>
              </div>
              <span className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-medium text-neutral-text">
                <Layers className="h-3 w-3" aria-hidden="true" />
                <span>Planned — Phase 10</span>
              </span>
            </div>
            <p className="mt-2 text-xs text-text-secondary">
              SQLite WAL integrity diagnostics, verified hot backups, and remote VPS owner session
              controls are gated behind Phase 10 hardening.
            </p>
          </div>
        )}

        {/* AI Explanation Providers (Phase 4 Active) */}
        <div
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-5"
          data-testid="settings-ai-providers-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-accent-strong" aria-hidden="true" />
              <h2 className="text-base font-semibold text-text-primary">
                AI Explanation Providers
              </h2>
            </div>
            <span className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong">
              {FEATURE_FLAGS.AI_EXPLANATIONS.plannedLabel}
            </span>
          </div>

          <p className="mt-1.5 text-xs text-text-secondary">
            Backend-only advisory narrative chain (Gemini primary → Ollama local fallback →
            DETERMINISTIC ONLY). API keys are never exposed to the browser.
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">Gemini Primary</span>
                <span
                  className={geminiConfigured ? 'font-bold text-ok-text' : 'text-text-secondary'}
                >
                  {geminiConfigured ? 'Configured' : 'Unconfigured'}
                </span>
              </div>
              <div className="mt-1 text-text-secondary">
                Breaker: {aiStatus?.gemini.circuitState ?? 'CLOSED'}
              </div>
            </div>

            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">Ollama Local Fallback</span>
                <span
                  className={ollamaConfigured ? 'font-bold text-ok-text' : 'text-text-secondary'}
                >
                  {ollamaConfigured ? 'Configured' : 'Unconfigured'}
                </span>
              </div>
              <div className="mt-1 text-text-secondary">
                Breaker: {aiStatus?.ollama.circuitState ?? 'CLOSED'}
              </div>
            </div>
          </div>

          {aiStatus && (
            <div className="tabular-nums mt-2.5 text-[11px] text-text-secondary">
              Chain status: <strong className="text-text-primary">{aiStatus.status}</strong> · Daily
              quota: {aiStatus.dailyCallsUsed} / {aiStatus.dailyCallCap}
            </div>
          )}
        </div>

        {/* Alert Channels & Outbound Telegram (Phase 7 when flag enabled) */}
        {journalAndAlertsEnabled && (
          <div
            className="rounded-[14px] border border-border-subtle bg-bg-surface p-5"
            data-testid="settings-alerts-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-accent-strong" aria-hidden="true" />
                <h2 className="text-base font-semibold text-text-primary">
                  Alert Channels &amp; Outbound Telegram
                </h2>
              </div>
              <span className="rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-xs font-semibold text-accent-strong">
                Phase 7
              </span>
            </div>
            <p className="mt-1.5 text-xs text-text-secondary">
              Configure alert routing rules, delivery channels, and scrubbed outbound Telegram
              status.
            </p>
            <div className="mt-3">
              <button
                type="button"
                onClick={() => setScreen('alerts')}
                data-testid="settings-open-alerts-btn"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay md:min-h-[36px]"
              >
                <Bell className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span>Manage Alert Rules &amp; Feed</span>
              </button>
            </div>
          </div>
        )}

        {/* About & Open-Source Licenses */}
        <div
          className="rounded-[14px] border border-border-subtle bg-bg-surface p-5"
          data-testid="about-licenses-card"
        >
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-accent" aria-hidden="true" />
            <h2 className="text-base font-semibold text-text-primary">
              About &amp; Open-Source Licenses
            </h2>
          </div>

          <div className="mt-3 space-y-3 text-sm text-text-secondary">
            <p>
              <strong className="font-semibold text-text-primary">LIQORA</strong> is a local-first
              deterministic SMC/ICT trading workstation. Current safety posture:{' '}
              <code className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-xs text-text-primary">
                LIVE_TRADING_ENABLED={String(liveTradingEnabled)}
              </code>
              .
            </p>

            <div className="rounded-[10px] border border-border-subtle bg-bg-elevated p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-text-primary">
                  TradingView Lightweight Charts™
                </div>
                <span className="rounded border border-border-strong bg-bg-surface px-2 py-0.5 text-xs font-medium text-text-secondary">
                  Apache License 2.0
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-text-secondary">
                Charting components utilize TradingView Lightweight Charts™, licensed under the
                Apache License, Version 2.0. The TradingView attribution logo and copyright notice
                are preserved in compliance with the Apache 2.0 license terms.
              </p>
              <a
                href="https://www.tradingview.com/lightweight-charts/"
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex min-h-[44px] items-center gap-1 text-xs font-semibold text-accent-strong hover:underline md:min-h-[24px]"
              >
                <span>TradingView Lightweight Charts</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
