# LIQORA — Feature Development & Deterministic Strategy Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md)

---

## 1. Purpose & Feature Engineering Principles

This specification defines how trading analysis, setup grading, custom strategy rules, backtesting, and phase-gated features are engineered inside **LIQORA**.

1. **Pure Deterministic Core First:** `packages/analysis-engine` consists exclusively of side-effect-free TypeScript functions with zero network calls, zero wall-clock reads, and zero AI dependencies.
2. **Zero Lookahead Bias by Construction:** No calculation may ever read future bars or unconfirmed higher-timeframe swings.
3. **Live-vs-Replay-vs-Backtest Parity:** Live closed-candle processing, Bar-by-Bar Replay, and Historical Backtesting execute the exact same pure bar-iterator pipeline.
4. **Versioned Parameters from Day 1:** Every mechanical threshold lives in an immutable `strategy_versions` row (`params_json` + `rule_ast_json`).

---

## 2. Zero-Lookahead Bar-Iterator Contract (`onCandleClosed`)

Live execution, Bar-by-Bar Replay, and Backtesting share one pure entrypoint:

```ts
onCandleClosed(
  windowUpToBarI: readonly Candle[],
  htfStructures: readonly ConfirmedHtfStructure[],
  strategyVersion: StrategyVersionSpec,
  nowBarCloseUtcMs: number
) => AnalysisStepResult // { overlays, setups, grades, inputHash }
```

### Visual Anchor vs. Confirmation Timestamp Invariant
Every structural primitive (`Swing`, `BOS`, `CHOCH`, `OB`, `FVG`, `LiquiditySweep`) records two distinct UTC timestamps:
- **`anchorTimeUtc`:** The candle timestamp where the structure visually attaches on the chart (e.g., pivot bar `i`).
- **`confirmedAtUtc`:** The exact closed candle timestamp when the structure became objectively knowable (e.g., `bar[i + swingLookback].closeTimeUtcMs`).

**HTF Anti-Leakage Rule:** Whenever a `15m` evaluation queries higher-timeframe (`1h`, `4h`, `1D`) bias or POIs, `htfStructures` is strictly filtered to `structure.confirmedAtUtc <= nowBarCloseUtcMs`, making HTF lookahead leakage impossible.

---

## 3. `smc-ict-baseline v1` Mechanical Parameter Specification

All baseline defaults are stored in `strategy_versions` (`slug = 'smc-ict-baseline'`, `version_number = 1`) and remain owner-editable via new immutable strategy versions.

| Parameter | Default Value | Editable Options | Mechanical Definition |
| :--- | :--- | :--- | :--- |
| `swingLookback` | `5` | `3..10` | Fractal pivot requiring `N` closed bars left and `N` closed bars right (`confirmedAtUtc = bar[i + N].closeTimeUtcMs`). |
| `atrPeriod` | `14` | `7..30` | Wilder's RMA Average True Range computed strictly on closed bars. |
| `bosBreak` | `'body_close'` | `'body_close' \| 'wick'` | Trend-continuation break requiring candle close beyond prior confirmed swing high/low. |
| `chochBreak` | `'body_close'` | `'body_close' \| 'wick'` | Counter-trend structure shift break indicating potential bias reversal. |
| `minDisplacementBodyAtr` | `1.5` | `0.8..3.0` | Minimum displacement candle body: `\|close - open\| >= 1.5 × ATR(14)`. |
| `minDisplacementBodyRatio` | `0.65` | `0.50..0.90` | Minimum candle body dominance: `\|close - open\| / (high - low) >= 0.65` (zero-range bars excluded). |
| `minFvgAtrMultiple` | `0.25` | `0.10..1.00` | Minimum 3-candle Fair Value Gap (`bar[i-2]` to `bar[i]`) width `>= 0.25 × ATR(14)`. |
| `fvgMitigation` | `'50_pct_ce'` | `'50_pct_ce' \| 'full_fill'` | Marks FVG mitigated at 50% Consequent Encroachment (`CE`) or 100% full fill. |
| `obSelection` | `'last_opposite_candle_before_displacement'` | Fixed catalog | Selects the last bearish candle before bullish displacement (or bullish before bearish). |
| `liquidityEqualToleranceAtr` | `0.10` | `0.05..0.30` | Maximum price spread between swing highs/lows to form `EQH`/`EQL`; sweep = wick beyond + body close back inside. |
| `maxActiveZonesPerType` | `10` | `3..20` | Caps active unmitigated zones rendered/tracked per `(symbol, tf, type)` to prevent chart clutter. |
| `maxSetupAgeBars` | `16` | `4..64` | Expires unentered `PENDING_ENTRY` setups after `16` closed bars. |

