# LIQORA — Project Implementation Plan & Delivery Playbook

**Document Version:** 1.0  
**Status:** Phase 10 Implementation Complete — Ready for Final Release Exit Gate  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [INTEGRATIONS.md](./INTEGRATIONS.md) | [MCP_CONNECTION.md](./MCP_CONNECTION.md) | [FEATURE_DEVELOPMENT.md](./FEATURE_DEVELOPMENT.md)

---

## 1. Purpose & Engineering Delivery Discipline

This document defines the concrete repository scaffold, build toolchain, quality gates, Phase 1 slice blueprint, and 10-phase execution roadmap for **LIQORA**.

1. **Incremental Vertical Slices:** Deliver small, verifiable slices phase by phase—never building downstream execution or AI complexity before upstream deterministic foundations pass verification.
2. **Mandatory Phase-Boundary Stop Rule:** Upon completing each phase and passing its exit gate, deliver a concise status report detailing:
   - **What works** (verified endpoints, screens, and automated checks),
   - **What is mocked** (explicit provenance boundaries), and
   - **What remains** (next phase scope),
   then tag `main` and **wait for explicit owner approval** before starting the next phase.
3. **Zero-Drift Doc Sync Rule:** Any slice or PR changing routes, schemas, env vars, SMC defaults, or safety behaviors must update the corresponding `docs/*.md` specification in the same PR.

---

## 2. Runtime Toolchain & TypeScript Strict Baseline

- **Node.js 22 LTS:** Pinned in `.nvmrc` (`22`) and root `package.json` (`"engines": { "node": ">=22.0.0 <23.0.0" }`) so native modules (`better-sqlite3`, optional `argon2`) resolve prebuilt Windows x64 binaries reliably without C++ build-tool friction.
- **Package Manager:** Pinned `pnpm` via root `"packageManager"` + Corepack (`corepack enable`). All CI and production installs enforce `pnpm install --frozen-lockfile`.
- **TypeScript Baseline (`tsconfig.base.json`):**
  - `"strict": true`
  - `"noUncheckedIndexedAccess": true`
  - `"exactOptionalPropertyTypes": true`
  - `"noImplicitOverride": true`
  - `"composite": true` (TypeScript project references across all workspace packages)

---

## 3. Monorepo Scaffold, Scripts & Dependency-Cruiser Matrix

### 3.1 Workspace Structure
```text
LIQORA/
├── .nvmrc                         # "22"
├── package.json                   # engines, packageManager, root scripts
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── .dependency-cruiser.cjs
├── .gitignore
├── .env.example
├── .mcp.example.json
├── apps/
│   ├── web/                       # React + Vite + Tailwind + vite-plugin-pwa + src/charting/
│   ├── backend/                   # Fastify composition root (REST + /ws + static PWA + watchdog)
│   └── mcp-server/                # Optional Phase 7+ standalone read-only stdio MCP server
├── packages/
│   ├── contracts/                 # Shared Zod schemas, DTOs, LiqoraEvent union, FEATURE_FLAGS
│   ├── market-data/               # MarketDataAdapter, MockMarketDataAdapter, BinancePublicAdapter
│   ├── analysis-engine/           # Pure deterministic SMC/ICT math, Killzones, Grading, Rule AST
│   ├── ai-layer/                  # Tool-less Gemini primary + Ollama fallback client
│   ├── risk-engine/               # Independent pure Risk Engine + 30s HMAC approval tokens
│   ├── execution/                 # Physically isolated execution/paper & execution/live
│   └── storage/                   # Drizzle ORM, SQLite pragmas, isolated repos, audit hash chain
├── scripts/                       # doctor, scan-secrets, ops-backup, ops-verify-backup, ops-hash-password, dev-reset-db
├── deploy/                        # Hardened docker-compose.yml, Caddyfile, nginx.conf, systemd backup timer
├── Dockerfile                     # Multi-stage Node 22 LTS non-root runtime image
├── .dockerignore
├── tests/                         # Cross-package integration & Playwright E2E suites
└── docs/                          # Engineering, security & VPS deployment specs
```

