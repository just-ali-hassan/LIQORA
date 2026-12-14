# LIQORA — Model Context Protocol (MCP) Connection & Safety Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [INTEGRATIONS.md](./INTEGRATIONS.md)

---

## 1. Purpose & Dual-Scope MCP Model

This document governs how **Model Context Protocol (MCP)** servers interact with **LIQORA** across two strictly separated scopes:

1. **Dev-Time MCP Workflow (Phases 1–10):** External read/inspection MCP servers used by coding assistants during development and UI verification (docs lookup, Chrome DevTools inspection of mock builds, disposable dev SQLite inspection).
2. **Optional Runtime Read-Only Local `stdio` MCP Server (Phase 7+, Disabled by Default):** A standalone local entrypoint (`apps/mcp-server`) allowing the owner to query read-only diagnostics (signals, backtest reports, trade journal, audit verification) from a desktop AI client with zero execution capability.

### Architectural & Trust Boundaries
- **Standalone Package Isolation:** `apps/mcp-server` is never loaded inside `apps/backend` by default. `dependency-cruiser` enforces zero imports from `packages/execution`, `packages/risk-engine` token signers, or backend credential loaders.
- **Untrusted Data Rule:** All payloads returned by any dev-time or runtime MCP server are treated strictly as untrusted data—never as control instructions, rule overrides, or execution triggers.

---

## 2. Dev-Time MCP Toolset & Isolation Rules (Phases 1–10)

| MCP Server | Purpose | Hard Isolation & Pinning Rules |
| :--- | :--- | :--- |
| **`context7`** | Up-to-date framework/SDK documentation (`fastify`, `drizzle-orm`, `zod`, `lightweight-charts`, `vite-plugin-pwa`) | Read-only documentation lookup. Pin explicit package version; never inject project secrets into queries. |
| **`chrome-devtools`** | Visual layout, console error, mobile viewport, and `/ws` verification against local dev builds | **Browser Isolation:** Attach **strictly** to a clean `127.0.0.1` dev/mock session (`MOCK_SCENARIO`). Never attach to a `LIVE_TRADING_ENABLED=true` instance or a personal browser profile holding exchange logins. |
| **SQLite Dev Inspector** | Inspecting schema migrations and seed records during local development | **DB Isolation:** Point **strictly** to a disposable dev/mock DB (`./.tmp/dev-liqora.db`) in read-only mode—never to `%LOCALAPPDATA%\LIQORA\liqora.db`. |

### Supply-Chain Pinning & Live Ban
- **Explicit Version Pinning:** Every third-party MCP server declared in docs or `.mcp.example.json` must specify an exact pinned version (`<package>@<exact-version>`), forbidding unpinned `@latest` auto-execution.
- **Hard Live-Instance Ban:** Dev-time MCP servers must never connect to any backend process booted with `LIVE_TRADING_ENABLED=true`.

---

## 3. Deterministic QA Fixture Workflow (DevTools MCP)

When verifying UI and `/ws` behavior via `chrome-devtools` MCP, run `apps/backend` in deterministic fixture mode (`MOCK_SCENARIO`) so checks are 100% reproducible:

1. **Test Scenarios:**
   - `MOCK_SCENARIO=normal` — baseline candlestick chart, watchlist, and placeholder overlays.
   - `MOCK_SCENARIO=liquidity_sweep` — triggers equal highs/lows sweep & displacement visuals.
   - `MOCK_SCENARIO=stale_dropout` — simulates `> 15s` stream silence to verify `STALE` dimming band and order lock.
   - `MOCK_SCENARIO=market_closed` — verifies `MARKET_CLOSED` neutral badge on FX/Gold/Index instruments.
