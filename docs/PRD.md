# LIQORA — Product Requirements Document (PRD)

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Target User:** Single Owner (Personal Use Only)  
**Deployment Model (v1):** Local-First Responsive Web App + PWA (Desktop & Mobile over Local Network / Tailscale; VPS is a separate future phase)

---

## 1. Product Identity & Purpose

**LIQORA** is a personal-use, local-first AI trading analysis and execution workspace. It connects to verified market data, applies deterministic **Smart Money Concepts (SMC)** and **Inner Circle Trader (ICT)** analytical frameworks to identify Points of Interest (POIs), transparently explains potential trade setups via an AI explanation layer, supports custom strategy authoring, backtesting, and isolated paper trading, and provides strictly gated, user-controlled execution modes.

### Core Design Principles
1. **Deterministic Math First, AI Second:** Market structure, liquidity, Order Blocks, Fair Value Gaps, setup grades, and risk checks are computed by deterministic, repeatable code. AI only translates deterministic facts into plain-language rationales, invalidation summaries, and draft rule definitions.
2. **Safety by Construction:** Live execution is disabled by default. Paper trading and backtesting are structurally incapable of reaching live broker endpoints.
3. **Provenance Honesty:** Mock/sample feeds are always unmistakably labeled `MOCK DATA`. No chart or ticker may be labeled `LIVE` unless fed by a verified, healthy market-data adapter.
4. **Local-First Single-User Simplicity:** Zero multi-tenant SaaS, billing, or public registration complexity in v1.

---

## 2. Scope & Explicit Non-Goals (v1)

### In Scope (Phased Across Phases 1–10)
- Responsive desktop & mobile PWA running on the owner's local machine (`127.0.0.1` default, optional single-user PIN/passphrase for LAN/Tailscale access).
- 9 core screens: Overview, Live Chart, Signal Details, Execution Controls, Strategy Builder, Backtesting, Paper Trading, Trade Journal, Settings.
- Multi-timeframe SMC/ICT deterministic analysis (`15m`, `1h`, `4h`, `1D`).
- Pluggable market-data adapters (Mock first, Binance Public API second, Exness/Forex/Gold after verification).
- AI explanation & plain-language rule-translation layer (Gemini primary + local Ollama fallback).
- Independent deterministic Risk Engine, Tilt/Cooldown Guardrail, and non-overridable Emergency Stop.
- Isolated Backtester (with Bar-by-Bar Chart Replay) and Paper Trading engine.
- Immutable local audit log of signals, approvals, orders, errors, and mode changes.

### Strictly Out of Scope for v1
- Public user registration, login/signup flows, or multi-tenant SaaS accounts.
- Admin panels, role-based access control (RBAC), or team workspaces.
- Subscription plans, billing, invoicing, or payment integrations (cards, Google Pay, JazzCash, Easypaisa, bank transfers).
- Paid cloud hosting or always-on VPS infrastructure (deferred to Phase 10 optional deployment).
- Profit guarantees, certainty claims, or unrestricted autonomous trading.

---

## 3. Markets, Watchlist, Timeframes & Timezones

### 3.1 Target Markets & Integration Targets
- **Asset Classes:** Forex, cryptocurrencies, gold/silver, indices, and commodities — strictly limited to instruments reliably supported by whichever verified provider is connected.
- **Future Integration Targets (Unverified until investigated in Phase 2+):**
  - **Binance:** Primary Phase 2 target via Public Market Data API (zero API keys required for candles/WS).
  - **Exness:** Phase 2b target for Forex/Gold/Indices (requires verifying API/MT5 access model and permissions separately).
  - **TradingView:** Evaluated strictly as a charting library/reference (Apache 2.0 `lightweight-charts` for rendering; market data, charting, and execution remain strictly decoupled).

### 3.2 Default Watchlist & Data Provenance
Every symbol across the watchlist, chart header, signal cards, and order previews must display an explicit data-source badge (`MOCK DATA` vs. verified provider name such as `BINANCE PUBLIC`).