### 3.2 Root Script Matrix

| Script | Purpose |
| :--- | :--- |
| `pnpm dev` | Runs Fastify backend (`127.0.0.1:8787`) + Vite dev server with `/api` & `/ws` proxy |
| `pnpm build` | Builds `packages/*`, `apps/backend`, and `apps/web` production PWA bundle |
| `pnpm start` | Launches daily local single-port Fastify server serving built PWA + REST + `/ws` |
| `pnpm verify` | **Single Root Quality Gate** (must pass before every commit/merge) |
| `pnpm typecheck` | `tsc -b` across all project references |
| `pnpm lint` | ESLint + Prettier + custom rules (no hex literals in UI, no `console.log` in MCP) |
| `pnpm dep-check` | Runs `dependency-cruiser` against hard architectural boundary rules |
| `pnpm test` | Runs Vitest unit, integration, and Golden-Dataset fixture suites |
| `pnpm test:e2e` | Runs Playwright desktop & mobile viewport verification suites |
| `pnpm scan:secrets` | Scans `apps/web/dist` for secret prefixes + verifies `.env*`/MCP gitignore hygiene |
| `pnpm db:generate` | Generates Drizzle Kit versioned SQL migrations |
| `pnpm db:migrate` | Runs pre-migration online backup + applies SQLite migrations |
| `pnpm doctor` | Checks Node 22, pnpm, native SQLite load, `LIQORA_DATA_DIR`, `.env.local`, port `8787` |
| `pnpm ops:backup` | Creates a verified hot online SQLite + attachment manifest backup via `BackupIntegrityManager` |
| `pnpm ops:verify-backup` | Verifies backup SHA-256 checksum, `PRAGMA integrity_check`, audit hash chain, and restore preflight |
| `pnpm ops:hash-password` | Generates a salted scrypt PHC hash for `LIQORA_PIN_HASH` via hidden stdin |

### 3.3 Single Root Quality Gate (`pnpm verify`)
Executes strictly in order—failing fast on any error:
`pnpm typecheck && pnpm lint && pnpm dep-check && pnpm test && pnpm scan:secrets`

### 3.4 `dependency-cruiser` Architectural Boundary Rules

| Source Scope | Forbidden Imports (Fails Build) |
| :--- | :--- |
| `apps/web` | `apps/backend`, `packages/storage`, `packages/execution`, `packages/ai-layer`, `packages/market-data`, `packages/risk-engine` |
| `packages/contracts` | Any workspace package |
| `packages/analysis-engine` | `packages/execution`, `packages/ai-layer`, `packages/storage`, `packages/market-data`, `packages/risk-engine` |
| `packages/risk-engine` | `packages/execution`, `packages/ai-layer`, `packages/market-data`, `packages/storage` |
| `packages/ai-layer` | `packages/execution`, `packages/risk-engine`, `packages/storage` |
| `packages/execution/paper` & `backtest` / `replay` | `packages/execution/live` |
| `apps/mcp-server` | `packages/execution`, `packages/risk-engine` token signers, backend secret loaders |

---

## 4. Git Branching, Conventional Commits & Milestone Tags

- **Always-Green `main`:** `main` only receives code that passes `pnpm verify`.
- **Short-Lived Slice Branches:** e.g., `phase-1/1a-scaffold`, `phase-1/1b-backend-mock`, `phase-1/1c-pwa-shell`, `phase-1/1d-charting-qa`, `phase-2/binance-adapter`.
- **Conventional Commits:** Atomic commits per slice (`feat(chart): ...`, `fix(risk): ...`, `docs(api): ...`, `test(smc): ...`, `chore(scaffold): ...`).
- **Milestone Rollback Tags:** Tag `main` upon passing each phase exit gate (`v0.1.0-phase-1` through `v1.0.0-phase-10`).

---

## 5. Phase 1 Detailed Implementation Blueprint (Slices 1A–1D)

