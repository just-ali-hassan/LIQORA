# LIQORA — External Integrations & Adapter Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md)

---

## 1. Purpose & Integration Boundaries

**LIQORA** isolates every external data source, charting library, LLM provider, alert channel, and execution broker behind typed interfaces in `packages/contracts`. `apps/web` never communicates directly with external exchanges, LLMs, or webhook endpoints; all external network I/O is owned exclusively by `apps/backend`.

| Integration | Domain | Phase | Auth Scope | Default State |
| :--- | :--- | :--- | :--- | :--- |
| **`MockMarketDataAdapter`** | Seeded QA candles | Phase 1 | None (offline deterministic) | **Enabled** (`MOCK DATA`) |
| **Binance Spot Public** | Market data (REST + WS) | Phase 2 | Keyless public endpoints | Disabled until Phase 2 |
| **Binance Spot Testnet** | Staging execution & reconciliation | Phase 8 | Testnet trade-only key | Required pre-live gate |
| **Exness / FX Spike** | FX, Gold & Indices research | Phase 2b (Spike Complete) | Read-only vs. MT5 sidecar | Deferred (`MOCK DATA` retained in `v0.2.0`; see [ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md)) |
| **Lightweight Charts** | Canvas candlestick & overlay rendering | Phase 1 | Apache 2.0 open source | **Enabled** (charting only) |
| **Gemini API** | Primary AI rationale & rule drafts | Phase 4 | Backend `GEMINI_API_KEY` | Disabled until Phase 4 |
| **Ollama Local** | Offline AI fallback | Phase 4 | `127.0.0.1:11434` (no key) | Fallback chain |
| **Telegram Bot** | One-way outbound notifications | Phase 7 | Backend `TELEGRAM_BOT_TOKEN` | Disabled until Phase 7 |

---

## 2. Deterministic Seeded Mock Market Generator (`MockMarketDataAdapter` — Phase 1)

- **Deterministic Base Generation:** Produces repeatable `15m` OHLCV candle streams from a fixed per-symbol seed so Phase 1 UI, screenshot checks, and automated tests see consistent price structure across restarts.
- **100% Multi-Timeframe Consistency:** `1h`, `4h`, and `1D` candles are mathematically rolled up from the exact seeded `15m` base series (`open = first.open`, `high = max(high)`, `low = min(low)`, `close = last.close`, `volume = sum(volume)`), guaranteeing zero HTF/LTF divergence.
- **Injectable QA Scenarios:** Configurable via `MOCK_SCENARIO` (and dev-mode controls):
  - `normal`: Steady trending/ranging structure.
  - `liquidity_sweep`: Synthesizes equal highs/lows, sweep wick, and displacement to test Phase 1/3 overlays.
  - `stale_dropout`: Simulates a >15s stream silence to verify `STALE` banners and order blocking.
  - `market_closed`: Triggers scheduled session closure on FX/Gold/Index symbols (`MARKET_CLOSED` state).
- **Mandatory Provenance Stamp & Non-Persistence:** Every bar/snapshot emitted carries `{ source: "mock-seeded", isMock: true, feedState, asOfUtcMs }`. Mock bars are **never** persisted to SQLite `candles`.

---

## 3. Binance Spot Public Market Data & Testnet Staging (Phase 2 & Phase 8)

### 3.1 Strict Endpoint & Credential Separation
- **Public Market Data (Phase 2):** Uses keyless public endpoints strictly isolated from authenticated trading endpoints:
  - Primary REST: `https://api.binance.com` (configurable mirror fallback: `https://data-api.binance.vision` for regional resilience)
  - Primary WebSocket: `wss://stream.binance.com:9443`
  - Starter Live Symbols: `BTCUSDT`, `ETHUSDT`, `SOLUSDT` across `15m`, `1h`, `4h`, `1D`
  - **Config-Driven Scope:** Endpoint bases, stream path templates, and symbol filters live in adapter config so USD-M Futures (`fapi.binance.com`) can be added later without modifying `apps/web` or `analysis-engine`.
