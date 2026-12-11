# LIQORA — Debugging, Observability & Incident Runbooks

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [INTEGRATIONS.md](./INTEGRATIONS.md) | [MCP_CONNECTION.md](./MCP_CONNECTION.md) | [SETUP.md](./SETUP.md) | [TESTING_AND_QA.md](./TESTING_AND_QA.md)

---

## 1. Purpose & Observability Principles

This guide defines logging, trace correlation, telemetry, CLI diagnostic tools, and incident recovery playbooks for **LIQORA**.

1. **Secret-Safe Observability:** Logs, diagnostic bundles, and error responses never emit secrets, keys, or unredacted host credentials—regardless of verbosity level.
2. **Traceability Without Guesswork:** Every HTTP request, `/ws` error, order attempt, and audit write shares explicit correlation identifiers.
3. **Fail-Closed Discipline:** Never silence safety errors, bypass `audit_events` immutability, or manually edit audit rows to clear a lock.

---

## 2. Structured Logging, Rotation & Never-Bypass Redaction

### 2.1 Pino Streams & Rotation
- **Logger:** Pino structured JSON inside `apps/backend`.
- **Development (`pnpm dev`):** Writes formatted output to `stdout` via `pino-pretty`.
- **Daily Local Mode (`pnpm start`):** Writes structured JSON to `stdout` **and** rotating log files inside `<LIQORA_DATA_DIR>\logs\` (`10 MB` max per file, keeping the last `7` rotated files).

### 2.2 Never-Bypass Redaction Rule
Even when `LOG_LEVEL=debug` or `LOG_LEVEL=trace` is set during troubleshooting, Pino's redactor **unconditionally strips**:
- `req.headers.authorization`, `req.headers.cookie`, `req.headers['x-mbx-apikey']`
- `*.apiKey`, `*.apiSecret`, `*.secret`, `*.token`, `*.pin`, `*.passphrase`

### 2.3 MCP `stdio` Exception
Inside the Phase 7+ standalone `apps/mcp-server` entrypoint, **100% of Pino logs route strictly to `stderr`**—never `stdout`, which is reserved exclusively for MCP JSON-RPC frames (`MCP_CONNECTION.md §5`).

### 2.4 Example Structured Log Entry
```json
{
  "level": 30,
  "timeUtcMs": 1765480001240,
  "requestId": "req_01JEZ9W8R0A7V5T4Q3N2M1K0J9",
  "correlationId": "cor_01JEZ9W8Q1B2C3D4E5F6G7H8J9",
  "module": "market-data",
  "eventType": "FeedHealthChanged",
  "symbol": "BTCUSDT",
  "state": "STALE",
  "msg": "No transport heartbeat or tick received for > 15000ms"
}
```

---

## 3. End-to-End Trace Correlation (`requestId` & `correlationId`)

- **`requestId` (`req_<ULID>`):**
  - Generated on every incoming Fastify REST request.
  - Echoed in the **`X-Request-Id`** HTTP response header, in every REST envelope (`meta.requestId` / `error.requestId`), and in `/ws` error frames—allowing 1:1 lookup from a browser console error or toast directly to the matching backend log lines.
- **`correlationId` (`cor_<ULID>`):**
  - Propagated end-to-end across `SetupDetected → RiskEvaluated → OrderAwaitingApproval → OrderRequested → Audit → OrderFilled` so one identifier reconstructs the entire trade and risk timeline.

---

## 4. Live Watchdog & Ring-Buffer Telemetry (`GET /api/v1/system/health`)

### Distinction from `GET /api/v1/system/status`
- **`GET /api/v1/system/status`:** Lightweight bootstrap endpoint called before `/ws` connects to populate `SafetyStatusBar`.
- **`GET /api/v1/system/health`:** Deep non-secret runtime diagnostics endpoint returning:
  - Per-symbol feed metrics (`feedState`, `lastHeartbeatAgeMs`, `wsReconnectCount`, `lastClosedBarUtcMs`)
  - Binance 1-minute weight utilization (`weightPct1m`, backfill queue depth)
  - Node.js event-loop lag (`p99Ms`) & memory RSS/heap MB
  - Ring-buffer active `(provider, symbol, tf)` keys & candle counts
  - SQLite `PRAGMA quick_check` status, WAL file size, and last online backup UTC timestamp
  - AI provider circuit-breaker state (`CLOSED`/`OPEN`/`HALF_OPEN`) & daily call budget counter
- **Guards:** Enforces `Cache-Control: no-store`, requires active session authentication in LAN/Tailscale mode, and exposes zero secrets or absolute OS file paths.

---

## 5. Debugging CLI Toolbox

### 5.1 `pnpm doctor`
Runs full environment, Node 22, native `better-sqlite3`, `LIQORA_DATA_DIR` permission, `.env.local` Git-untracked, and SQLite quick checks (`SETUP.md §3`).

### 5.2 `pnpm audit:inspect` (Strictly Read-Only)
Opens `liqora.db` strictly with `{ readonly: true, fileMustExist: true }` and `PRAGMA query_only = ON;` so inspection can **never** mutate records or block active WAL writers:
```powershell
pnpm audit:inspect -- --correlation-id cor_01JEZ9W8Q1B2C3D4E5F6G7H8J9
pnpm audit:inspect -- --client-order-id lq-01JEZ9W8R0A7V5T4Q3N2M1K0J9
pnpm audit:inspect -- --verify-chain
```

### 5.3 `pnpm debug:bundle` (Zero-Secret Diagnostic Exporter — Phase 2+)
Packages a clean troubleshooting snapshot into `<repo>/.tmp/debug-bundle-<UTC>.zip` (or folder):
- **Includes:** `pnpm doctor` output, last `500` redacted Pino log lines, `GET /api/v1/system/health` JSON, and `audit_events` hash-chain verification summary.
- **Strictly Excludes:** `.env.local`, `liqora.db*`, `backups/`, and `attachments/`.
- **Second-Pass Secret & PII Scrubber:** Scans the assembled output before writing—masking Windows username paths (`C:\Users\<REDACTED>\...`), Tailscale `*.ts.net` hostnames, Telegram chat IDs, and any stray token regex matches—and **prints the exact file manifest** to the terminal so the owner can inspect what is included.

### 5.4 Anonymized Candle-Window Repro Exporter (`pnpm debug:export-fixture`)
Exports the exact closed OHLCV candle slice + `strategyVersion` JSON behind any unexpected SMC/ICT overlay or setup grade directly into a Golden-Dataset Vitest fixture (`packages/analysis-engine/fixtures/`), stripping all account, balance, order, and local-path metadata so it is 100% safe to commit to Git.

---

## 6. Core Incident Runbooks (8 Operational Playbooks)

### Runbook 1 — Feed Stuck in `STALE`
- **Symptoms:** Amber `STALE` chip in `SafetyStatusBar`, dimmed chart canvas, `503 FEED_STALE` on paper/live order checks.
- **Triage & Fix:**
  1. Check `GET /api/v1/system/health` (`lastHeartbeatAgeMs`, `wsReconnectCount`) and local internet connectivity.
  2. If `api.binance.com` is regionally blocked/degraded, switch `BINANCE_REST_BASE_URL` in `.env.local` to the configured mirror (`https://data-api.binance.vision`) and restart.
  3. Confirm WS reconnect + REST gap backfill + continuity check passes, returning feed state automatically to `HEALTHY`. *(Never bypass a `STALE` lock.)*