### Slice 1A — Monorepo Scaffold, Contracts, Boundaries & Phase 1 Storage
- **Deliverables:** Root workspace config, `.nvmrc`, `engines`, `tsconfig.base.json`, ESLint/Prettier, `.dependency-cruiser.cjs`, `.gitignore`, `.env.example`, `.mcp.example.json`; `packages/contracts` (provenance, candles, system status, safety state, `FEATURE_FLAGS`, `/ws` schemas); `packages/storage` Phase 1 Drizzle migration (`instruments`, `settings`, `risk_state`, `audit_events` + immutability triggers), mandatory SQLite pragmas (`WAL`, `foreign_keys=ON`, `synchronous=FULL`, `busy_timeout=5000`), and boot hash-chain verification.
- **Verification:** `pnpm verify` passes; SQLite trigger tests confirm `UPDATE`/`DELETE` on `audit_events` aborts.

### Slice 1B — Local Fastify Backend, Seeded Mock Adapter & `/ws` Hub
- **Deliverables:** `apps/backend` on `127.0.0.1:8787`, CSP & security headers, `Host`/`Origin` DNS-rebinding guard, `Cache-Control: no-store`, Pino secret redaction; `MockMarketDataAdapter` (`source: "mock-seeded"`, `isMock: true`) generating deterministic `15m → 1h/4h/1D` rollups across `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `XAUUSD`, `EURUSD`, `NAS100` + `MOCK_SCENARIO` support; multiplexed `/ws` hub (topic subscriptions, monotonic `seq`, snapshot-then-delta resync, `10s`/`20s` heartbeat); Phase 1 REST endpoints (`/system/status`, `/system/health`, `/watchlist`, `/market/candles`, `/snapshots/market`, `/safety/*`, `/settings`, `/audit`); hard-locked `ExecutionAdapter` stub (`LIVE_TRADING_ENABLED=false`, `403 LIVE_LOCKED`).
- **Verification:** Integration tests prove `/api/v1/live/*` returns `403 LIVE_LOCKED`, `DISARM` requires exact `"DISARM"` phrase, and `/ws` sequence gap triggers snapshot resync.

### Slice 1C — React PWA Shell, Design Tokens, Safety Bar & Navigation
- **Deliverables:** `apps/web` Vite + React + Tailwind + `vite-plugin-pwa`, self-hosted `Inter` & `JetBrains Mono`, exported SVG wordmark/icon & PWA icons (`DESIGN.md §2`), `tokens.ts` (Dark obsidian default, Light theme, Color-Blind toggle); persistent `SafetyStatusBar` (desktop + compact `32px` mobile) + 1-tap E-Stop & typed `"DISARM"` confirmation; 9-screen navigation (Desktop icon rail + Mobile 4-tab bar + `More` sheet), default route `Live Chart`, clean `Planned — Phase X` placeholders, Settings (Appearance, Color-blind toggle, Timezone default `America/New_York` / `Asia/Karachi` / `UTC`, TradingView Apache 2.0 attribution), Command Palette (`Ctrl+K`) & shortcuts (`1/2/3/4`, `O`, `T`, `Z`, `?`).
- **Verification:** Playwright & `apps/web/dist` scan confirm zero `VITE_*` leaks, status bar visible in Zen Mode, and clean `Planned — Phase X` placeholders.

### Slice 1D — `ChartingModule`, SMC Placeholders, Honest AI Panel & Mobile QA
- **Deliverables:** Isolated `apps/web/src/charting` wrapping `lightweight-charts` (Apache 2.0 `attributionLogo` enabled) + diagonal `MOCK DATA` watermark + `STALE`/`MARKET_CLOSED` bands; Watchlist rail (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `XAUUSD`, `EURUSD`, `NAS100` with `MOCK` badges); `15m`/`1h`/`4h`/`1D` selector + TZ toggle; striped `PLACEHOLDER` SMC/ICT overlays (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, `Killzones`) + de-cluttering toolbar (`Hide All`, `Active Only`); honest 7-section AI Analysis side panel (sample values + non-collapsible caveat footer); mobile swipe-up bottom sheet (`96px`/`50vh`/`92vh`, `44×44px` touch targets, `touch-action: none` on canvas only, `overscroll-behavior-y: contain`).
- **Verification:** `pnpm verify` + `chrome-devtools` MCP across `normal`, `liquidity_sweep`, `stale_dropout`, and `market_closed` on Desktop (`1440×900`) and Mobile (`390×844`) → tag `v0.1.0-phase-1` & **Phase-Boundary Stop**.

---

## 6. Master 10-Phase Roadmap & Observable Exit-Gate Sign-Off Table

*(Remember: **Phase-Boundary Stop Rule** applies at the end of every row below before advancing.)*

| Phase & Tag | Core Deliverables | Automated CLI Proofs | Observable UI / Safety Proofs |
| :--- | :--- | :--- | :--- |
| **Phase 1**<br>`v0.1.0-phase-1` | App shell + Live Chart + `MockMarketDataAdapter` + Safety Bar + SMC placeholders + PWA | `pnpm verify` + Playwright mobile/desktop E2E | `MOCK DATA` badges & watermark everywhere; `"LIVE"` absent; 7 overlay toggles + caveat footer verified |
| **Phase 2**<br>`v0.2.0-phase-2` | `BinancePublicAdapter` (`BTC/ETH/SOL`), `candles` persistence, `FeedHealth` 3-state, Overview screen + Phase 2b Exness spike ([ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md)) | Adapter integration tests, 23h reconnect & gap backfill tests, `75%` weight throttler tests, pluggable router tests | `BINANCE PUBLIC` badge on crypto while `XAUUSD/EURUSD/NAS100` remain `MOCK DATA`; `STALE` trips cleanly on disconnect |
| **Phase 3**<br>`v0.3.0-phase-3` | Deterministic `analysis-engine` (`smc-ict-baseline v1`), MTF confluence, Killzones, Setup Grading, Signal Details screen | Pure unit + Golden-Dataset fixture tests; zero lookahead test (`confirmedAtUtc <= now`) | Real `OB`/`FVG`/`BOS`/`CHOCH`/`Liquidity`/Killzones replace placeholders; `A+`/`A`/`B`/`Skip` checklist renders |
| **Phase 4**<br>`v0.4.0-phase-4` | `ai-layer` (Gemini primary + Ollama fallback), `(signalId, promptVersion)` cache, circuit breaker | Zod validation tests, circuit-breaker fallback & non-fabrication tests | Honest AI rationale renders asynchronously; killing Gemini/Ollama degrades cleanly without stalling chart |
| **Phase 5**<br>`v0.5.0-phase-5` | Custom Strategy Builder, closed Rule AST DSL, NL-to-AST translator, immutable `strategy_versions` | AST Zod validator & `strategies.is_enabled = 0` draft tests; immutability trigger tests | Owner describes rule, inspects reverse-translation, saves disabled version, enables manually |
| **Phase 6**<br>`v0.6.0-phase-6` | Backtesting (spread/fees/slippage + grade analytics), Bar-by-Bar Replay, isolated Paper Trading + Paper Tilt | Parity test (`onCandleClosed`), subsequent-bar & SL-first tests, `dependency-cruiser` live-isolation proof | Replay steps candle-by-candle into `PAPER` balance; `3` consecutive losses trip Paper Tilt lock |
| **Phase 7**<br>`v0.7.0-phase-7` | Trade Journal, disk PNG/WebP attachments, AI post-trade review, local + Telegram outbound alerts, optional read-only `stdio` MCP | Attachment magic-byte/ULID tests, Telegram payload scrubber & cooldown tests, MCP `readonly` tests | Screenshot uploads & renders via `nosniff`; Telegram receives scrubbed setup alert without balances |
| **Phase 8**<br>`v0.8.0-phase-8` | Risk Engine 30s hash-bound tokens, DPAPI live keys, Approval Mode UI, `LiveExecutionAdapter` (Testnet → bounded live), E-Stop verify | **Phase 6→8 Soak Gate** + `Idempotency-Key` conflict tests + `UNKNOWN` reconciliation + permission preflight | Approval preview → Approve → write-ahead audit → order; 1-tap E-Stop blocks entries & prompts clearly on open positions |
| **Phase 9**<br>`v0.9.0-phase-9` | Turbo Mode automated execution strictly inside Risk/Tilt/E-Stop bounds | **Phase 8→9 Soak Gate** (`>= 2w` & `>= 20` Approval trades) + Turbo guard & E-Stop interruption tests | Requires typed `"TURBO"` + testing checklist; Tilt & E-Stop halt Turbo immediately |
| **Phase 10**<br>`v1.0.0-phase-10` | Mobile PWA ergonomic polish, offline read-only UX, remote owner auth UI, System Ops backup/integrity panel, hardened Docker/TLS VPS deployment (`Slices 10A–10C`) | Full regression `pnpm verify` + `pnpm build` + Playwright Desktop/Mobile (`390×844`) + `@axe-core/playwright` WCAG 2.2 AA across Dark/Light/Color-Blind + VPS security & backup CLI tests | Clean mobile standalone PWA install, `INTACT` DB WAL & audit chain badge, verified hot backup UI, frictionless localhost vs remote `401` Sign In gate, zero `390×844` overflow & `>= 44px` touch targets |

---

## 7. Phase Graduation Soak Gates (Phase 6 → 8 and Phase 8 → 9)

### 7.1 Phase 6 → Phase 8 Graduation Gate (Pre-Live Approval Mode)
Before unlocking `LIVE_TRADING_ENABLED=true`:
1. Paper Trading & Bar-by-Bar Replay verified cleanly with `dependency-cruiser` proving zero path from paper/backtest to `execution/live`.
2. Full **Binance Spot Testnet** verification cycle passed covering:
   - Approval Mode preview, `payloadHash` canonical match, and Approve/Reject flows
   - `Idempotency-Key` exact replay (`200`) and mismatched payload conflict (`409 PAYLOAD_MISMATCH`)
   - Simulated timeout → `UNKNOWN` global entry lock → `clientOrderId` reconciliation recovery
   - `STALE` feed order block and `CLOCK_DRIFT_BLOCK` (`> 1500ms`)
   - Emergency Stop drill (both block-only and separate explicit `POST /api/v1/live/emergency-close`)
3. `100%` pass on the Phase 8 Security Gate (`AUTHENTICATION_AND_SECURITY.md §12`).

### 7.2 Phase 8 → Phase 9 Graduation Gate (Pre-Turbo Mode)
Before enabling `TURBO` automated execution:
1. Owner-verified **Approval Mode soak period**: minimum **2 weeks** AND **>= 20 completed Approval Mode trades** (testnet or bounded sub-account).
2. Zero unrecovered `UNKNOWN` order states, zero Risk Engine limit bypasses, and zero `audit_events` hash-chain integrity failures during the soak period.
3. Passing live/testnet Emergency Stop interruption test and Tilt cooldown trigger/override audit verification.

---

## 8. Zero-Drift Documentation Sync Matrix

| Code / Config Change | Required Documentation Updates (Same PR) |
| :--- | :--- |
| New/changed REST route, error code, or `/ws` topic | `docs/API.md` |
| Schema migration, table, index, pragma, or retention change | `docs/DATABASE.md` |
| New env var, secret slot, CSP header, or auth rule | `docs/AUTHENTICATION_AND_SECURITY.md`, `docs/SETUP.md` |
| SMC parameter default, grading rule, or AST predicate | `docs/FEATURE_DEVELOPMENT.md` |
| New adapter, model default, or rate-limit policy | `docs/INTEGRATIONS.md` |
| Design token, shortcut, or screen state change | `docs/DESIGN.md` |
| New/changed MCP tool or isolation boundary | `docs/MCP_CONNECTION.md` |