- **Binance Spot Testnet (Phase 8 Mandatory Staging):**
  - Endpoints: `https://testnet.binance.vision` (REST, strictly allowlisted by `assertAllowedTestnetBaseUrl`) and `wss://testnet.binance.vision/ws` (WS).
  - Implemented in `packages/execution/src/live/binance-testnet-broker.ts` (`BinanceSpotTestnetBroker`) using Node 22 built-in `fetch`, `AbortController` (`10s` order timeout), and `node:crypto` HMAC-SHA256 signing behind injectable `BrokerFetchFn` and `Clock`.
  - Enforces single-use 30s HMAC approval token verification (`verifyApprovalToken`), maps `lq-<ULID>` idempotency keys directly to `newClientOrderId`, handles `UNKNOWN` timeout reconciliation (`GET /api/v3/order?origClientOrderId=...`), supports E-Stop open-order cancel-all (`DELETE /api/v3/openOrders`), and scrubs API keys/secrets/signatures from all logs, errors, and audit records.

### 3.2 Proactive 23-Hour WebSocket Reconnect
Binance enforces a hard 24-hour maximum lifetime on WebSocket connections. `BinancePublicAdapter` schedules a proactive rotation at **`~23 hours` (`82,800s`)**:
1. Opens a replacement WebSocket stream or triggers an immediate REST `/api/v3/klines` backfill covering `[lastClosedOpenTime - 1 bar, now]`.
2. Merges closed candles into the ring buffer, runs continuity validation (zero missing `openTimeUtcMs` steps), and swaps cleanly before the 24h disconnect occurs.

### 3.3 Dynamic Rate-Limit Budget & Backfill Throttler
- **Header Tracking:** Parses `X-MBX-USED-WEIGHT-1M` on every REST response and tracks remaining 1-minute request weight against Binance's published ceiling.
- **75% Headroom Guard:** A token-bucket queue automatically **pauses** non-critical historical backfills whenever 1-minute weight utilization crosses `75%`, preserving guaranteed headroom for live WebSocket gap recovery and Phase 8 order status reconciliation.
- **Backoff on `429` / `418`:** Honors `Retry-After` headers strictly with exponential jittered backoff; repeated `418` bans trip the symbol feed to `STALE` and alert Watchdog.

### Binance 23h Proactive Reconnect & Gap Backfill Sequence

```mermaid
sequenceDiagram
    participant Timer as "23h Rotation Timer"
    participant WS as "Binance WS Stream"
    participant REST as "Binance REST (Budgeted)"
    participant RB as "Ring Buffer and DB"
    participant FH as "Feed Health Monitor"

    Timer->>WS: "Trigger proactive cycle at 23h"
    WS->>WS: "Open fresh WS connection and subscribe klines"
    WS-->>Timer: "Confirm new stream heartbeat"
    Timer->>REST: "Request klines across handoff window (check weight under 75 pct)"
    REST-->>RB: "Upsert closed candles and run continuity check"
    RB-->>FH: "Zero gaps confirmed -> maintain HEALTHY"
    WS->>WS: "Close legacy WS cleanly before 24h drop"
```

---

## 4. Central Symbol Normalization, `exchangeInfo` Sync & Clock-Drift Guard

### 4.1 Symbol Normalization
- Maps provider-specific instrument names (`BTCUSDT`, `XAUUSDm`, `XAUUSDc`, `EURUSD.raw`) to canonical LIQORA symbols (`BTCUSDT`, `XAUUSD`, `EURUSD`) inside a central `SymbolMapper` per adapter.

### 4.2 `exchangeInfo` Instrument Sync
- At backend boot (and once every `24h`), `BinancePublicAdapter` queries `GET /api/v3/exchangeInfo` for active watchlist symbols and upserts `instruments` in SQLite:
  - `PRICE_FILTER.tickSize` → `tick_size` & `price_scale`
  - `LOT_SIZE.stepSize` → `step_size` & `qty_scale`
  - `session_profile` → `CRYPTO_24_7`