### Phase 3 ICT Killzones & Key Reference Levels (Deterministic)
Computed purely from UTC candles projected into IANA `America/New_York` (handling EST/EDT automatically):
- **Reference Levels:** `PDH` / `PDL` (Previous Day High/Low), `PWH` / `PWL` (Previous Week High/Low), `Asian High / Low` (`20:00–00:00 NY`).
- **Killzone Windows:** `London Open` (`02:00–05:00 NY`), `NY AM` (`08:30–11:00 NY`), `NY Silver Bullet` (`10:00–11:00 NY` & `14:00–15:00 NY`).

---

## 4. Deterministic Setup Grading Rubric & Setup Lifecycle

### 4.1 Six-Rule Deterministic Grading Checklist

| # | Rule Key | Gate Type | Pass Condition |
| :--- | :--- | :--- | :--- |
| **1** | `HTF_BIAS_ALIGNED` | **Mandatory** (unless confirmed CHOCH reversal) | Setup direction aligns with confirmed `4h`/`1D` bias. |
| **2** | `LIQUIDITY_SWEEP` | Confluence | Confirmed sweep of `PDH`/`PDL`, `Asian H/L`, or swing liquidity pool prior to displacement. |
| **3** | `DISPLACEMENT_STRUCTURE` | Confluence | Displacement (`minDisplacementBodyAtr` & `Ratio`) + confirmed `BOS` or `CHOCH`. |
| **4** | `UNMITIGATED_POI` | **Mandatory** | Entry zone overlaps an active, unmitigated `OB` or `FVG` POI. |
| **5** | `ACTIVE_KILLZONE` | Confluence | Trigger occurred inside an enabled ICT Killzone window. |
| **6** | `MIN_RR_SATISFIED` | **Mandatory** | Explicit invalidation level present AND `(TP1 - Entry) / (Entry - SL) >= 2.0` (`1:2`). |

### 4.2 Grade Mapping
- **`A+`:** `6 / 6` rules confirmed.
- **`A`:** `5 / 6` rules confirmed (all mandatory gates passed).
- **`B`:** `4 / 6` rules confirmed (all mandatory gates passed).
- **`Skip`:** `<= 3 / 6` confirmed **OR** any mandatory gate failed (`MIN_RR_SATISFIED`, `UNMITIGATED_POI`, or `HTF_BIAS_ALIGNED`).

### 4.3 Setup Lifecycle & Deduplication

```mermaid
stateDiagram-v2
    [*] --> PENDING_ENTRY: "Setup detected and graded"
    PENDING_ENTRY --> ACTIVE: "Subsequent closed or live bar reaches Entry zone"
    PENDING_ENTRY --> INVALIDATED: "Price breaks invalidation level before entry"
    PENDING_ENTRY --> EXPIRED: "maxSetupAgeBars elapsed without entry"
    ACTIVE --> COMPLETED: "TP or SL hit or manually closed"
    ACTIVE --> INVALIDATED: "Hard structural invalidation prior to target"
```

- **Deduplication Key:** `(symbol, tf, poiId, direction)` guarantees a single POI cannot spam duplicate signals across consecutive closed bars.

---

## 5. Custom Strategy Builder & Declarative Rule AST (Phase 5)

