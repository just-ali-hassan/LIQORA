import { FEATURE_FLAGS, type FeatureFlagDescriptor } from '@liqora/contracts';

export type ScreenId =
  | 'overview'
  | 'chart'
  | 'signals'
  | 'strategy'
  | 'backtest'
  | 'paper'
  | 'journal'
  | 'execution'
  | 'settings';

export interface ScreenDefinition {
  readonly id: ScreenId;
  readonly label: string;
  readonly mobileLabel: string;
  readonly phase: number;
  readonly activeInPhase1: boolean;
  readonly plannedBadge: string;
  readonly summary: string;
  readonly capabilities: readonly string[];
  readonly flag: FeatureFlagDescriptor | null;
}

export const SCREENS: readonly ScreenDefinition[] = [
  {
    id: 'overview',
    label: 'Overview',
    mobileLabel: 'Overview',
    phase: 2,
    activeInPhase1: true,
    plannedBadge: FEATURE_FLAGS.VERIFIED_MARKET_DATA.plannedLabel,
    summary:
      'Unified terminal overview covering safety posture, feed and watchdog health cards, starter watchlist snapshot, and persistence diagnostics.',
    capabilities: [
      'Real-time Binance Public feed status alongside mock FX/Metals provenance',
      'Watchdog diagnostics and SQLite candle cache & audit chain integrity card',
      'Throttler headroom and last backfill status',
    ],
    flag: FEATURE_FLAGS.VERIFIED_MARKET_DATA,
  },
  {
    id: 'chart',
    label: 'Chart Workspace',
    mobileLabel: 'Chart',
    phase: 1,
    activeInPhase1: true,
    plannedBadge: 'Phase 1',
    summary:
      'Primary market analysis workspace with TradingView Lightweight Charts, watchlist rail, deterministic SMC/ICT overlays, and honest analysis panel.',
    capabilities: [
      'Deterministic candlestick workspace & MTF switcher',
      'Live OB, FVG, Liquidity, BOS/CHoCH, POI, Entry/SL/TP, and Killzones',
      'Honest Analysis panel with non-collapsible caveat footer',
    ],
    flag: FEATURE_FLAGS.LIVE_CHART_MOCK,
  },
  {
    id: 'signals',
    label: 'Signal Details',
    mobileLabel: 'Signals',
    phase: 3,
    activeInPhase1: true,
    plannedBadge: FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE.plannedLabel,
    summary:
      'Deterministic SMC/ICT setup breakdown featuring multi-timeframe alignment, Killzone confirmation, auditable 6-rule checklist, and exact invalidation levels.',
    capabilities: [
      'Deterministic A+ / A / B / Skip rule grading',
      'Synchronized 1D / 4h / 1h / 15m multi-timeframe confluence strip',
      'Auditable rule checklist with confirmedAtUtc timestamps and chart jump',
    ],
    flag: FEATURE_FLAGS.DETERMINISTIC_SMC_ENGINE,
  },
  {
    id: 'strategy',
    label: 'Strategy Builder',
    mobileLabel: 'Strategy',
    phase: 5,
    activeInPhase1: true,
    plannedBadge: FEATURE_FLAGS.CUSTOM_STRATEGY_BUILDER.plannedLabel,
    summary:
      'Versioned SMC/ICT parameter editor and closed Rule AST builder with owner-reviewed natural-language translation.',
    capabilities: [
      'Immutable strategy_versions history with strategyHash verification',
      'Natural-language to closed Rule AST draft translator',
      'Explicit single-active activation controls (disabled by default on creation)',
    ],
    flag: FEATURE_FLAGS.CUSTOM_STRATEGY_BUILDER,
  },
  {
    id: 'backtest',
    label: 'Backtesting',
    mobileLabel: 'Backtest',
    phase: 6,
    activeInPhase1: false,
    plannedBadge: FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel,
    summary:
      'Deterministic historical simulation with explicit spread, fee, and slippage modeling plus Bar-by-Bar Replay.',
    capabilities: [
      'Prefix-invariant zero-lookahead historical simulation',
      'Grade-level expectancy, drawdown, and R-multiple breakdown',
      'Bar-by-Bar Replay launcher bound strictly to paper replay accounts',
    ],
    flag: FEATURE_FLAGS.BACKTEST_REPLAY_PAPER,
  },
  {
    id: 'paper',
    label: 'Paper Trading',
    mobileLabel: 'Paper',
    phase: 6,
    activeInPhase1: false,
    plannedBadge: FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel,
    summary:
      'Physically isolated virtual trading environment with simulated order fills, virtual equity tracking, and Paper Tilt protection.',
    capabilities: [
      'Persistent neutral PAPER environment banner',
      'Idempotent paper order simulation through PaperExecutionAdapter',
      'Independent Paper Tilt lock after consecutive virtual losses',
    ],
    flag: FEATURE_FLAGS.BACKTEST_REPLAY_PAPER,
  },
  {
    id: 'journal',
    label: 'Trade Journal',
    mobileLabel: 'Journal',
    phase: 7,
    activeInPhase1: false,
    plannedBadge: FEATURE_FLAGS.JOURNAL_AND_ALERTS.plannedLabel,
    summary:
      'Filterable trade log with PNG/WebP chart snapshot attachments, planned-vs-actual diffs, and AI post-trade reviews.',
    capabilities: [
      'Magic-byte verified PNG/WebP screenshot attachments',
      'Execution review notes and strategy-tag analytics',
      'Scrubbed outbound Telegram alert history (zero account balances)',
    ],
    flag: FEATURE_FLAGS.JOURNAL_AND_ALERTS,
  },
  {
    id: 'execution',
    label: 'Execution Controls',
    mobileLabel: 'Execution',
    phase: 8,
    activeInPhase1: false,
    plannedBadge: FEATURE_FLAGS.APPROVAL_EXECUTION.plannedLabel,
    summary:
      'Asymmetric mode switcher (SIGNAL / APPROVAL / TURBO), 30-second HMAC-bound approval queue, and live broker reconciliation.',
    capabilities: [
      'Hard-locked until Phase 6->8 testnet and security soak gate passes',
      'Single-use 30s Risk Engine tokens bound to canonical payloadHash',
      'Explicit Emergency Close workflow with 1.5s hold-to-confirm friction',
    ],
    flag: FEATURE_FLAGS.APPROVAL_EXECUTION,
  },
  {
    id: 'settings',
    label: 'Settings',
    mobileLabel: 'Settings',
    phase: 1,
    activeInPhase1: true,
    plannedBadge: 'Phase 1 Partial',
    summary:
      'Appearance themes, color-blind candle palette, display timezone, workspace defaults, and open-source licenses.',
    capabilities: [
      'Dark / Light theme & Color-Blind safe candle palette',
      'Display timezone selector (America/New_York, Asia/Karachi, UTC)',
      'TradingView Lightweight Charts (Apache 2.0) attribution',
    ],
    flag: null,
  },
];

export const SCREEN_MAP: Readonly<Record<ScreenId, ScreenDefinition>> = Object.fromEntries(
  SCREENS.map((screen) => [screen.id, screen]),
) as Record<ScreenId, ScreenDefinition>;

export const MOBILE_PRIMARY_TAB_IDS: readonly ScreenId[] = [
  'overview',
  'chart',
  'signals',
  'journal',
];

export const MOBILE_MORE_SCREEN_IDS: readonly ScreenId[] = [
  'execution',
  'strategy',
  'backtest',
  'paper',
  'settings',
];

export const DEFAULT_SCREEN_ID: ScreenId = 'chart';

export function parseScreenFromHash(hash: string): ScreenId {
  const cleaned = hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (cleaned in SCREEN_MAP) {
    return cleaned as ScreenId;
  }
  return DEFAULT_SCREEN_ID;
}