### Runbook 2 — `/ws` Resync Loop or Mobile Wake Lag
- **Symptoms:** Repeated `"Syncing..."` indicator, `RESYNC_REQUIRED` frames in browser DevTools WS tab, or stale prices after waking phone.
- **Triage & Fix:**
  1. Inspect DevTools → Network → `/ws` frames for `seq` gaps or `error.requestId`.
  2. Confirm server `10s` ping / `20s` pong is not being terminated by an intermediate proxy or aggressive OS battery saver.
  3. Verify `visibilitychange` triggers `GET /api/v1/snapshots/market` before resuming delta application (`ARCHITECTURE.md §6`).

### Runbook 3 — `UNKNOWN` Order Lock & Manual Reconciliation (Phase 8)
- **Symptoms:** `423 UNKNOWN_ORDER_LOCK`; all new live entries globally blocked after an exchange timeout or ambiguous response.
- **Hard Recovery Rule:** **NEVER** blindly dismiss or force-clear an `UNKNOWN` lock.
- **Triage & Fix:**
  1. Read the exact `clientOrderId` (`lq-<ULID>`) from Execution Controls or `pnpm audit:inspect -- --client-order-id lq-...`.
  2. Verify the exact order state directly inside your exchange/broker portal (filled, resting, cancelled, or not found).
  3. Trigger `POST /api/v1/live/orders/:id/reconcile` (or reconcile UI action) so LIQORA queries the broker by `clientOrderId`, persists the verified terminal/active state, logs the resolution to `audit_events`, and lifts the global lock safely.