### 5.1 Closed Zod-Validated Rule DSL
Custom strategies compose rules strictly inside a versioned, bounded declarative JSON AST (`StrategyDslDocumentSchema`, `dslVersion: 1`, `kind: 'strategy_rule_ast'`) validated by `packages/contracts` and `packages/analysis-engine`:
- **Logical Combinators:** `ALL` (`rules[]`), `ANY` (`rules[]`), `NOT` (`rule`)
- **Numeric Comparisons:** `>=`, `<=`, `between` (`min <= max`)
- **Cataloged SMC/ICT Predicates:** `htf_bias`, `liquidity_swept`, `session_level_swept`, `bos_confirmed`, `choch_confirmed`, `displacement_present`, `fvg_overlap`, `ob_overlap`, `in_killzone`, `rr_ratio`
- **Explicit Invalidation & Risk Specs:** `invalidation` (`POI_DISTAL` | `SWING_EXTREME` | `ATR_MULTIPLE`, `atrBufferMultiple`, `requireCloseInvalidation`) and `risk` (`minRrRatio`, `maxRiskPerTradePct <= 1.0`, `allowedDirections`, `allowedTimeframes`)
- **Hard Safety Bounds:** Max AST nesting depth `6`, max `64` nodes per rule tree (`128` total across `root` + `confluenceRules`), max `16` children per combinator, max `200` bar lookback, and strict prototype-pollution/unknown-key rejection
- **Strictly Forbidden:** Arbitrary JavaScript, `eval`, `new Function`, dynamic imports, dynamic property traversal, regex DoS, or uncataloged field access.

```json
{
  "dslVersion": 1,
  "kind": "strategy_rule_ast",
  "root": {
    "op": "ALL",
    "rules": [
      { "predicate": "htf_bias", "tf": "4h", "equals": "BULLISH" },
      { "predicate": "liquidity_swept", "targets": ["PDL", "ASIAN_LOW"], "withinBars": 8 },
      { "predicate": "fvg_overlap", "tf": "15m", "unmitigatedOnly": true },
      { "predicate": "rr_ratio", "operator": ">=", "value": 2.5 }
    ]
  },
  "confluenceRules": [],
  "invalidation": {
    "mode": "POI_DISTAL",
    "atrBufferMultiple": 0.1,
    "requireCloseInvalidation": true
  },
  "risk": {
    "minRrRatio": 2.5,
    "maxRiskPerTradePct": 1.0,
    "allowedDirections": ["LONG"],
    "allowedTimeframes": ["15m"]
  }
}
```

### 5.2 AI Translation & Safe Owner Review Workflow
1. Owner enters strategy rules in plain language in `StrategyBuilderScreen` (`apps/web`).
2. `POST /api/v1/strategies/translate` calls `ai-layer` to emit `{ draftParams, draftRuleAst, reverseTranslationPlainEnglish }`.
3. Backend validates the draft strictly via Zod and returns both the AST and a **deterministic plain-English reverse-translation** generated directly from the AST (so the owner verifies exact machine logic).
4. `StrategyBuilderScreen` presents a **review-before-apply preview** (`GEMINI`, `OLLAMA LOCAL`, or `DETERMINISTIC ONLY` badge + reverse-translation + explicit **"Apply to Draft"** action), handling `429 RATE_LIMITED`, `422` AST rejections, and `503 AI_UNAVAILABLE` cleanly without blocking manual Rule AST editing or validation (`POST /api/v1/strategies/validate`).
5. Saving creates a new immutable `strategy_versions` row with `strategies.is_enabled = 0` (**disabled by default**)—the owner must explicitly inspect and toggle `Activate` before evaluation or backtesting, with the active strategy name & version surfaced across Chart Workspace, Analysis Panel, and Signal Details.

---

## 6. Backtesting & Bar-by-Bar Replay Rules (Phase 6)

1. **Strict Subsequent-Bar Fill Realism:** Limit/POI entries execute **only** when a *subsequent* bar after `confirmedAtUtc` trades through the entry price—never retroactively on the setup detection bar.
2. **Conservative Intra-Bar Conflict Resolution:** If a single historical candle spans both `SL` and `TP`, the simulator assumes **worst-case (`SL` triggered before `TP`)** unless lower-timeframe (`15m`) sub-bars deterministically prove `TP` occurred first.
3. **Realistic Cost Model:** Every simulated fill deducts configurable spread, commission/fee bps, and slippage from `costModelJson`.
4. **Grade-Segmented Analytics:** Reports `tradeCount`, `netPnl`, `netPnlPct`, `winRate`, `maxDrawdownPct`, `profitFactor`, `avgWin`, `avgLoss`, and `avgRealizedRR` both overall and grouped by Setup Grade (`A+`, `A`, `B`), bound to `datasetHash` + `strategyVersionId`.
5. **Bar-by-Bar Replay Isolation:** Uses `onCandleClosed` step-by-step against `paper_accounts (is_replay = 1)` with zero import path to `execution/live`.