| Symbol | Asset Class | Phase 1 Source | Phase 2 Target Source | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `BTCUSDT` | Crypto | `MOCK DATA` | Binance Public | Live-ready first in Phase 2 |
| `ETHUSDT` | Crypto | `MOCK DATA` | Binance Public | Live-ready first in Phase 2 |
| `SOLUSDT` | Crypto | `MOCK DATA` | Binance Public | Live-ready first in Phase 2 |
| `XAUUSD` | Metals (Gold) | `MOCK DATA` | Exness / Verified FX Feed | Remains `MOCK DATA` until verified |
| `EURUSD` | Forex | `MOCK DATA` | Exness / Verified FX Feed | Remains `MOCK DATA` until verified |
| `NAS100` | Index | `MOCK DATA` | Exness / Verified Index Feed | Remains `MOCK DATA` until verified |

### 3.3 Timeframes & Multi-Timeframe (MTF) Confluence
- **Initial Timeframes:** `15m`, `1h`, `4h`, and `1D`.
- **MTF Confluence:** Compares higher-timeframe (`1D`, `4h`) directional bias, liquidity draws, and key POIs against lower-timeframe (`1h`, `15m`) structure shifts and entry triggers.

### 3.4 Timezone & Session Rules
- **Internal Storage Rule (Strict):** All timestamps, candle `openTime`/`closeTime`, backtest bars, signal events, and audit records are stored strictly in **UTC** (`ISO-8601` / epoch ms). No local timezone offsets may leak into storage or deterministic calculations.
- **Display & Session Calculation Layer:**
  - Default display timezone: `America/New_York` (handling EST/EDT daylight saving automatically via IANA timezone rules).
  - Quick header toggle between `America/New_York`, `Asia/Karachi`, and `UTC`.
- **Tracked Trading Sessions (NY Time):**
  - **Asian Session**
  - **London Session**
  - **NY AM Session**
  - **NY PM Session**
- **ICT Killzones & Key Session Levels (Phase 3 — Deterministic):**
  - Key Reference Levels: `PDH` / `PDL` (Previous Day High/Low), `PWH` / `PWL` (Previous Week High/Low), Asian Range High/Low.
  - Killzone Windows: London Open, NY AM, and NY Silver Bullet windows rendered as deterministic overlays and usable as strategy conditions.

---

## 4. Operating Modes & Governance

| Mode | Default State | Execution Behavior | Safety & Logging Requirements |
| :--- | :--- | :--- | :--- |
| **Signal Mode** | **ON (Default)** | Analyzes market, renders POIs/overlays, fires alerts. Owner executes manually outside LIQORA. | Never sends orders. All signals logged immutably. |
| **Auto-Trading Mode (Master Gate)** | **OFF (Disabled)** | Master prerequisite gate required before Approval or Turbo execution can be armed. | Requires explicit opt-in after completing testing gates. |
| **Approval Mode** | **OFF** | Prepares full order preview (symbol, side, order type, entry, SL, TP, size, estimated risk `$` & `%`, strategy, setup grade, deterministic confirmations, AI rationale/invalidation). | Requires explicit owner **Approve** or **Reject** action before any order is dispatched. |
| **Turbo Mode** | **OFF** | Executes eligible setups without per-trade manual approval. | Unlocked ONLY after extensive testing + explicit opt-in. Strictly bounded by Risk Engine limits, Tilt Guardrail, and non-overridable Emergency Stop. |

- Every mode transition (`oldMode`, `newMode`, `timestampUtc`, `reason`, `source`) is recorded in the immutable audit log.

---

## 5. Functional Requirements

### 5.1 Deterministic SMC/ICT Analysis Engine
- Computes repeatable, testable market events and chart primitives using versioned strategy parameters from Day 1 (e.g., `swingLookback = 5`, `bosMode = 'body_close'`, `chochMode = 'wick' | 'body_close'`, `minFvgSize` in ticks or ATR multiple).
- Core primitives:
  - Market Structure & Swing Highs/Lows
  - Directional Bias (HTF & LTF)
  - Break of Structure (`BOS`) & Change of Character (`CHOCH`)
  - Order Blocks (`OB`) — bullish/bearish, mitigated/unmitigated
  - Fair Value Gaps (`FVG`) — bullish/bearish, fill percentage / inversion status
  - Liquidity Pools (`EQH` / `EQL`, swing liquidity) & Liquidity Sweeps
  - Points of Interest (`POI`), Entry Zones, Invalidation Levels (`SL`), and Target Levels (`TP`)
  - MTF Confluence score & alignment flags
