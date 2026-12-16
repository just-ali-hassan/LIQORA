# LIQORA — REST & WebSocket API Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md) | [DATABASE.md](./DATABASE.md)

---

## 1. Purpose & API Design Principles

This specification defines the REST (`/api/v1/*`) and multiplexed WebSocket (`/ws`) contract between the **LIQORA** React/PWA frontend (`apps/web`) and the local Fastify backend (`apps/backend`).

1. **Single-Origin Contract:** All REST and `/ws` traffic runs on the same local Fastify port (`LIQORA_PORT`, default `8787`), avoiding CORS complexity and keeping `httpOnly` LAN cookies same-origin.
2. **Contract-First Validation:** Every request body, query parameter, path parameter, and response payload is backed by Zod schemas in `packages/contracts` via `fastify-type-provider-zod`.
3. **Physical Route Isolation:** Paper trading (`/api/v1/paper/*`) and live execution (`/api/v1/live/*`, `/api/v1/approvals/*`) live on physically separate route namespaces—never a single `/orders` endpoint parameterized by an environment flag.
4. **Server-Side Safety Enforcement:** Asymmetric confirmation phrases, Risk Engine checks, Emergency Stop locks, and `LIVE_TRADING_ENABLED` route guards are enforced strictly on the backend regardless of UI state.

---

## 2. Core Conventions, Envelopes, Provenance & Caching

### 2.1 Uniform Response Envelope

All REST responses (excluding binary attachment downloads) return JSON wrapped in a consistent envelope:

**Success (`2xx`):**
```json
{
  "ok": true,
  "data": {},
  "meta": {
    "requestId": "req_01JEZ9W8R0A7V5T4Q3N2M1K0J9",
    "serverTimeUtcMs": 1765480000000,
    "nextCursor": "cur_01JEZ9W8R0A7V5T4Q3N2M1K0J8"
  }
}
```

**Error (`4xx` / `5xx`):**
```json
{
  "ok": false,
  "error": {
    "code": "RISK_REJECTED",
    "message": "Order rejected by Risk Engine: minimum 1:2 R:R not met.",
    "details": {
      "failedRules": ["MIN_RR_RATIO"]
    },
    "requestId": "req_01JEZ9W8R0A7V5T4Q3N2M1K0J9"
  }
}
```

### 2.2 Mandatory Data Provenance Block

Every market-data, overlay, watchlist item, and signal payload **must** embed a provenance block so the UI can never mislabel mock or stale data as live:

```json
{
  "source": "mock-seeded",
  "isMock": true,
  "feedState": "HEALTHY",
  "asOfUtcMs": 1765480000000
}
```
- `source`: Adapter ID (`"mock-seeded"`, `"binance-public"`, `"exness-mt5"`).
- `isMock`: Boolean (`true` whenever `provenance === 'MOCK'`).
- `feedState`: `"HEALTHY" | "MARKET_CLOSED" | "STALE"`.
- `asOfUtcMs`: UTC epoch ms of the latest verified bar/tick.

### 2.3 Pagination & Range Queries

| Query Pattern | Parameters | Endpoints |
| :--- | :--- | :--- |
| **Opaque Cursor Pagination** | `cursor` (optional string), `limit` (`1..100`, default `50`) | `signals`, `audit`, `journal`, `backtests`, `backtests/:id/trades`, `paper/orders`, `paper/fills`, `live/orders`, `approvals` |
| **UTC Time-Range Query** | `fromUtcMs`, `toUtcMs`, `limit` (`1..1000`, default `500`) | `market/candles` |

### 2.4 Mandatory `Cache-Control` Policy

- **`Cache-Control: no-store`** is mandatory on every response under:
  - `/api/v1/system/*`
  - `/api/v1/safety/*`
  - `/api/v1/risk/*`
  - `/api/v1/paper/*`
  - `/api/v1/live/*`
  - `/api/v1/execution/*`
  - `/api/v1/approvals/*`
  - `/api/v1/turbo/*`
  - `/api/v1/auth/*`
  - `/api/v1/settings/*`
  - `/api/v1/snapshots/*`
  - `/api/v1/analysis/*`
  - `/api/v1/signals/*`
  - `/api/v1/strategies/*`
  - `/api/v1/backtests/*`
  - `/api/v1/replay/*`
  - `/api/v1/journal/*`
  - `/api/v1/attachments/*`
  - `/api/v1/alerts/*`
  - `/api/v1/alert-rules/*`
  *(Ensures the PWA Service Worker never serves stale safety, risk, journal, alert, or order state.)*