---

## 7. Golden-Dataset SMC Fixture Suite

Located under `packages/analysis-engine/fixtures/`, versioned JSON OHLCV datasets verify mathematical determinism across releases:
- `trend-bos-ob.json` — clean structural trend + Order Block mitigation
- `eqh-sweep-fvg.json` — equal highs liquidity sweep + displacement + FVG CE fill
- `zero-range-doji.json` — division-by-zero and ATR edge guards
- `simultaneous-sl-tp.json` — conservative intra-bar conflict verification
- `ny-dst-killzones.json` — EST/EDT spring-forward and fall-back session accuracy

Each fixture pairs input UTC candles with hand-verified expected `overlays`, `setups`, and `grades` assertions.

---

## 8. Central Typed `FEATURE_FLAGS` & Phase-Gate Registry

Defined in `packages/contracts/src/feature-flags.ts`, one central registry drives both Fastify route availability and React navigation placeholders (`Planned — Phase X`):

| Flag Key | Phase | Default State | Capability Controlled |
| :--- | :--- | :--- | :--- |
| `LIVE_CHART_MOCK` | Phase 1 | Enabled | Live Chart workspace + `MOCK DATA` adapter + placeholder overlays |
| `VERIFIED_MARKET_DATA` | Phase 2 | Enabled | Binance Public adapter + Overview screen |
| `DETERMINISTIC_SMC_ENGINE` | Phase 3 | Enabled | Real OB/FVG/Liquidity/BOS/CHOCH/Killzones + Signal Details |
| `AI_EXPLANATIONS` | Phase 4 | Enabled | Gemini/Ollama setup rationale & caveat cards |
| `CUSTOM_STRATEGY_BUILDER` | Phase 5 | Enabled | Declarative Rule AST + NL translator + Strategy Builder UI |
| `BACKTEST_REPLAY_PAPER` | Phase 6 | Enabled | Historical simulator, Bar-by-Bar Replay, isolated Paper Trading |
| `JOURNAL_AND_ALERTS` | Phase 7 | Enabled | Trade Journal, PNG/WebP attachments, AI post-trade review, local + Telegram outbound alerts |
| `APPROVAL_EXECUTION` | Phase 8 | Disabled (`Planned — Phase 8`) | Risk Engine tokens, Approval Queue, `LiveExecutionAdapter`, Emergency Close |
| `TURBO_EXECUTION` | Phase 9 | Disabled (`Planned — Phase 9`) | Automated eligible execution under Risk/Tilt/E-Stop bounds |
| `MOBILE_VPS_HARDENING` | Phase 10 | Disabled (`Planned — Phase 10`) | Extended mobile polish + optional hardened VPS deployment |

---

## 9. Vertical-Slice Feature Definition of Done (DoD)

No feature slice is complete until every item passes:

- [ ] **Contracts:** Request/response/event/AST Zod schemas updated in `packages/contracts`
- [ ] **Determinism & Unit Tests:** Pure unit tests and Golden-Dataset fixture checks pass with zero lookahead verified
- [ ] **Backend & Audit:** Fastify route enforces `Cache-Control: no-store` (if mutable/safety), rate limits, and writes immutable `audit_events`
- [ ] **UI & Mobile Ergonomics:** Uses semantic tokens (`DESIGN.md`), WCAG 2.2 AA contrast, keyboard shortcuts, `>= 44×44px` mobile touch targets, and honest caveats
- [ ] **Architectural Boundaries:** `dependency-cruiser` passes with zero forbidden cross-package imports
- [ ] **Security & Docs:** `apps/web/dist` secret scan passes cleanly and affected `docs/*.md` files are updated in the same PR