- Phase 1 renders **clearly labeled visual placeholders** on the chart and side panel; Phase 3 replaces placeholders with live deterministic engine outputs.

### 5.2 Deterministic Setup Grading (Phase 3/4)
Every detected setup receives an objective, transparent grade (`A+`, `A`, `B`, or `Skip`) backed by an inspectable boolean checklist, such as:
1. Higher-timeframe (`4h`/`1D`) bias alignment
2. Confirmed liquidity sweep (`PDH`/`PDL`, Asian H/L, or swing pool)
3. Displacement + `BOS`/`CHOCH` confirmation
4. Valid `OB` / `FVG` POI overlap
5. Active ICT Killzone / session window alignment
6. Minimum R:R (`>= 1:2`) satisfied before risk-engine rounding

Setup grades are persisted with every signal, backtest trade, paper trade, and journal entry so performance can be audited by grade.

### 5.3 AI Explanation & Rule-Translation Layer (Phase 4/5)
- **Setup Explanations (Phase 4):** Consumes deterministic engine outputs and produces:
  - Plain-language setup rationale
  - Explicit invalidation conditions (what breaks the thesis)
  - R:R breakdown and confluence summary
  - Qualified model confidence estimate explicitly tied to supporting deterministic evidence (never framed as certainty or guaranteed profit)
- **Custom Rule Translation (Phase 5):** Converts natural-language strategy descriptions into structured, explicit, testable rule AST/JSON parameters for owner review and approval before saving.
- **Provider Abstraction:** Backend-only adapter supporting **Gemini API** (primary) and **Ollama** (local offline fallback). AI has zero access to order execution or risk-limit overrides.

### 5.4 Custom Strategy Builder (Phase 5)
- Ships with the default versioned **SMC/ICT Baseline Strategy** template.
- Owner can describe custom rules in plain language, inspect the generated deterministic conditions, adjust thresholds, save as a named/versioned strategy, enable/disable per symbol/timeframe, and send directly to Backtesting.

### 5.5 Backtesting, Bar-by-Bar Replay & Paper Trading (Phase 6)
- **Backtesting Engine:**
  - Simulates historical strategies with configurable **spread**, **commission/fees**, and **slippage** assumptions.
  - Reports: total trade count, net PnL (`$` and `%`), win rate, profit factor, max drawdown, average win/loss, realized R:R, and breakdown by Setup Grade (`A+`/`A`/`B`).
- **Bar-by-Bar Chart Replay Mode:**
  - Step forward candle-by-candle through historical UTC datasets (displayed in chosen TZ) to practice setup identification and Approval/Manual decisions.
  - Strictly bound to Paper Trading / simulation state; zero path to live execution.
- **Paper Trading Engine:**
  - Virtual account balance and simulated order fills/positions/PnL.
  - Strictly isolated at code, configuration, and adapter boundaries from live broker endpoints.

### 5.6 Trade Journal & Pluggable Alerts (Phase 7)
- **Trade Journal:**
  - Captures UTC timestamps, symbol, timeframe, strategy & version, setup grade, deterministic checklist snapshot, chart screenshot/snapshot, planned vs. actual Entry/SL/TP/R:R, user tags/notes, and AI post-trade review.
- **Alert Dispatcher (Pluggable Channels):**
  - **v1 Local Channels:** In-app toast notifications, configurable audio chime, and browser/PWA notifications.
  - **Phase 7 Remote Channel:** Outbound **Telegram Bot webhook** for mobile push alerts while running LIQORA locally without requiring a VPS.

