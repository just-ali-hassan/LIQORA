import { Bell, Bot, ExternalLink, Eye, Layers, Moon, Palette, Shield, Sun } from 'lucide-react';
import { FEATURE_FLAGS } from '@liqora/contracts';
import { useJournalAndAlertsEnabled } from '../lib/feature-flags.js';
import { TIMEZONE_OPTIONS } from '../lib/timezone.js';
import { useAppState } from '../state/AppStateContext.js';

const PLANNED_SETTINGS_SECTIONS = [
  {
    title: 'Risk Limits & Daily Loss Caps',
    badge: FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel,
    description:
      'Configure per-trade risk (1%), concurrent exposure (2.5%), and daily/weekly tilt limits.',
  },
  {
    title: 'LAN PIN & Execution Policies',
    badge: FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel,
    description:
      'LAN session timeout policies, Emergency Stop close behavior, and execution gate diagnostics.',
  },
] as const;

export function SettingsScreen() {
  const { uiSettings, updateUi, systemStatus, systemHealth, settingsBundle, setScreen } =
    useAppState();
  const journalAndAlertsEnabled = useJournalAndAlertsEnabled();
  const aiStatus = systemHealth?.ai;
  const geminiConfigured =
    aiStatus?.gemini.configured ?? settingsBundle?.providers.gemini.configured ?? false;
  const ollamaConfigured =
    aiStatus?.ollama.configured ?? settingsBundle?.providers.ollama.configured ?? false;

  return (
    <section
      className="flex-1 overflow-y-auto bg-bg-base p-4 md:p-8"
      aria-labelledby="settings-heading"
      data-testid="settings-screen"
    >
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 id="settings-heading" className="text-xl font-semibold text-text-primary">
              Settings
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              Appearance, accessibility palettes, display timezone, and open-source attributions.
            </p>
          </div>
          <span className="rounded-full border border-border-strong bg-bg-surface px-3 py-1 text-xs font-semibold text-text-secondary">
            Phase 1 Partial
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
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-semibold ${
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
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-semibold ${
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
                className={`inline-flex min-h-[40px] items-center gap-2 rounded-[8px] border px-3.5 py-1.5 text-xs font-semibold ${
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
                className="min-h-[40px] rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary"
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
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[8px] border border-border-strong bg-bg-elevated px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-bg-overlay"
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
                LIVE_TRADING_ENABLED={String(systemStatus?.liveTradingEnabled ?? false)}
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
                className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-accent-strong hover:underline"
              >
                <span>TradingView Lightweight Charts</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>

        {/* Future Phase Settings Sections */}
        <div className="space-y-3">
          <h2 className="text-xs font-semibold tracking-wider text-text-secondary uppercase">
            Planned Settings Modules
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {PLANNED_SETTINGS_SECTIONS.map((section) => (
              <div
                key={section.title}
                className="rounded-[10px] border border-border-subtle bg-bg-surface p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-semibold text-text-primary">{section.title}</div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border-strong bg-bg-elevated px-2.5 py-0.5 text-[11px] font-medium text-neutral-text">
                    <Layers className="h-3 w-3" aria-hidden="true" />
                    <span>{section.badge}</span>
                  </span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-text-secondary">
                  {section.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
