# ADR-014 & Phase 2b Spike Report — Exness / FX & Index Feed Evaluation (`XAUUSD`, `EURUSD`, `NAS100`)

**Document Version:** 1.0  
**Status:** Accepted (Phase 2b Spike Complete — **NO-GO** for Live FX Feed in `v0.2.0`; **GO** for Pluggable Boundary + `MOCK DATA` Retention)  
**Date:** 2026-12-13  
**Related Specs:** [INTEGRATIONS.md](./INTEGRATIONS.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md)

---

## 1. Context & Spike Scope

LIQORA's starter watchlist spans six instruments across two distinct market microstructures:
1. **24/7 Spot Crypto (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`)** — Verified in Phase 2 (`v0.2.0`) via keyless `BinancePublicAdapter` (`BINANCE_PUBLIC_ENABLED=true`).
2. **Scheduled-Session FX, Metals & Indices (`XAUUSD`, `EURUSD`, `NAS100`)** — Currently served by deterministic `MockMarketDataAdapter` (`source: "mock-seeded"`, `isMock: true`).

This read-only technical spike evaluates viable feed paths for `XAUUSD`, `EURUSD`, and `NAS100` against LIQORA's local-first Windows architecture, strict zero-credential-leak rules, `MarketDataAdapter` contract, and 3-state `FeedHealth` (`HEALTHY | MARKET_CLOSED | STALE`) semantics.

### Strict Spike Guardrails Observed
- Zero live Exness or broker credentials requested, configured, or stored.
- Zero new npm/pnpm dependencies added.
- Zero fabricated live FX prices; `XAUUSD`, `EURUSD`, and `NAS100` remain explicitly on `MockMarketDataAdapter` (`MOCK DATA` provenance) for `v0.2.0`.

---

## 2. Options Evaluated & Trade-Off Matrix

### Option A — Exness via Local Windows MetaTrader 5 Python Sidecar (`exness-mt5`)
Exness does **not** expose a generic, unauthenticated public REST or WebSocket market-data endpoint comparable to Binance Spot Public. Accessing Exness pricing requires either a verified account-specific Exness API entitlement or the standard MetaQuotes **`MetaTrader5` Python package** communicating via Windows Inter-Process Communication (IPC) with a running **MT5 desktop terminal** logged into an Exness server.

- **Pros:**
  - Exact broker candle history, spread behavior, tick sizes, and instrument specs matching a real Exness account (`XAUUSD` / `XAUUSDm`, `EURUSD` / `EURUSDm`, `USTEC` / `USTECm`).
  - Exness MT5 servers operate on **`UTC+0`** (avoiding `GMT+2`/`GMT+3` DST shifts present on some other MT5 brokers, though a future adapter should still normalize explicitly to UTC epoch ms).
  - Aligns with [ARCHITECTURE.md §14](./ARCHITECTURE.md#14-optional-exness--mt5-sidecar-boundary) (`127.0.0.1` loopback HTTP/WS sidecar, per-launch 256-bit bearer token, `5s`/`10s` `AbortController` timeouts).
- **Cons & Constraints:**
  - **Heavy Windows Runtime Coupling:** Requires the proprietary MT5 Windows GUI desktop terminal installed, open, and authenticated continuously on the host, plus a Python runtime (`MetaTrader5` + `uvicorn`/`fastapi` or `aiohttp`) alongside Node 22.
  - **Authentication & ToS Exposure:** Requires active Exness account credentials in the MT5 terminal even for read-only bars; automated high-frequency scraping or redistribution outside the terminal context violates broker Client Agreements / ToS.
  - **Symbol Naming Divergence:** Exness Standard accounts append `m` (`XAUUSDm`, `EURUSDm`, `USTECm`), Cent accounts append `c` (`XAUUSDc`), and Nasdaq 100 is named **`USTEC`** / `USTECm` rather than `NAS100`, requiring strict per-account-type `SymbolMapper` translation.
  - **Polling / Push Semantics:** The `MetaTrader5` Python library is synchronous IPC pull (`copy_rates_from_pos`, `symbol_info_tick`), meaning the sidecar must run an internal poll loop (e.g., `250–1000ms` ticks / `15m` closed-bar boundary check with `start_pos = 1` to avoid unclosed bar repainting) and push updates over local WS to Fastify.

### Option B — Standalone Read-Only FX / CFD Market Data APIs
Evaluated neutral developer APIs (e.g., **Twelve Data Basic**, **Finnhub Free**, **OANDA v20 Practice/Demo**):

| Provider | Asset Coverage (`XAUUSD`, `EURUSD`, `NAS100`) | Free-Tier Transport & Rate Limits | Key / Auth & ToS Trade-Offs |
| :--- | :--- | :--- | :--- |
| **Twelve Data (Basic Free)** | Supports FX (`EUR/USD`), Metals (`XAU/USD`), and Indices | REST capped at **800 credits/day** (8 credits/min); WS trial capped at **8 symbols** and restricted to designated trial symbols | Requires backend `TWELVE_DATA_API_KEY`; free WS trial list limits full custom symbol streaming; 800 req/day is tight across multi-timeframe backfills (`15m`, `1h`, `4h`, `1D`) |
| **Finnhub (Free Personal)** | Good `EURUSD`; free-tier spot `XAUUSD` and `NAS100` CFD/index coverage is restricted | **60 REST req/min**; WS up to **50 symbols** | Requires backend `FINNHUB_API_KEY`; insufficient free coverage for `XAUUSD` + `NAS100` CFDs without paid tier |
| **OANDA (v20 Practice / Trial)** | Native `EUR_USD`, `XAU_USD`, `NAS100_USD` / `US_TECH_100` | HTTP chunked streaming + v20 REST; standalone Exchange Rates API is a **7-day trial** only (practice requires demo brokerage account) | Requires OANDA Practice account token + broker-specific pricing vs. Exness; no permanent keyless public tier |

- **Cons:** Every viable neutral FX/Metals/Index provider either requires a per-user API key/demo brokerage account, enforces tight daily credit caps that conflict with multi-timeframe backfill + gap recovery, or lacks free-tier `XAUUSD` + `NAS100` parity with Exness.

### Option C — Defer Live FX/Index Integration; Retain `MockMarketDataAdapter` for `v0.2.0` + Harden Router Boundary
Keep `XAUUSD`, `EURUSD`, and `NAS100` explicitly on `MockMarketDataAdapter` (`source: "mock-seeded"`, `isMock: true`, `MOCK DATA` badges and canvas watermark) throughout Phase 2, while ensuring `MarketDataAdapter` and `HybridMarketDataRouter` accept any future FX/Metals/Index adapter cleanly via configuration without core refactoring.

---

## 3. Technical, Security & ToS Boundary Assessment

| Dimension | Assessment & Mandatory Guardrails |
| :--- | :--- |
| **Live Lock (`LIVE_TRADING_ENABLED`)** | Remains strictly `false` at boot. Read-only FX feed spikes or future Signal Mode FX adapters have **zero** path to `LiveExecutionAdapter` or MT5 order routing (`order_send` is disabled/absent in read-only data adapters). |
| **Credential Isolation** | Zero broker logins, investor passwords, or third-party FX API keys live in `apps/web`, `VITE_*`, SQLite `settings`/`audit_events`, or Pino logs. Any future Option B API key uses backend-only `.env.local`; any future Option A MT5 sidecar runs authenticated locally inside the MT5 desktop terminal with **read-only market watch** and an ephemeral 256-bit loopback bearer token between Fastify and `127.0.0.1` (`AUTHENTICATION_AND_SECURITY.md §10`). |
| **Loopback & Timeout Isolation** | Future MT5 sidecar must bind strictly to `127.0.0.1` (never `0.0.0.0`), enforce `5s` `AbortController` timeouts on data fetches, and trip `FeedHealthMonitor` to `STALE` immediately on timeout/hang so Fastify never stalls (`ARCHITECTURE.md §12, §14`). |
| **Symbol & Scale Normalization** | Canonical LIQORA watchlist symbols remain `XAUUSD` (`priceScale: 2`, `qtyScale: 2`), `EURUSD` (`priceScale: 5`, `qtyScale: 2`), `NAS100` (`priceScale: 2`, `qtyScale: 2`). Any future Exness adapter must map `XAUUSDm`/`XAUUSDc` → `XAUUSD`, `EURUSDm` → `EURUSD`, and `USTEC`/`USTECm` → `NAS100` inside a dedicated `SymbolMapper` (`INTEGRATIONS.md §4.1`). |
| **Timezone & `MARKET_CLOSED` Semantics** | Internally all timestamps remain strict UTC epoch ms (`*_utc_ms`). Unlike `CRYPTO_24_7`, `XAUUSD`/`EURUSD` (`FX_NY_5PM`: closed Friday `17:00 America/New_York` through Sunday `17:00 America/New_York`, plus daily rollover quiet/maintenance windows) and `NAS100` (`CME_INDEX`: closed Friday `17:00 ET` through Sunday `18:00 ET`, plus daily `17:00–18:00 ET` halt) must implement DST-aware `America/New_York` `SessionCalendar.isMarketOpen(utcMs)` so `FeedHealthMonitor` transitions cleanly to `MARKET_CLOSED` without false `STALE` alerts. |
| **Provenance Honesty** | Until a future FX adapter is explicitly configured, enabled, and verified, `XAUUSD`, `EURUSD`, and `NAS100` must unconditionally report `{ source: "mock-seeded", isMock: true }` and render `MOCK DATA` badges + watermark across Live Chart, Watchlist, and Overview. |

---

## 4. Contract Fit & Minimal Slice 2C Refinement

Review of `packages/market-data` confirmed that `BinancePublicAdapter` already aligns with `MarketDataAdapter` and `FeedHealthMonitor`, while two small non-breaking refinements in `packages/market-data` allow any future FX adapter (`ExnessMt5SidecarAdapter` or `FxRestWsAdapter`) to drop in with zero router refactoring:

1. **`MarketDataAdapter` (`packages/market-data/src/types.ts`):** Added optional routing and diagnostics properties already implemented by `BinancePublicAdapter`:
   - `readonly supportedSymbols?: readonly string[]`
   - `supportsSymbol?(symbol: string): boolean`
   - `getLastBackfillUtcMs?(): number | null`
2. **`HybridMarketDataRouter` (`packages/market-data/src/router.ts`):** Added optional `additionalAdapters?: readonly RegisteredMarketAdapter[]` to `HybridMarketDataRouterOptions`:
   - Preserves existing `{ mockAdapter, binanceAdapter, binanceEnabled }` behavior identically.
   - Enables per-symbol routing (`resolveAdapter`), combined `getTransportHealth()`, `/api/v1/market/providers` reporting (`listProviders()`), and graceful `close()` for future FX/Metals/Index adapters.
   - Covered by deterministic unit tests in `packages/market-data/src/__tests__/router.test.ts`.

---

## 5. Recommendation & Go / No-Go Decision

| Decision Item | Outcome | Rationale |
| :--- | :--- | :--- |
| **Phase 2 (`v0.2.0`) Live Exness / FX Feed** | **NO-GO (Deferred)** | No keyless public Exness feed exists; MT5 requires a running Windows terminal + logged-in broker session; free third-party FX/CFD APIs lack unrestricted `XAUUSD` + `NAS100` streaming without API keys or tight credit caps. |
| **Phase 2 (`v0.2.0`) Watchlist & Provenance** | **GO (`MOCK DATA`)** | Keep `BTCUSDT`, `ETHUSDT`, `SOLUSDT` on `BinancePublicAdapter` (`BINANCE PUBLIC` / `VERIFIED`) and keep `XAUUSD`, `EURUSD`, `NAS100` explicitly on `MockMarketDataAdapter` (`MOCK DATA` / `isMock: true`). |
| **Recommended Future Path (Post-Phase 3+)** | **Dual-Option Readiness** | 1. **Primary Broker-Exact Path (Option A):** Build an opt-in `127.0.0.1` Windows Python MT5 read-only sidecar behind `MT5_SIDECAR_ENABLED=true` once the Captain chooses to run a local Exness demo/read-only MT5 terminal.<br>2. **Lightweight API Path (Option B):** Or plug a user-supplied read-only FX API adapter (`Twelve Data` / `OANDA Practice`) into `HybridMarketDataRouter.additionalAdapters` with a DST-aware `America/New_York` `SessionCalendar`. |

### Mandatory Pre-Activation Checklist Before Enabling Any Future FX Adapter
- [ ] Dedicated `SymbolMapper` covering account suffixes (`m`, `c`, `.raw`) and index aliases (`USTEC` → `NAS100`).
- [ ] DST-verified `America/New_York` `SessionCalendar` unit tests (`EST ↔ EDT` spring-forward & fall-back) proving `MARKET_CLOSED` suppresses false `STALE` alerts.
- [ ] `instruments` SQLite metadata verified for `XAUUSD`, `EURUSD`, and `NAS100` (`tick_size`, `step_size`, `price_scale`, `qty_scale`).
- [ ] Sidecar hang/kill fault-injection test (`5s` `AbortController` timeout) proving Fastify stays non-blocking and fails closed to `STALE`.
- [ ] Zero broker credentials in `apps/web`, `VITE_*`, SQLite, or logs; `LIVE_TRADING_ENABLED=false` enforced until Phase 8.