- **`GET /api/v1/attachments/:id`:** Returns `Cache-Control: no-store`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox`.

### 2.5 Zero-Secret Serialization & Error Sanitization
- Settings and provider-status routes **never** return raw API keys, passphrases, or tokens—only masked/boolean metadata (`{ configured: boolean, permissionScope: string, lastVerifiedUtcMs: number | null }`).
- Global Fastify error handlers scrub stack traces, local file paths, environment variables, and upstream `Authorization` / `X-MBX-APIKEY` headers before returning JSON.

---

## 3. Payload Caps, Rate Limits & Strict Idempotency

### 3.1 Payload Size Caps
- **Global JSON Default:** `256 KB` (`262,144` bytes). Requests exceeding this return `413 Payload Too Large`.
- **Attachment Upload Route Only (`POST /api/v1/journal/:entryId/attachments`):** `10 MB` (`10,485,760` bytes) multipart cap, enforcing PNG/WebP magic-byte verification and ULID-only filenames.

### 3.2 Targeted Endpoint Rate Limits

| Endpoint Group | Limit | Behavior on Exceed |
| :--- | :--- | :--- |
| `POST /api/v1/auth/pin` | `5 req / 5 min` per IP | `429 RATE_LIMITED` + progressive lockout + audit event |
| `POST /api/v1/system/backups` | `10 req / min` | `429 RATE_LIMITED` (`Retry-After`) |
| AI Triggers (`explain`, `translate`, `review`) | `10 req / min` | `429 RATE_LIMITED` (`Retry-After`) |
| Compute-Heavy Backtests (`POST /api/v1/backtests`) | `10 req / min` | `429 RATE_LIMITED` (`Retry-After`) |
| Order, Approval & Safety-Reducing Mutations | `20 req / min` | `429 RATE_LIMITED` (`Retry-After`) |
| `POST /api/v1/safety/emergency-stop` | **EXEMPT (Unlimited)** | Never throttled—kill switch always executes immediately |
| General Read Routes | `120 req / min` | `429 RATE_LIMITED` |

### 3.3 Strict `Idempotency-Key` Semantics
- Required HTTP header `Idempotency-Key: lq-<ULID>` on:
  - `POST /api/v1/paper/orders`
  - `POST /api/v1/approvals` (header or body `idempotencyKey`)
  - `POST /api/v1/approvals/:id/approve`
  - `POST /api/v1/execution/emergency-close`
  - `POST /api/v1/live/emergency-close`
- Maps 1:1 to `clientOrderId` (`UNIQUE` in SQLite).
- **Exact Replay (same key + identical canonical `payloadHash`):** Returns `200 OK` with the existing persisted record; never re-submits to paper or live execution.
- **Conflicting Replay (same key + different `payloadHash`):** Returns `409 Conflict` with error code `PAYLOAD_MISMATCH`.

---

## 4. Error Code Catalog

| Error Code | HTTP Status | Trigger Condition | Expected UI / Client Handling |
| :--- | :--- | :--- | :--- |
| `VALIDATION_ERROR` | `400` | Request fails Zod schema validation | Highlight invalid fields from `details.issues` |
| `CONFIRMATION_REQUIRED` | `400` | Missing or wrong `confirmationPhrase` on safety-reducing action | Prompt user to enter exact required phrase |
| `UNAUTHORIZED` | `401` | Missing, invalid, or expired LAN session cookie | Redirect/prompt PIN authentication modal |
| `LIVE_LOCKED` | `403` | Request hits `/api/v1/live/*` or `/api/v1/approvals/*` while `LIVE_TRADING_ENABLED !== true` or Auto-Trading gate OFF | Keep live controls locked; display lock reason |
| `NOT_FOUND` | `404` | Target ID or route does not exist | Render empty/not-found state |
| `DUPLICATE_ORDER` | `409` | Conflicting active order constraint | Refresh order list |
| `PAYLOAD_MISMATCH` | `409` | `Idempotency-Key` reused with altered body OR token `payloadHash` mismatch | Abort and request fresh preview |
| `TOKEN_EXPIRED` | `409` | Single-use 30s Risk Engine approval token expired or consumed | Re-verify risk and request fresh approval |
| `RISK_REJECTED` | `422` | Deterministic Risk Engine check failed (`details.failedRules[]`) | Display violated risk rules clearly |
| `MARKET_CLOSED` | `422` | Instrument currently in scheduled `MARKET_CLOSED` window | Block order UI; show next open time |
| `EMERGENCY_STOP_ACTIVE` | `423` | Emergency Stop engaged (`risk_state.emergency_stop_engaged = 1`) | Show persistent crimson banner; block entries |
| `TILT_LOCKED` | `423` | Tilt cooldown active (`3` consecutive losses or `3%` daily loss) | Display cooldown expiry or hold-to-override path |
| `UNKNOWN_ORDER_LOCK` | `423` | Unresolved `UNKNOWN` live order blocks all new entries | Direct owner to reconcile order via `clientOrderId` |
| `RATE_LIMITED` | `429` | Endpoint rate limit exceeded | Respect `Retry-After` header |
| `FEED_STALE` | `503` | Target symbol feed health is `STALE` | Show `STALE` warning; disable entry actions |
| `AI_UNAVAILABLE` | `503` | Both Gemini and Ollama failed or tripped circuit breakers | Fall back cleanly to deterministic-only display |
| `STORAGE_CRITICAL` | `503` | SQLite/audit integrity or write failure; Watchdog `CRITICAL` | Lock trading; surface red Watchdog banner |

---

## 5. REST Endpoint Inventory

### 5.1 System Bootstrap, Health & Local/LAN Auth

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/system/status` | P1 | `no-store` | Single authoritative bootstrap payload for `SafetyStatusBar` before `/ws` connects (mode, `liveTradingEnabled`, E-Stop, watchdog, per-symbol feeds, AI status, LAN mode). |
| `GET /api/v1/system/health` | P1/P2/P4/P10 | `no-store` | Detailed watchdog diagnostics, SQLite quick check & audit chain status, ring buffer key counts, Phase 2 `candleCache` / `binanceThrottler` headroom diagnostics, Phase 4 `ai` telemetry, plus Phase 10 `schemaVersion`, `walStatus`, and `backupSummary`. |
| `GET /api/v1/system/integrity` | P10 | `no-store` | SQLite `PRAGMA quick_check`, `schemaVersion`, WAL file status, full `audit_events` hash-chain verification (`brokenAtSeq`, `brokenAtEventId`), and backup summary. |
| `GET /api/v1/system/backups` | P10 | `no-store` | Lists verified SQLite backup manifests (`manual`, `daily`, `pre-migration`) and configured retention limit. |
| `POST /api/v1/system/backups` | P10 | `no-store` | Rate-limited (`10 / min`). Triggers hot online SQLite backup (`db.backup()`), writes atomic SHA-256 + audit-tip manifest, verifies integrity + audit chain, prunes expired snapshots, and emits `BackupCreated`. |
| `POST /api/v1/auth/pin` | P1/P10 | `no-store` | Rate-limited (`5 / 5 min`). Verifies scrypt PIN/passphrase hash (`timingSafeEqual`); sets `HttpOnly; SameSite=Strict` (`+ Secure` under `TRUST_PROXY_TLS`) opaque session cookie. |
| `POST /api/v1/auth/logout` | P1/P10 | `no-store` | Revokes active server-side session hash and clears session cookie. |
| `POST /api/v1/auth/revoke-all` | P10 | `no-store` | Purges all stored session hashes across devices, clears cookie, and emits `AllSessionsRevoked`. |
| `GET /api/v1/auth/session` | P1/P10 | `no-store` | Returns `{ authenticated, authRequired, lanModeEnabled, trustProxyTls, allowInsecureLanHttp, pinConfigured, bindingAddress, sessionId, expiresUtcMs }`. |

### 5.2 Market Data, Watchlist & Resync Snapshots

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/watchlist` | P1/P2 | `no-store` | Returns watchlist symbols with provenance block, latest price, 24h change, and optional `readyTimeframes`. |
| `PUT /api/v1/watchlist` | P1 | `no-store` | Updates watchlist symbols and order (audited). |
| `GET /api/v1/market/candles` | P1 | `no-store` | Query: `symbol`, `tf`, `fromUtcMs`, `toUtcMs`, `limit <= 1000`. Returns UTC candles + provenance block. |
| `GET /api/v1/snapshots/market` | P1 | `no-store` | Query: `symbol`, `tf`. Returns `{ snapshotVersion, seq, provenance, candles, overlays, activeSignal }` for `/ws` snapshot-then-delta resync. |
| `GET /api/v1/market/providers` | P2 | `no-store` | Lists adapters (`id`, `provenance`, `feedState`, `configured`, `lastBackfillUtcMs`, capabilities). Zero secrets returned. |

### 5.3 Deterministic Signals & AI Explanations

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/analysis/latest` | P3 | `no-store` | Query: `symbol`, `tf`. Returns latest deterministic overlays, MTF confluence, `inputHash`, `explanationMode: "DETERMINISTIC_ONLY"`, active signal, and provenance block. |
| `GET /api/v1/signals` | P3 | `no-store` | Cursor-paginated setups filterable by `symbol`, `tf`, `grade`, `strategyVersionId`, `includeSkip`. Includes provenance block. |
| `GET /api/v1/signals/:id` | P3 | `no-store` | Returns deterministic checklist, `grade`, invalidation level, trade plan, `inputHash`, `explanationMode`, and nullable `aiRationale`. |
| `POST /api/v1/signals/:id/explain` | P4 | `no-store` | Rate-limited (`10 / min`). Accepts optional `{ promptVersion, forceRefresh }`. Returns `(signalId, promptVersion)` cached result (`cached: true`) without burning quota, or runs Gemini → Ollama → `DETERMINISTIC_ONLY` fallback, persists cache + `AiExplanationReady`/`AiDegraded` audit event, and broadcasts `/ws` deltas. |

### 5.4 Strategies & Custom Strategy Builder

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/strategies` | P3/P5 | `no-store` | Lists named strategies and active `strategy_versions` metadata (optional `includeArchived=true`). |
| `GET /api/v1/strategies/:id` | P5 | `no-store` | Returns strategy summary, immutable version history, and deterministic plain-English reverse-translation. |
| `GET /api/v1/strategies/:id/versions` | P5 | `no-store` | Lists immutable versions (`paramsHash`, `strategyHash`, `params`, `ruleAst`). |
| `POST /api/v1/strategies/validate` | P5 | `no-store` | Stateless dry-run validator executing Slice 5A closed-world Rule AST Zod & depth/bounds checks + reverse-translation summary. |
| `POST /api/v1/strategies` | P5 | `no-store` | Creates disabled custom strategy (`isEnabled: false`) + version 1 after strict Slice 5A AST validation (`422` on AST failure, audited). |
| `POST /api/v1/strategies/:id/versions` | P5 | `no-store` | Appends a new immutable version (existing versions never mutated; built-in preset protected; resets `isEnabled: false`, audited). |
| `POST /api/v1/strategies/:id/clone` | P5 | `no-store` | Clones/forks any strategy (including `smc-ict-baseline v1`) into a new disabled custom strategy v1 (audited). |
| `PATCH /api/v1/strategies/:id` | P5 | `no-store` | Updates mutable name/description (blocked on built-in preset) or `isEnabled` single-active toggle (audited). |
| `POST /api/v1/strategies/:id/activate` | P5 | `no-store` | Atomically activates target strategy and deactivates any prior active strategy (single-active invariant, audited). |
| `POST /api/v1/strategies/:id/deactivate` | P5 | `no-store` | Deactivates target strategy (`AnalysisService` defaults cleanly to `smc-ict-baseline v1`, audited). |
| `DELETE /api/v1/strategies/:id` | P5 | `no-store` | Archives custom strategy (`isArchived: true`, `isEnabled: false`; blocked on built-in preset, audited). |
| `POST /api/v1/strategies/translate` | P5 | `no-store` | Rate-limited (`10 / min`). Uses Gemini -> Ollama fallback + Hard Validation Gate (`422` if LLM AST invalid, `503 AI_UNAVAILABLE` if offline) to return draft `params`, `ruleAst`, and deterministic `reverseTranslationPlainEnglish`—never auto-saves (audited). |

### 5.5 Risk Dry-Run & Server-Side Asymmetric Safety Controls

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/risk/preview` | P6/P8 | `no-store` | Stateless dry-run returning exact normalized qty, `$`/`%` risk, concurrent open exposure impact, and per-rule pass/fail checks (`scope: 'PAPER' | 'LIVE'`). Creates no order or token. |
| `GET /api/v1/safety/state` | P1 | `no-store` | Returns persisted `risk_state` (`PAPER` & `LIVE`), operating mode, and Auto-Trading gate. |
| `POST /api/v1/safety/emergency-stop` | P1 | `no-store` | **Zero confirmation friction; exempt from rate limits.** Immediately sets `ENGAGED` and blocks all new entries. Never implicitly closes open positions. |
| `POST /api/v1/safety/emergency-stop/disarm` | P1 | `no-store` | Server-enforced `{ confirmationPhrase: "DISARM", reason }` (`400 CONFIRMATION_REQUIRED` if invalid). |
| `POST /api/v1/safety/mode` | P8 | `no-store` | Dropping to `SIGNAL` requires zero friction. Enabling Auto-Trading requires `confirmationPhrase: "ENABLE"`. Entering `TURBO` requires `confirmationPhrase: "TURBO"` + testing-gate pass. |
| `POST /api/v1/safety/tilt/override` | P6/P8 | `no-store` | Requires `{ scope, confirmationPhrase: "OVERRIDE_TILT", reason }` (`reason.length >= 10`). Immutably audited. |

### 5.6 Backtesting & Bar-by-Bar Replay (Phase 6)

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/backtests` | P6 | `no-store` | Starts deterministic backtest (`strategyVersionId`, `symbol`, `tf`, `startUtcMs`, `endUtcMs`, `costModel`). |
| `GET /api/v1/backtests` | P6 | `no-store` | Cursor-paginated backtest runs. |
| `GET /api/v1/backtests/:id` | P6 | `no-store` | Full metrics, `datasetHash`, `costModel`, and grade breakdown. |
| `GET /api/v1/backtests/:id/trades` | P6 | `no-store` | Cursor-paginated `backtest_trades`. |
| `POST /api/v1/replay/sessions` | P6 | `no-store` | Creates isolated Bar-by-Bar Replay bound strictly to `paper_accounts (is_replay = 1)`. |
| `GET /api/v1/replay/sessions/:id` | P6 | `no-store` | Returns persisted Bar-by-Bar Replay session state & latest snapshot. |
| `POST /api/v1/replay/sessions/:id/step` | P6 | `no-store` | Advances `1` or `N` closed bars and emits deterministic overlays/signals. |

### 5.7 Physically Isolated Paper Trading (`/api/v1/paper/*`, Phase 6)

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/paper/account` | P6 | `no-store` | Returns `PAPER_SIMULATED` virtual balance, equity, open risk, reset history, and Paper Tilt status. |
| `POST /api/v1/paper/account/reset` | P6 | `no-store` | Resets virtual account funds cleanly while preserving E-Stop, replay, and live isolation (audited). |
| `GET /api/v1/paper/orders` | P6 | `no-store` | Cursor-paginated `paper_orders`. |
| `POST /api/v1/paper/orders` | P6 | `no-store` | Requires `Idempotency-Key`. Evaluates Risk Engine (`PAPER` scope) and routes strictly to `PaperExecutionAdapter`. |
| `DELETE /api/v1/paper/orders/:id` | P6 | `no-store` | Cancels pending paper order (audited). |
| `GET /api/v1/paper/positions` | P6 | `no-store` | Lists open/closed `paper_positions`. |
| `POST /api/v1/paper/positions/:id/close` | P6 | `no-store` | Simulates market close on paper position (audited). |
| `GET /api/v1/paper/fills` | P6 | `no-store` | Cursor-paginated `paper_fills` history. |

### 5.8 Physically Isolated Live & Testnet Execution (`/api/v1/live/*`, `/api/v1/execution/*` & `/api/v1/approvals/*`, Phase 8–9)

**Mandatory Route-Level Guard:**
- All `/api/v1/live/*` routes unconditionally return `403 LIVE_LOCKED` whenever `LIVE_TRADING_ENABLED !== true` at boot.
- `/api/v1/approvals/*` and `/api/v1/execution/*` (excluding read-only `GET /api/v1/execution/status`) return `403 LIVE_LOCKED` whenever both `LIVE_TRADING_ENABLED !== true` and `BINANCE_TESTNET_ENABLED !== true`, and reject any request targeting `executionTarget: 'live'` with `403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED !== true`.

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/approvals` | P8 | `no-store` | Evaluates `@liqora/risk-engine` up front; persists `PENDING` approval ticket bound to `approvalHash` + `lq-<ULID>` idempotency key, or returns structured risk veto (`422 RISK_REJECTED`, `423 EMERGENCY_STOP_ACTIVE`, `423 TILT_LOCKED`, `503 FEED_STALE`). |
| `GET /api/v1/approvals` | P8 | `no-store` | Cursor-paginated `approval_requests` (pending + historical). |
| `GET /api/v1/approvals/:id` | P8 | `no-store` | Inspects approval ticket and linked execution order (if dispatched). |
| `POST /api/v1/approvals/:id/approve` | P8 | `no-store` | Requires `Idempotency-Key` + `{ approvalHash }` (or `payloadHash`). Re-verifies hash, TTL, E-Stop, and fresh Risk Engine state; mints 30s HMAC token, writes-ahead `OrderRequested`, submits via `LiveExecutionAdapter` to Testnet/Live broker. |
| `POST /api/v1/approvals/:id/reject` | P8 | `no-store` | Rejects pending proposal with reason (audited). |
| `GET /api/v1/execution/status` | P8 | `no-store` | Returns broker & safety gate status (`liveTradingEnabled`, `binanceTestnetEnabled`, `unknownOrderLockActive`, Testnet/Live adapter health; zero secrets). |
| `POST /api/v1/execution/preview` | P8 | `no-store` | Stateless dry-run Risk Engine preview (`CreateApprovalRequestSchema` → `RiskEvaluationVerdict`) for `testnet` (hard-locked `403 LIVE_LOCKED` on `live`). Creates no ticket or token. |
| `GET /api/v1/execution/account` | P8 | `no-store` | Synced account balance/equity + `LIVE` scope `risk_state` (zero API keys). |
| `POST /api/v1/execution/account/sync` | P8 | `no-store` | Queries Testnet broker `/api/v3/account` and updates synced balance/equity. |
| `GET /api/v1/execution/orders` | P8 | `no-store` | Cursor-paginated `live_orders`; surfaces `UNKNOWN` orders. |
| `GET /api/v1/execution/orders/:id` | P8 | `no-store` | Inspects single execution order and persisted broker fills. |
| `POST /api/v1/execution/orders/:id/cancel` | P8 | `no-store` | Cancels open order on broker (`DELETE /api/v3/order`) and SQLite (audited). |
| `POST /api/v1/execution/orders/:id/reconcile` | P8 | `no-store` | Queries broker by `clientOrderId` (`origClientOrderId`) to resolve `UNKNOWN` state and clear entry lock. |
| `GET /api/v1/execution/fills` | P8 | `no-store` | Cursor-paginated `live_fills` history. |
| `GET /api/v1/execution/positions` | P8 | `no-store` | Lists open/closed `live_positions`. |
| `POST /api/v1/execution/emergency-close` | P8 | `no-store` | Requires `Idempotency-Key`, `{ confirmationPhrase: "CLOSE_ALL", reason }`, and engaged Emergency Stop to cancel pending approvals and open broker orders. |
| `GET /api/v1/live/account` | P8 | `no-store` | Hard-locked (`403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`). |
| `GET /api/v1/live/orders` | P8 | `no-store` | Hard-locked (`403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`). |
| `POST /api/v1/live/orders/:id/reconcile` | P8 | `no-store` | Hard-locked (`403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`). |
| `GET /api/v1/live/positions` | P8 | `no-store` | Hard-locked (`403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`). |
| `POST /api/v1/live/emergency-close` | P8 | `no-store` | Hard-locked (`403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`). |
| `GET /api/v1/turbo/status` | P9 | `no-store` | Returns Turbo arming state (`DISARMED \| ARMED \| AUTO_DISARMED`), bounded policy, `policyHash`, server-computed Phase 8→9 soak-gate progress, active strategy snapshot, and recent evaluation ledger entries. |
| `GET /api/v1/turbo/evaluations` | P9 | `no-store` | Cursor-paginated `turbo_evaluations` autonomous evaluation and dispatch ledger (`outcome`, `symbol`). |
| `PUT /api/v1/turbo/policy` | P9 | `no-store` | Rate-limited (`20 / min`). Replaces bounded Turbo policy config (server computes soak gate); automatically disarms if currently `ARMED` and audits `TurboPolicyUpdated`. |
| `PATCH /api/v1/turbo/policy` | P9 | `no-store` | Rate-limited (`20 / min`). Partially updates bounded Turbo policy config; automatically disarms if currently `ARMED` and audits `TurboPolicyUpdated`. |
| `POST /api/v1/turbo/arm` | P9 | `no-store` | Rate-limited (`20 / min`). Requires `{ confirmationPhrase: "TURBO", policyHash, pinnedStrategyHash }`, met server-computed soak gate, clear E-Stop, clear `UNKNOWN` lock, and rejects `executionTarget: "live"` with `403 LIVE_LOCKED` when `LIVE_TRADING_ENABLED=false`. |
| `POST /api/v1/turbo/disarm` | P9 | `no-store` | Immediate, idempotent, zero-friction manual disarm (`DISARMED`, audited `TurboDisarmed`, broadcasts `/ws` `turbo` delta). |

### 5.9 Trade Journal & Disk Attachments (Phase 7)

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/journal` | P7 | `no-store` | Cursor-paginated entries filterable by `symbol`, `environment`, `grade`, `tag`, `strategyVersionId`, `outcome` (`WIN`/`LOSS`/`BREAKEVEN`/`OPEN`), `fromUtcMs`, `toUtcMs`. |
| `GET /api/v1/journal/:id` | P7 | `no-store` | Returns full journal entry with attachments and cached AI post-trade review. |
| `POST /api/v1/journal` | P7 | `no-store` | Creates manual or trade/signal-linked journal entry. |
| `PATCH /api/v1/journal/:id` | P7 | `no-store` | Updates owner notes, emotion notes, tags, grade, and actual outcome fields. |
| `DELETE /api/v1/journal/:id` | P7 | `no-store` | Deletes journal entry and atomically removes attached disk images (audited). |
| `POST /api/v1/journal/:id/review` | P7 | `no-store` | Rate-limited (`10 / min`). Generates or returns `(journalEntryId, promptVersion)` cached AI post-trade review (degrades cleanly to `DETERMINISTIC_ONLY`). |
| `POST /api/v1/journal/:entryId/attachments` | P7 | `no-store` | Encapsulated multipart upload (`10 MB` max, `files: 1`, PNG/WebP magic-byte check, ULID filename, SHA-256). |
| `GET /api/v1/attachments/:id` | P7 | `no-store` | Streams image strictly as `image/png` or `image/webp` with `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, and `Cache-Control: no-store`. |
| `DELETE /api/v1/attachments/:id` | P7 | `no-store` | Removes DB record and disk image atomically (audited). |

### 5.10 Alerts & Outbound Telegram (Phase 7)

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/alert-rules` | P7 | `no-store` | Lists alert rules filterable by `enabledOnly` and `eventType`. |
| `POST /api/v1/alert-rules` | P7 | `no-store` | Creates an alert routing rule (symbol filter, min grade, channel flags, cooldown). |
| `PATCH /api/v1/alert-rules/:id` | P7 | `no-store` | Updates alert rule fields (audited). |
| `DELETE /api/v1/alert-rules/:id` | P7 | `no-store` | Deletes alert rule (audited). |
| `GET /api/v1/alerts` | P7 | `no-store` | Cursor-paginated local alert feed filterable by `eventType`, `severity`, `acknowledged`. |
| `POST /api/v1/alerts/:id/acknowledge` | P7 | `no-store` | Marks alert event acknowledged with UTC timestamp. |
| `POST /api/v1/alerts/:id/dismiss` | P7 | `no-store` | Removes dismissed alert from local feed without altering immutable `audit_events`. |
| `GET /api/v1/alerts/telegram/status` | P7 | `no-store` | Returns masked Telegram config/enabled/rate-limit status (`configured`, `enabled`, `chatIdConfigured`, `permissionScope`; zero raw tokens or chat IDs). |
| `POST /api/v1/alerts/test` | P7 | `no-store` | Rate-limited (`10 / min`). Dispatches a scrubbed test alert to local feed, `/ws` (`alerts` topic), and outbound Telegram if enabled. |

### 5.11 Settings & Read-Only Audit Log

| Method & Path | Phase | Cache | Guards & Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/v1/settings` | P1 | `no-store` | Returns Zod-validated typed settings + masked provider status (`configured`, `permissionScope`, `lastVerifiedUtcMs`; zero raw keys). |
| `PUT /api/v1/settings/:key` | P1 | `no-store` | Validates typed setting (`ui`, `risk_limits`, `alerts`, `ai_config`) and writes transactional `SettingsUpdated` audit diff. |
| `GET /api/v1/audit` | P1 | `no-store` | Cursor-paginated read-only query of `audit_events`. No `PUT`/`PATCH`/`DELETE` routes exist. |
| `POST /api/v1/audit/verify` | P1 | `no-store` | Executes full `audit_events` SHA-256 hash-chain verification and returns `{ valid, checkedRows, lastSeq }`. |

---

## 6. Example JSON Payloads

### 6.1 Bootstrap Safety Status (`GET /api/v1/system/status`)
```json
{
  "ok": true,
  "data": {
    "mode": "SIGNAL",
    "liveTradingEnabled": false,
    "autoTradingGate": false,
    "emergencyStop": {
      "engaged": false,
      "closeOpenPositionsOnStop": false
    },
    "watchdog": {
      "status": "OK",
      "storageIntegrity": "OK",
      "aiStatus": "DETERMINISTIC_ONLY"
    },
    "feeds": {
      "BTCUSDT": { "source": "mock-seeded", "isMock": true, "feedState": "HEALTHY", "asOfUtcMs": 1765480000000 }
    },
    "lanModeEnabled": false
  },
  "meta": { "requestId": "req_01JEZ9W8R0A7V5T4Q3N2M1K0J9", "serverTimeUtcMs": 1765480000120 }
}
```

### 6.2 Candles Response with Provenance (`GET /api/v1/market/candles`)
```json
{
  "ok": true,
  "data": {
    "symbol": "BTCUSDT",
    "tf": "15m",
    "provenance": {
      "source": "mock-seeded",
      "isMock": true,
      "feedState": "HEALTHY",
      "asOfUtcMs": 1765479900000
    },
    "candles": [
      {
        "openTimeUtcMs": 1765479000000,
        "closeTimeUtcMs": 1765479900000,
        "open": "94210.50",
        "high": "94380.00",
        "low": "94150.25",
        "close": "94312.75",
        "volume": "142.8391",
        "isClosed": true
      }
    ]
  },
  "meta": { "requestId": "req_01JEZ9W900A7V5T4Q3N2M1K0K1", "serverTimeUtcMs": 1765480001050 }
}
```

### 6.3 Stateless Risk Dry-Run (`POST /api/v1/risk/preview`)
**Request:**
```json
{
  "scope": "PAPER",
  "symbol": "BTCUSDT",
  "side": "BUY",
  "orderType": "LIMIT",
  "entryPrice": "94000.00",
  "slPrice": "93500.00",
  "tpPrice": "95250.00"
}
```
**Response (`200 OK`):**
```json
{
  "ok": true,
  "data": {
    "decision": "APPROVED",
    "recommendedQty": "0.2000",
    "riskAmount": "100.00",
    "riskPct": 1.0,
    "projectedOpenRiskPct": 1.75,
    "rrRatio": 2.5,
    "checks": [
      { "rule": "MAX_RISK_PER_TRADE", "passed": true, "actual": "1.0%", "limit": "1.0%" },
      { "rule": "MAX_CONCURRENT_RISK", "passed": true, "actual": "1.75%", "limit": "2.5%" },
      { "rule": "MIN_RR_RATIO", "passed": true, "actual": "2.5", "limit": "2.0" },
      { "rule": "FEED_HEALTHY", "passed": true, "actual": "HEALTHY", "limit": "HEALTHY" }
    ]
  },
  "meta": { "requestId": "req_01JEZ9W950A7V5T4Q3N2M1K0K2", "serverTimeUtcMs": 1765480002010 }
}
```

### 6.4 Safety Error Examples (`400`, `403`, `409`)
```json
{
  "ok": false,
  "error": {
    "code": "CONFIRMATION_REQUIRED",
    "message": "Disarming Emergency Stop requires exact confirmationPhrase 'DISARM'.",
    "requestId": "req_01JEZ9W990A7V5T4Q3N2M1K0K3"
  }
}
```
```json
{
  "ok": false,
  "error": {
    "code": "LIVE_LOCKED",
    "message": "Live execution routes are disabled (LIVE_TRADING_ENABLED=false).",
    "requestId": "req_01JEZ9W9A0A7V5T4Q3N2M1K0K4"
  }
}
```
```json
{
  "ok": false,
  "error": {
    "code": "PAYLOAD_MISMATCH",
    "message": "Idempotency-Key already used with a different canonical payloadHash.",
    "requestId": "req_01JEZ9W9B0A7V5T4Q3N2M1K0K5"
  }
}
```

---

## 7. Multiplexed `/ws` Protocol Specification

### 7.1 Upgrade Handshake Security
During the HTTP Upgrade request for `GET /ws`:
1. Fastify validates `Host`, `Origin`, and `Sec-Fetch-Site` against the allowed same-origin host/port (blocking DNS-rebinding and cross-origin WS hijacking).
2. When remote/LAN/VPS auth is enabled, the upgrade handler validates the `HttpOnly` session cookie (or `Authorization: Bearer` opaque session token) before completing the upgrade—returning HTTP `401` on invalid/missing sessions.

### 7.2 Subscribable Topics

| Topic Pattern | Scope | Payload Summary |
| :--- | :--- | :--- |
| `market:<symbol>:<tf>` | Per-view stream | Forming and closed candles + mandatory provenance block |
| `overlays:<symbol>:<tf>` | Per-view stream | Deterministic SMC/ICT overlays + `inputHash` + provenance |
| `signals` | Global | Setup detections, deterministic grades, async AI rationale attachments |
| `risk_state` | Global | Open exposure, daily/weekly loss, Tilt lock, Emergency Stop state |
| `paper_ledger` | Global | `PAPER_SIMULATED` account, open orders, open positions, and recent fills |
| `execution` | Global | Phase 8 approval ticket updates, broker order status, fills, and E-Stop cancel-all deltas |
| `alerts` | Global | In-app toast + audio chime triggers |
| `system_health` | Global | Watchdog status, per-symbol feed health, AI circuit breaker state |
| `mode_state` | Global | Active operating mode, Auto-Trading gate, pending approval count |
| `turbo` | Global | Phase 9 Turbo arming state, `policyHash`, soak-gate progress, autonomous dispatches, and `AUTO_DISARMED` transitions |

*(To preserve mobile battery/bandwidth, `apps/web` subscribes only to the active symbol/timeframe `market:*` and `overlays:*` topics alongside global channels, unsubscribing prior topics on switch.)*

### 7.3 Frame Schemas

**Client → Server (`subscribe` / `unsubscribe` / `pong`):**
```json
{ "v": 1, "op": "subscribe", "topics": ["market:BTCUSDT:15m", "overlays:BTCUSDT:15m", "risk_state", "system_health"] }
```
```json
{ "v": 1, "op": "unsubscribe", "topics": ["market:BTCUSDT:15m", "overlays:BTCUSDT:15m"] }
```

**Server → Client (`delta`):**
```json
{
  "v": 1,
  "kind": "delta",
  "topic": "market:BTCUSDT:15m",
  "seq": 43,
  "snapshotVersion": 7,
  "sentAtUtcMs": 1765480003000,
  "data": {
    "provenance": { "source": "mock-seeded", "isMock": true, "feedState": "HEALTHY", "asOfUtcMs": 1765480003000 },
    "candle": { "openTimeUtcMs": 1765479900000, "close": "94340.00", "isClosed": false }
  }
}
```

**Server → Client (`error` / `RESYNC_REQUIRED`):**
```json
{
  "v": 1,
  "kind": "error",
  "topic": "market:BTCUSDT:15m",
  "code": "RESYNC_REQUIRED",
  "message": "Topic sequence reset or overflow; pull REST snapshot.",
  "expectedSeq": 48
}
```

**Heartbeat (`ping` / `pong`):**
- Server sends WebSocket protocol `ping` (or `{ "v": 1, "kind": "ping", "sentAtUtcMs": ... }`) every `10s`; sockets failing to respond within `20s` are closed cleanly.

### 7.4 Client Resync & Mobile Wake Recovery
1. On initial connect, reconnect, or `RESYNC_REQUIRED`: client subscribes and buffers incoming `delta` frames, fetches `GET /api/v1/snapshots/market?symbol=...&tf=...` + `GET /api/v1/system/status`, applies snapshots, discards buffered deltas with `seq <= snapshot.seq`, and applies remaining deltas in order.
2. Any detected sequence gap (`delta.seq !== lastSeq + 1`) or mobile browser wake (`visibilitychange === 'visible'` / `online`) triggers an immediate full resync.
3. Reconnect backoff: `1s`, `2s`, `4s`, `8s`, `16s`, capped at `30s` with random jitter.

---

## 8. OpenAPI 3.1 Generation & Dev Docs Exposure

- OpenAPI 3.1 specification is generated dynamically from Zod route schemas using `fastify-type-provider-zod` + `@fastify/swagger` + `@fastify/swagger-ui`.
- Interactive docs at `/api/docs` are mounted **exclusively** when `NODE_ENV === 'development' && !LAN_MODE_ENABLED`.
- In daily local mode and LAN mode, `/api/docs` and the OpenAPI JSON route are completely unregistered to minimize attack surface.