### Runbook 4 — SQLite Integrity or Audit Hash-Chain Failure (`Watchdog CRITICAL`)
- **Symptoms:** Red `CRITICAL` Watchdog banner on boot or runtime; all trading locked.
- **Hard Recovery Rule:** **STRICTLY FORBID** manually editing, updating, or deleting rows in `audit_events` (triggers block it anyway, and tampering invalidates forensic proof).
- **Triage & Fix:**
  1. Keep live execution frozen and stop LIQORA cleanly (`Ctrl+C`).
  2. Move `liqora.db`, `liqora.db-wal`, and `liqora.db-shm` into `%LOCALAPPDATA%\LIQORA\backups\corrupted-<UTC>\` for preservation.
  3. Restore the latest verified online backup from `%LOCALAPPDATA%\LIQORA\backups\daily\` per [DATABASE.md §10](./DATABASE.md).
  4. Boot LIQORA and confirm `PRAGMA quick_check` and `pnpm audit:inspect -- --verify-chain` pass cleanly.

### Runbook 5 — AI Circuit Breaker Open / Ollama Unreachable
- **Symptoms:** Analysis panel displays *"AI explanation unavailable — deterministic analysis only"*; `503 AI_UNAVAILABLE` on manual explain triggers.
- **Triage & Fix:**
  1. Verify charts, deterministic SMC overlays, setup grades, alerts, and Risk Engine remain 100% operational.
  2. Check `/api/v1/system/health` for active AI breaker state (`60s` cooldown) and `AI_DAILY_CALL_CAP` usage.
  3. Confirm `GEMINI_API_KEY` validity/quota in `.env.local` (never log the key) or test local Ollama reachability:
     ```powershell
     Invoke-RestMethod http://127.0.0.1:11434/api/tags
     ```

### Runbook 6 — Windows `better-sqlite3` Load Failure or Tailscale `Host`/`Origin` `403`
- **Symptoms:** Native addon error on startup OR mobile Tailscale access fails with `403 Forbidden` on REST/`/ws`.
- **Triage & Fix:**
  1. For `better-sqlite3`: verify `node -v` prints `v22.x` LTS (`>=22.0.0 <23.0.0`), then run:
     ```powershell
     pnpm install --frozen-lockfile
     pnpm doctor
     ```
  2. For Tailscale `403`: confirm your exact `*.ts.net` hostname appears in both `ALLOWED_HOSTS` and `PUBLIC_ORIGIN` in `.env.local`, confirm `TRUST_PROXY_TLS=true`, and restart Fastify.

### Runbook 7 — Clock Drift (`> 1000ms` / `> 1500ms`) & Binance `429`/`418` Throttling
- **Symptoms:** `ClockDriftWarning` / `CLOCK_DRIFT_BLOCK` or `429 RATE_LIMITED` on candle backfill.
- **Triage & Fix:**
  1. Check Windows NTP status and resync in an elevated PowerShell window:
     ```powershell
     w32tm /query /status
     w32tm /resync /force
     ```
     Confirm drift vs. Binance `/api/v3/time` drops `<= 1000ms`.
  2. For `429`/`418`: inspect `weightPct1m` in `/api/v1/system/health`; avoid rapid restarts (which re-trigger boot backfills) and let the `75%` weight throttler + `Retry-After` backoff clear naturally.

### Runbook 8 — LAN PIN Lockout / Forgotten PIN & Stale PWA Service Worker
- **Symptoms:** `429 RATE_LIMITED` after 5 bad PIN entries, forgotten passphrase, lost mobile session, or stale cached frontend UI after an update.
- **Triage & Fix:**
  1. **Lockout / Reset:** Wait `15m` for progressive lockout expiry, or regenerate `LIQORA_PIN_HASH` locally via hidden-stdin `pnpm setup:pin`, update `.env.local`, and restart backend.
  2. **Lost Mobile Device:** Click **"Revoke All Sessions"** in Settings to purge all server-side session hashes immediately.
  3. **Stale PWA Service Worker:** In browser DevTools → Application → Service Workers → click **Unregister**, then perform a hard reload (`Ctrl+Shift+R`). Never touch `liqora.db` to fix UI caching issues.

---

## 7. Structured 5-Step Root-Cause Triage Protocol

Follow this order on any defect or unexpected behavior:

1. **Capture:** Record `X-Request-Id` / `correlationId`, `/api/v1/system/health` output, browser console error, and active `(symbol, tf, MOCK_SCENARIO)`.
2. **Isolate Layer:** Pinpoint whether the fault originates in `UI/Charting` | `/ws` | `Market-Data Adapter` | `Analysis Engine` | `AI Layer` | `Risk Engine` | `Storage`.
3. **Reproduce Deterministically:** Replay locally using `MOCK_SCENARIO`, injected virtual `Clock`, or `pnpm debug:export-fixture`—never debug against live funds.
4. **Fix & Add Regression Test:** Fix the underlying root cause (never suppress errors or weaken safety checks) and add a Vitest / Playwright regression test.
5. **Verify:** Run `pnpm verify` (and `pnpm test:e2e` for UI/WS fixes) to prove all gates pass cleanly.
