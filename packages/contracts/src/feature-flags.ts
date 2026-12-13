/**
 * Central Phase-Gate Feature Flag Registry (`FEATURE_DEVELOPMENT.md §8`).
 * Drives both Fastify route gating and React navigation placeholders (`Planned — Phase X`).
 */
export interface FeatureFlagDescriptor {
  readonly phase: number;
  readonly enabled: boolean;
  readonly plannedLabel: string;
  readonly description: string;
}

export const FEATURE_FLAGS = {
  LIVE_CHART_MOCK: {
    phase: 1,
    enabled: true,
    plannedLabel: 'Phase 1',
    description: 'Live Chart workspace + MOCK DATA adapter + placeholder overlays',
  },
  VERIFIED_MARKET_DATA: {
    phase: 2,
    enabled: true,
    plannedLabel: 'Phase 2',
    description: 'Binance Public adapter + FeedHealth monitor + Overview screen',
  },
  DETERMINISTIC_SMC_ENGINE: {
    phase: 3,
    enabled: false,
    plannedLabel: 'Planned — Phase 3',
    description: 'Real OB/FVG/Liquidity/BOS/CHOCH/Killzones + Signal Details',
  },
  AI_EXPLANATIONS: {
    phase: 4,
    enabled: false,
    plannedLabel: 'Planned — Phase 4',
    description: 'Gemini/Ollama setup rationale & caveat cards',
  },
  CUSTOM_STRATEGY_BUILDER: {
    phase: 5,
    enabled: false,
    plannedLabel: 'Planned — Phase 5',
    description: 'Declarative Rule AST + NL translator + Strategy Builder UI',
  },
  BACKTEST_REPLAY_PAPER: {
    phase: 6,
    enabled: false,
    plannedLabel: 'Planned — Phase 6',
    description: 'Historical simulator, Bar-by-Bar Replay, isolated Paper Trading',
  },
  JOURNAL_AND_ALERTS: {
    phase: 7,
    enabled: false,
    plannedLabel: 'Planned — Phase 7',
    description: 'Trade Journal, PNG/WebP attachments, Telegram outbound alerts',
  },
  APPROVAL_EXECUTION: {
    phase: 8,
    enabled: false,
    plannedLabel: 'Planned — Phase 8',
    description: 'Risk Engine tokens, Approval Queue, LiveExecutionAdapter, Emergency Close',
  },
  TURBO_EXECUTION: {
    phase: 9,
    enabled: false,
    plannedLabel: 'Planned — Phase 9',
    description: 'Automated eligible execution under Risk/Tilt/E-Stop bounds',
  },
  MOBILE_VPS_HARDENING: {
    phase: 10,
    enabled: false,
    plannedLabel: 'Planned — Phase 10',
    description: 'Extended mobile polish + optional hardened VPS deployment',
  },
} as const satisfies Record<string, FeatureFlagDescriptor>;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;