### 5.7 Planned Screens (9 Total)
1. **Overview:** Active operating mode, system health & feed provenance status, Risk Engine budget/tilt status, watchlist summary, recent signals, open paper/live positions.
2. **Live Chart (Phase 1 Primary View):** Symbol selector with source badge, `15m`/`1h`/`4h`/`1D` selector, TZ toggle (`NY`/`KHI`/`UTC`), watchlist rail, interactive candlestick chart with toggleable SMC/ICT overlays (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, Killzones in Phase 3), and AI Analysis side panel.
3. **Signal Details:** Full inspection of a detected setup—deterministic checklist, setup grade, MTF alignment, AI rationale, invalidation rules, and R:R math.
4. **Execution Controls:** Mode selector (`Signal`, `Approval`, `Turbo`), master Auto-Trading opt-in gate, pending approval queue with full order previews, active positions, and persistent Emergency Stop controls.
5. **Strategy Builder:** Versioned SMC/ICT baseline parameters, plain-language rule translator, structured condition editor, enable/disable toggles.
6. **Backtesting:** Strategy & parameter selector, date range, spread/fee/slippage model, equity curve, drawdown & grade breakdown metrics, and Bar-by-Bar Replay launcher.
7. **Paper Trading:** Isolated virtual balance, simulated open orders/positions, equity/PnL stats, reset controls, and Paper Tilt Guardrail status.
8. **Trade Journal:** Filterable trade log, chart snapshots, execution vs. plan diff, notes, and AI post-trade review.
9. **Settings:** Risk Engine thresholds, Tilt/Cooldown rules, Emergency Stop close-open-positions policy, TZ & session defaults, alert channels (audio/PWA/Telegram), AI provider config, and LAN PIN/Tailscale status.

---

## 6. Risk Guardrails, Tilt Protection & Non-Negotiable Safety Rules

### 6.1 Independent Risk Engine Guardrails
All limits are owner-editable in Settings, stored locally, enforced deterministically by the independent Risk Engine prior to any order, and **never overridable by AI**.

| Guardrail | v1 Default | Enforcement |
| :--- | :--- | :--- |
| **Max Risk per Trade** | `1.0%` of account equity | Rejects or blocks order if `SL` distance × size exceeds cap |
| **Max Concurrent Open Risk** | `2.5%` total across open positions | Blocks new entry if `existingOpenRisk + newTradeRisk > 2.5%` |
| **Max Daily Loss** | `3.0%` | Blocks new entries for remainder of trading day + trips Tilt lock |
| **Max Weekly Loss** | `6.0%` | Blocks new entries for remainder of trading week |
| **Max Concurrent Open Positions** | `3` | Blocks new entries when open count `>= 3` |
| **Minimum Risk-to-Reward (R:R)** | `1:2` (`2.0`) | Rejects setups below minimum R:R |
| **Max Daily Trades** | `5` | Blocks new entries once 5 trades are opened in the current day |
| **Instrument & Session Whitelist** | Verified active symbols / enabled hours | Blocks unverified or disabled instruments/windows |

### 6.2 Tilt / Cooldown Guardrail
- **Phases:** Phase 6 (Paper Trading) and Phase 8/9 (Live Approval & Turbo Execution).
- **Default Trigger:** `3` consecutive losing trades **OR** reaching the `3%` max daily loss limit.
- **Action:** Automatically locks new entries for the rest of the current session (or until the owner completes an explicit manual cooldown override, which is immutably logged).

### 6.3 Non-Negotiable Security, Fail-Safe & Emergency Stop Rules
- **Key Storage & Least Privilege:** API keys reside exclusively on the local backend (never in frontend bundles, `localStorage`/`IndexedDB`, browser screenshots, or logs). Read-only keys for data; minimum trade-only scopes when execution is ever enabled; **never** withdrawal permissions.
- **Fail-Safe Blocking:** Stale or disconnected market-data feeds, ambiguous broker order responses, or any failed Risk Engine check immediately block new orders.
- **Emergency Stop (Kill Switch):** Immediately blocks all new entries across all modes; cannot be overridden by AI or automated strategies. Closing existing open positions on Emergency Stop is controlled by a **separate, explicit configuration toggle** (default: block new entries only, require explicit opt-in or manual action to market-close open positions).
- **Immutable Audit Log:** Every signal, setup grade, risk rejection, approval/rejection decision, order request/response, Emergency Stop trigger, Tilt lock/override, error, and mode change is recorded append-only in local storage.