- Ensures Risk Engine quantity rounding and Approval Token `payloadHash` canonical decimals always match live exchange filter rules.

### 4.3 Server-Time Clock-Drift Guard (`GET /api/v3/time`)
Runs at adapter startup and periodically every `5 minutes`:

| Drift Threshold (`\|localUtcMs - serverUtcMs\|`) | System Action |
| :--- | :--- |
| `<= 1,000 ms` | Healthy; zero action. |
| `> 1,000 ms` and `<= 1,500 ms` | Watchdog enters `DEGRADED`, writes `ClockDriftWarning` to `audit_events`, and alerts UI. |
| `> 1,500 ms` | **Hard-blocks** Phase 8 signed live order submission (`CLOCK_DRIFT_BLOCK`) until local NTP clock sync restores drift `<= 1,000 ms` (prevents `-1021` timestamp rejections and candle boundary skew). |

---

## 5. Exness / Forex / Gold Verification Spike (Phase 2b)

> **Spike Outcome (Slice 2C):** Completed in [ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md). **Decision:** **NO-GO** for live Exness/FX feed activation in Phase 2 (`v0.2.0`); `XAUUSD`, `EURUSD`, and `NAS100` remain explicitly on `MockMarketDataAdapter` (`MOCK DATA` provenance), while `MarketDataAdapter` and `HybridMarketDataRouter.additionalAdapters` provide the zero-refactor drop-in boundary for a future opt-in MT5 sidecar or FX API adapter.

### 5.1 Decoupled Verification Strategy
Read-only FX, Metals, and Index data (`XAUUSD`, `EURUSD`, `NAS100`) is evaluated independently from Exness trade execution so Signal Mode charting can be validated without enabling live broker trading.

Two integration candidates were evaluated during the Phase 2b spike (full matrix and ToS/security analysis in [ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md)):
- **Path A — Isolated Windows MT5 Python Sidecar:** Disabled by default (`MT5_SIDECAR_ENABLED=false`); runs strictly on `127.0.0.1` behind `MarketDataAdapter` and `ExecutionAdapter` with a per-launch 256-bit shared token and `5s` data / `10s` order `AbortController` timeouts (`ARCHITECTURE.md §14`). Requires local MT5 Windows desktop terminal + Exness login; Exness MT5 uses `UTC+0`, suffixes `m`/`c`, and `USTEC`/`USTECm` for Nasdaq 100.
- **Path B — Standalone Verified FX/Metals Feed:** Dedicated read-only market-data API (e.g., Twelve Data / OANDA Practice) for `XAUUSD`, `EURUSD`, `NAS100` in Signal Mode while execution remains manual or evaluated separately.

### 5.2 Phase 2b Spike Findings & Pre-Activation Verification Checklist
- [x] **Technical Spike Complete ([ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md)):** Evaluated official Exness/MT5 Windows IPC constraints, ToS/credential boundaries, `USTEC`/`XAUUSDm`/`EURUSDm` symbol mapping, Exness `UTC+0` server time, and alternative read-only FX APIs; confirmed `XAUUSD`, `EURUSD`, and `NAS100` stay on `MockMarketDataAdapter` for `v0.2.0`.
- [ ] *(Pre-activation gate if Path A/B is enabled later)* Verify live account-type symbol suffix mapping (`XAUUSDm`, `XAUUSDc`, `EURUSDm`, `USTECm` → canonical `XAUUSD`, `EURUSD`, `NAS100`).
- [ ] *(Pre-activation gate)* Verify DST-aware `America/New_York` weekend & daily rollover `MARKET_CLOSED` schedules so quiet rollover windows never trigger false `STALE` warnings.
- [ ] *(Pre-activation gate)* Verify tick size, contract multiplier, and lot step alignment in `instruments`.
- [ ] *(Pre-activation gate)* Execute sidecar hang/kill fault-injection test proving Fastify remains responsive and immediately fails closed to `STALE` / `UNKNOWN`.