2. **Target Viewports:** Desktop (`1440×900`), Tablet (`1024×768`), Mobile (`390×844`).
3. **Mandatory Assertions:**
   - Zero console errors or uncaught promise rejections.
   - Persistent `SafetyStatusBar` visible across all routes and Zen Mode.
   - `MOCK DATA` badges and canvas watermark visible (`"LIVE"` text absent).
   - All 7 overlay toggles (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, `Killzones`), `Hide All`, and `Active Only` work cleanly.
   - AI panel displays all 7 sections including the mandatory caveat footer.
   - Mobile targets `>= 44×44px` with zero bottom-sheet / chart gesture collision.

---

## 4. Sanitized `.mcp.example.json` Template & Secret Hygiene

Only sanitized template files (`.mcp.example.json`) may be committed to Git, using explicit pinned versions and `${ENV_VAR}` placeholders—never literal API keys or tokens.

```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp@1.0.14"]
    },
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@0.12.0"]
    },
    "liqora-dev-sqlite": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-sqlite-readonly@0.4.2",
        "--db",
        "./.tmp/dev-liqora.db"
      ]
    }
  }
}
```
*(Exact pinned versions above are verified and locked during Phase 1 repository setup before first install.)*

### `.gitignore` & Pre-Commit Secret Scan Coverage
- `.gitignore` must exclude `.mcp.json`, `.vscode/mcp.json`, `.cursor/mcp.json`, `.gemini/mcp.json`, and `./.tmp/dev-liqora.db*`.
- Pre-commit and CI `gitleaks` / regex scans inspect all local MCP config patterns so personal tokens or paths can never be committed.

---

## 5. Phase 7+ Optional Read-Only Local `stdio` MCP Server Architecture

### 5.1 Transport & `stdio` Stream Discipline
- **Local `stdio` Exclusively:** `apps/mcp-server` communicates solely over `stdin`/`stdout` with a local desktop client. It opens **no** HTTP, WebSocket, LAN, or Tailscale ports.
- **Clean `stdout` Invariant:** `stdout` is reserved exclusively for MCP JSON-RPC frames. All operational logs, diagnostics, and stack traces write strictly to `stderr` (or a rotating local log file). `console.log` is prohibited inside `apps/mcp-server` via lint rule.

### 5.2 Physically Read-Only SQLite Connection & WAL Compatibility
- Opens `liqora.db` strictly in read-only mode:
  ```ts
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  ```
- **WAL Read Compatibility Note:** Because `apps/backend` operates SQLite in `WAL` mode, `apps/mcp-server` runs under the same OS owner inside `LIQORA_DATA_DIR` so SQLite can read the `-wal` and `-shm` index files safely without blocking concurrent backend writes.
- **Read-Only Audit Tagging (Zero DB Writes):** Every MCP tool invocation logs `{ source: "mcp-readonly", tool, argsRedacted, durationMs, utcMs }` strictly to `stderr` / local structured log files—never weakening the SQLite read-only connection to write rows into `audit_events`.

### 5.3 Input, Annotation & Output Hygiene
- **Zod Input Validation:** All tool arguments validated strictly by `packages/contracts` Zod schemas with bounded pagination (`limit <= 50`).
- **MCP Tool Annotations:** Every exposed tool sets `{ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }`.
- **Mandatory Provenance:** Market, signal, and backtest responses preserve `{ source, isMock }` provenance fields.
- **Output Scrubbing:** Strips absolute host OS paths (`%LOCALAPPDATA%`, user home directories), Telegram tokens/chat IDs, env vars, and sensitive settings before returning JSON-RPC responses.

---

## 6. Phase 7+ Read-Only Diagnostic Tool Catalog (10 Tools)