---

## 7. Phased Delivery Roadmap

| Phase | Milestone Scope | Key Deliverables & Exit Gate |
| :--- | :--- | :--- |
| **Phase 1** | **App Shell & Live Chart Dashboard (Mock)** | Responsive desktop/mobile PWA shell; symbol & `15m/1h/4h/1D` selectors; TZ toggle (`NY`/`KHI`/`UTC`); watchlist; Lightweight Charts candlestick view; clearly labeled SMC/ICT visual placeholders (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`); AI side-panel placeholder; unmistakable `MOCK DATA` badges. |
| **Phase 2** | **First Verified Market-Data Adapter** | Binance Public Market Data adapter (REST history + WS live candles for `BTCUSDT`, `ETHUSDT`, `SOLUSDT`); stale-feed detection; verified provenance badges; Exness/Forex research & Phase 2b adapter plan. |
| **Phase 3** | **Deterministic SMC/ICT & Killzone Overlays** | Pure TS `analysis-engine` producing real `OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, MTF confluence, deterministic Setup Grading (`A+`/`A`/`B`/`Skip`), and **ICT Killzones + `PDH/PDL`/`PWH/PWL`/Asian H/L** overlays. |
| **Phase 4** | **AI Explanation Layer** | Provider-agnostic backend LLM client (Gemini primary + Ollama fallback) translating deterministic setups & grades into plain-language rationale, invalidations, and qualified evidence-backed confidence. |
| **Phase 5** | **Custom Strategy Builder** | Versioned strategy schema, natural-language-to-rule translator with owner review UI, save/toggle/manage named strategies. |
| **Phase 6** | **Backtesting, Replay & Paper Trading** | Historical simulator (spread/fees/slippage + grade analytics), **Bar-by-Bar Chart Replay Mode**, isolated Paper Trading engine, and **Paper Tilt/Cooldown Guardrail**. |
| **Phase 7** | **Trade Journal & Alerts** | Full Trade Journal with chart snapshots and AI post-trade review; pluggable Alert Dispatcher (local toast/chime/PWA + outbound **Telegram Bot webhook**). |
| **Phase 8** | **Approval-Mode Execution** | Independent Risk Engine enforcement, **Live Tilt Guardrail**, full order preview modal, explicit Approve/Reject workflow, Emergency Stop verification, and verified broker `ExecutionAdapter`. |
| **Phase 9** | **Turbo-Mode Execution** | Automated execution for eligible setups ONLY after extensive paper/approval verification, explicit opt-in, hard risk caps, and non-overridable Emergency Stop testing. |
| **Phase 10** | **Mobile Polish & Optional VPS Deployment** | Mobile PWA UX refinements and optional hardened remote VPS deployment guide (separate from v1 local runtime). |

---

## 8. v1 Acceptance & Verification Criteria

1. **Deterministic Repeatability:** Running the Analysis Engine or Backtester twice on identical UTC candle inputs and strategy parameters produces bit-for-bit identical setups, grades, and metrics.
2. **Strict Isolation:** Automated tests prove Paper Trading and Backtesting cannot instantiate or invoke live execution endpoints; `MOCK DATA` badges render whenever a non-verified adapter is active.
3. **Zero Frontend Secret Exposure:** Frontend bundle inspection and network logs show zero API keys, broker secrets, or LLM credentials.
4. **Risk & Emergency Stop Enforcement:** Risk Engine unit/integration tests verify every limit (`1%` trade, `2.5%` concurrent, `3%` daily, `6%` weekly, `3` positions, `1:2` R:R, `5` daily trades), Tilt lock after `3` consecutive losses, and immediate Emergency Stop entry blocking.
5. **Responsive PWA & Timezone Accuracy:** Layout renders cleanly on desktop and mobile viewports; switching between `America/New_York`, `Asia/Karachi`, and `UTC` shifts displayed axis/session labels without mutating stored UTC timestamps.