---

## 6. TradingView Integration Boundary (Charting Only)

- **Strict Scope:** TradingView integration in LIQORA consists solely of open-source **TradingView Lightweight Charts (Apache 2.0)** inside `apps/web/src/charting` paired with custom canvas Series Primitives for SMC/ICT overlays.
- **License Compliance:** Preserve Apache 2.0 `NOTICE`, keep TradingView `attributionLogo` enabled on the chart canvas, and list TradingView attribution + link (`https://www.tradingview.com/`) in Settings → About & Licenses.
- **Explicit Exclusions (v1):** No TradingView data scraping, no locked TradingView embed widgets, no proprietary Advanced Charts library, and no unverified TradingView webhook auto-execution.

---

## 7. AI Provider Integrations (Phase 4 & 5 — Gemini Primary + Ollama Fallback)

### 7.1 Provider Chain & Configuration
1. **Gemini API (Primary):** Configured via `GEMINI_MODEL` (default `gemini-2.5-flash`) + backend-only `GEMINI_API_KEY`. Requests strict JSON-schema structured output (`responseMimeType: "application/json"`).
2. **Ollama Local (Fallback):** Configured via `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434`) and `OLLAMA_MODEL` (default `qwen2.5:7b` or `llama3.1:8b`) with JSON-format enforcement.
3. **`DETERMINISTIC_ONLY` Fallback:** Engaged seamlessly whenever both providers fail or trip breakers.

### 7.2 Strict Grounding & Non-Fabrication Invariant
- Prompts pass **pre-computed deterministic levels** from `packages/analysis-engine` (Entry, SL, TP1/TP2, Invalidation, R:R, Setup Grade, rule checklist).
- The LLM is strictly forbidden from modifying or inventing numeric trade levels; Zod validation accepts only narrative rationale, invalidation explanation, caveat reinforcement, or draft strategy rule ASTs (`is_enabled = 0`).

### 7.3 Timeouts, Circuit Breakers, Versioning & Cost Controls
- **Per-Call Timeout:** `AI_REQUEST_TIMEOUT_MS=15000` (`15s` hard `AbortController` timeout).
- **Circuit Breaker:** `5` consecutive or rolling failures in `2 minutes` opens the provider breaker for `60s`, followed by a single half-open probe.
- **Prompt Versioning & Explanation Cache:** Prompt templates carry explicit version IDs (`setup-explain-v1`, `rule-translate-v1`, `journal-review-v1`). Setup explanations are cached in SQLite (`signals.ai_rationale_json`) keyed by **`(signalId, promptVersion)`** (and `inputHash`), ensuring revisiting a setup never triggers duplicate API calls.
- **Local Daily Budget Cap:** Enforces `AI_DAILY_CALL_CAP` (default `200` calls/day) and max token bounds per request; records provider latency and token usage telemetry without ever logging keys or sensitive data.

---

## 8. Telegram Bot Outbound Alert Integration (Phase 7)

- **Strictly One-Way Outbound:** Calls `POST https://api.telegram.org/bot<TOKEN>/sendMessage` solely for push notifications. Zero inbound webhooks, zero `getUpdates` polling, and zero remote trade approvals—all execution approvals remain inside the authenticated LIQORA PWA.
- **Alert Types:** High-grade Setup Detected (`A+` / `A`), Approval Waiting, Order Filled / Rejected, Feed `STALE`, Watchdog `CRITICAL`, Emergency Stop Engaged, Tilt Lock Engaged.
- **Anti-Storm Deduplication & Cooldown:**
  - Setup/Order events deduplicated by `signalId` / `clientOrderId`.
  - Feed/Health transitions deduplicated with a per-`(eventType, symbol)` cooldown (`60s` default) to prevent alert storms during flapping connectivity.