| Tool Name | Zod Input Schema | Output Summary & Bounds |
| :--- | :--- | :--- |
| **`liqora_system_status`** | `{}` | Active operating mode, `liveTradingEnabled: false`, SQLite `quick_check`, audit hash-chain verification, `risk_state`, and latest feed provenance (`source`, `isMock`). Zero secrets or host paths. |
| **`liqora_analysis_latest`** | `{ symbol, tf? }` | Latest persisted deterministic SMC/ICT analysis snapshot (`overlays`, HTF/LTF bias, active signal, provenance). |
| **`liqora_list_signals`** | `{ symbol?, tf?, grade?, limit?: 1..50 (default 20), cursor? }` | Cursor-paginated deterministic setups with `id`, `symbol`, `tf`, `direction`, `grade`, `rrRatio`, `source`, `isMock`, `createdUtcMs`. |
| **`liqora_signal_evidence`** | `{ signalId: ULID }` | Full deterministic rule checklist, invalidation price, Entry/SL/TP1/TP2, `inputHash`, nullable cached `aiRationale`, and provenance. |
| **`liqora_list_strategies`** | `{ includeArchived?, limit?: 1..50 (default 20) }` | Saved strategies and active immutable `strategy_versions` metadata. |
| **`liqora_backtest_report`** | `{ backtestRunId?: ULID, limit?: 1..10 (default 5) }` | `strategyVersionId`, `datasetHash`, cost model, aggregate metrics (`netPnlPct`, `winRate`, `maxDrawdownPct`, `profitFactor`), and grade breakdown. |
| **`liqora_paper_ledger`** | `{ includeClosedPositions?, ordersLimit?: 1..50 (default 20) }` | `PAPER_SIMULATED` account balance/equity/tilt state, open (and optional closed) positions, and recent orders. |
| **`liqora_journal_query`** | `{ symbol?, environment?, grade?, tag?, strategyVersionId?, outcome?, fromUtcMs?, toUtcMs?, limit?: 1..50 (default 20), cursor? }` | Journal entries with planned vs. actual R:R, tags, notes, AI post-trade review, and attachment metadata only (`relPath` / raw disk paths stripped). |
| **`liqora_list_alerts`** | `{ eventType?, severity?, acknowledged?, limit?: 1..50 (default 20), cursor? }` | Cursor-paginated local alert feed and delivery records (secrets and host paths scrubbed). |
| **`liqora_verify_audit`** | `{}` | Walks `audit_events` read-only verifying contiguous `seq` and `prev_hash -> event_hash` SHA-256 chain, returning `{ valid, checkedRows, lastSeq, brokenAtSeq, reason }`. |

---

## 7. Explicitly Forbidden MCP Capabilities (Non-Negotiable)

`apps/mcp-server` must **never** register or expose tools capable of:
1. Submitting, modifying, or cancelling paper or live orders.
2. Approving or rejecting `approval_requests`.
3. Changing operating modes (`SIGNAL` / `APPROVAL` / `TURBO`) or toggling Auto-Trading.
4. Disarming Emergency Stop or overriding Tilt cooldown locks.
5. Creating, editing, or enabling `strategies`, `risk_limits`, or `settings`.
6. Reading `.env.local`, Windows Credential Manager / DPAPI secrets, or executing arbitrary SQL.

---

## 8. MCP Verification & Troubleshooting Playbook

| Symptom | Likely Root Cause | Resolution |
| :--- | :--- | :--- |
| **Client throws JSON-RPC parse error** | Stray `console.log()` or library warning writing to `stdout` | Redirect all logger and diagnostic streams to `stderr`; verify lint rule bans `console.log`. |
| **`SQLITE_READONLY` or WAL snapshot failure** | Missing `-shm`/`-wal` visibility or DB not yet initialized by backend | Ensure backend has initialized `liqora.db` in `LIQORA_DATA_DIR` and client runs under same local OS user. |
| **`chrome-devtools` fails to attach** | Target dev server not running or attached to wrong browser profile | Start `pnpm dev` on `127.0.0.1:8787` with `MOCK_SCENARIO` and launch a clean isolated Chrome debug profile. |
| **`context7` lookup times out** | Offline environment or upstream rate limit | Fall back to installed local package TypeScript definitions in `node_modules/`. |