- **Payload Scrubbing:** Strips exact account equity, dollar balances, API keys, and host/Tailscale URLs—sending only symbol, timeframe, grade/direction, event summary, and relative screen reference.

---

## 9. Normalized Provider Error Mapping

| Upstream Error / Condition | Provider | LIQORA Internal Code | Automated System Action |
| :--- | :--- | :--- | :--- |
| HTTP `429` / `418` (`Retry-After`) | Binance | `RATE_LIMITED` | Pause backfills, honor `Retry-After` + jittered backoff; trip `STALE` if stream impacted |
| Code `-1021` (Timestamp outside recvWindow) | Binance | `CLOCK_DRIFT_BLOCK` | Run `/api/v3/time` drift check; block signed orders if `|drift| > 1500ms` |
| WS drop or >15s silence during open market | Binance / MT5 | `FEED_STALE` | Mark symbol `STALE`, block new entries, reconnect + REST gap backfill |
| HTTP `429` / `5xx` / `15s` timeout | Gemini | `AI_UNAVAILABLE` | Increment breaker (`5/2m`), route to Ollama fallback, never block deterministic UI |
| `ECONNREFUSED` on `127.0.0.1:11434` | Ollama | `AI_UNAVAILABLE` | Degrade cleanly to `DETERMINISTIC_ONLY` mode |
| `5s` data / `10s` order `AbortController` timeout | MT5 Sidecar | `FEED_STALE` / `UNKNOWN_ORDER_LOCK` | Trip feed `STALE` or mark order `UNKNOWN` + global entry lock; Fastify non-blocking |
| HTTP `429` / network error on `sendMessage` | Telegram | `AlertDeliveryFailed` (audit) | Log error, surface local in-app toast fallback; never impact trading or risk |

---

## 10. Integration Environment Variables Summary

| Variable | Secret? | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `MOCK_SCENARIO` | No | `normal` | Selects deterministic mock scenario (`normal`, `liquidity_sweep`, `stale_dropout`, `market_closed`) |
| `BINANCE_PUBLIC_ENABLED` | No | `false` | Enables keyless read-only `BinancePublicAdapter` for `BTCUSDT`, `ETHUSDT`, `SOLUSDT` |
| `BINANCE_REST_BASE_URL` | No | `https://api.binance.com` | Primary Spot REST base (mirror override supported) |
| `BINANCE_WS_BASE_URL` | No | `wss://stream.binance.com:9443` | Primary Spot WS stream endpoint |
| `BINANCE_TESTNET_ENABLED` | No | `false` | Routes Phase 8 staging execution tests to `testnet.binance.vision` |
| `GEMINI_MODEL` | No | `gemini-2.5-flash` | Primary structured-JSON Gemini model |
| `OLLAMA_BASE_URL` | No | `http://127.0.0.1:11434` | Local Ollama endpoint |
| `OLLAMA_MODEL` | No | `qwen2.5:7b` | Local fallback model |
| `AI_REQUEST_TIMEOUT_MS` | No | `15000` | Per-request LLM timeout |
| `AI_DAILY_CALL_CAP` | No | `200` | Daily local AI call cap |
| `MT5_SIDECAR_ENABLED` | No | `false` | Enables optional `127.0.0.1` MT5 sidecar adapter |
| `GEMINI_API_KEY` | **Yes (Backend-Only)** | Unset | Gemini API credential (`.env.local` in Phases 4–7) |
| `TELEGRAM_BOT_TOKEN` | **Yes (Backend-Only)** | Unset | Outbound Telegram Bot token (`.env.local` in Phase 7) |
| `TELEGRAM_CHAT_ID` | **Yes (Backend-Only)** | Unset | Target owner Telegram chat ID |
| *Live Exchange Key/Secret (Phase 8)* | **Yes (DPAPI Vault)** | Unset | Stored strictly in OS Credential Manager / DPAPI |
