# LIQORA — Testing, Verification & QA Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [FEATURE_DEVELOPMENT.md](./FEATURE_DEVELOPMENT.md) | [PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md)

---

## 1. Purpose & Zero-Network CI Isolation Policy

This specification defines the automated test pyramid, coverage gates, mandatory safety and chaos invariants, fuzzing discipline, accessibility checks, and manual UAT sign-off required to ship **LIQORA** safely across Phases 1–10.

### Zero-Network & Real-DB CI Isolation Rule
All automated unit, integration, fuzz, and Playwright CI test suites **must**:
1. Execute strictly against ephemeral `:memory:` or `<repo>/.tmp/test-*.db` SQLite databases—never touching `%LOCALAPPDATA%\LIQORA\liqora.db`.
2. Use `MockMarketDataAdapter` (`MOCK_SCENARIO`) and deterministic provider stubs—never calling live Binance, Gemini, or Telegram endpoints inside CI or `pnpm test`.

---

## 2. Test Pyramid & Coverage Thresholds

| Layer | Tooling | Target Scope | Mandatory Gate / Threshold |
| :--- | :--- | :--- | :--- |
| **1. Static & Boundary Gates** | `tsc -b`, ESLint, `dependency-cruiser`, secret scanner | All workspace packages & `apps/web/dist` | `0` type errors, `0` lint/boundary violations, `0` secret matches |
| **2. Pure Unit & Golden Fixtures** | Vitest | `risk-engine`, `analysis-engine`, `storage`, `contracts` | `risk-engine` & `analysis-engine`: **`>= 90%`** line & branch coverage; `storage` triggers & hash chain: **`100%`** critical-path coverage |
| **3. Property-Based Fuzzing** | `fast-check` + Vitest | Randomized OHLCV streams & risk-limit combinations | `0` NaN/exceptions/lookahead leaks/risk breaches; deterministic seed logged on fail |
| **4. API, Storage & `/ws` Integration** | Vitest + Fastify `inject()` | All REST routes, auth, `/ws` resync, safety & chaos invariants `(a)–(l)` | `100%` pass rate |
| **5. Behavioral E2E & Accessibility** | Playwright + `@axe-core/playwright` | Desktop (`1440×900`) & Mobile (`390×844`) user journeys across `MOCK_SCENARIO` modes | Behavioral assertions (no brittle pixel diffs); fail on any `pageerror` / `console.error`; `0` WCAG AA violations |
| **6. Staging Execution Soak** | Binance Spot Testnet | Phase 6 → 8 and Phase 8 → 9 graduation gates | Documented passing soak runs (`PROJECT_IMPLEMENTATION.md §7`) |

---

## 3. Mandatory Safety, Chaos & Invariant Test Suite (`(a)–(l)`)

Every milestone build must pass automated tests verifying all twelve non-negotiable invariants:

| ID | Invariant / Scenario | Automated Test Assertion |
| :--- | :--- | :--- |
| **(a)** | **Immutability Triggers** | Direct `UPDATE` and `DELETE` SQL queries on `audit_events` and `strategy_versions` abort with SQLite trigger error. |
| **(b)** | **Audit Tamper Detection** | Altering any persisted row in `audit_events` causes boot hash-chain verification to fail, trip Watchdog `CRITICAL`, and lock execution. |
| **(c)** | **Live Route Hard Lock** | With `LIVE_TRADING_ENABLED=false`, all `/api/v1/live/*` and `/api/v1/approvals/*` endpoints return `403 LIVE_LOCKED`. |
| **(d)** | **`Idempotency-Key` Replay & Conflict** | Replaying identical key + canonical payload returns `200 OK` with existing record (zero duplicate execution); reusing key with altered payload returns `409 PAYLOAD_MISMATCH`. |
| **(e)** | **Single-Use 30s HMAC Approval Token** | Expired (`> 30s`), already-consumed, or payload-mutated tokens fail closed (`409 TOKEN_EXPIRED` / `409 PAYLOAD_MISMATCH`). |
| **(f)** | **Stale Feed & Clock-Drift Order Block** | `STALE` feed (`> 15s` silence or `> 5s` missed candle close) and `\|drift\| > 1500ms` unconditionally block new orders (`503 FEED_STALE` / `CLOCK_DRIFT_BLOCK`). |
| **(g)** | **AI Fault Isolation** | Simulating Gemini timeout/429 + Ollama `ECONNREFUSED` degrades cleanly to `DETERMINISTIC_ONLY` without blocking charts, overlays, grading, alerts, or Risk Engine. |
| **(h)** | **Zero-Lookahead Prefix-Invariance Proof** | Mutating future bars `[k+1..k+20]` produces bit-for-bit identical setups, overlays, and grades confirmed `<= bar[k]`; Backtester and Bar-by-Bar Replay yield identical trades/metrics on the same dataset. |
| **(i)** | **Restart-Safe Safety Locks & Asymmetric Friction** | Rebooting backend against persisted `risk_state` keeps `emergency_stop_engaged` and `tilt_locked` armed; missing/wrong `confirmationPhrase` (`DISARM`, `ENABLE`, `TURBO`, `OVERRIDE_TILT`) fails with `400 CONFIRMATION_REQUIRED`; 1-tap E-Stop blocks entries without implicitly closing open positions. |
| **(j)** | **`MARKET_CLOSED` vs. `STALE` & `UNKNOWN` Fail-Safe** | Scheduled weekend/rollover closures transition to `MARKET_CLOSED` (blocks orders, zero false `STALE` alarm); ambiguous/`UNKNOWN` Phase 8 order response blocks all subsequent orders until `clientOrderId` reconciliation completes. |
| **(k)** | **Security & `no-store` Contracts** | Invalid `Host`/`Origin` returns `403`; `5` bad LAN PIN attempts trigger a `15m` lockout + `AuthLockoutTriggered` audit event; Phase 8 key permission preflight fails closed on withdrawal/transfer scopes OR endpoint error; all `/system`, `/safety`, `/risk`, `/paper`, `/live`, and `/approvals` routes return `Cache-Control: no-store`. |
| **(l)** | **DST & Session Boundary Tests** | Explicit `America/New_York` spring-forward (`EST → EDT`) and fall-back (`EDT → EST`) weekend fixtures verify ICT Killzones (`London Open`, `NY AM`, `Silver Bullet`) and daily/weekly risk rollovers never shift by 1 hour. |

---

## 4. Property-Based Fuzzing (`fast-check`) & Deterministic Virtual `Clock`

### 4.1 Property-Based Fuzzing (`fast-check`)
- **SMC Engine Fuzzing:** Generates randomized OHLCV series including pathological edge cases (zero-range dojis, huge gap opens, flat sequences, high-volume decimal strings) asserting zero `NaN`/`Infinity`, zero uncaught exceptions, and prefix invariance across random cutoffs.
- **Risk Engine Fuzzing:** Generates randomized equity, open positions, SL/TP prices, and loss counters asserting no approved order can ever breach `1%` trade risk, `2.5%` concurrent exposure, `3%` daily loss, `6%` weekly loss, `3` concurrent positions, `1:2` min R:R, or `5` daily trades.
- **Counterexample Promotion Rule:** Any failing `fast-check` run logs its exact `{ seed, path }` so the counterexample can be replayed deterministically locally and promoted into a permanent Golden-Dataset regression test.

### 4.2 Deterministic Virtual `Clock` Injection
All time-sensitive subsystems accept an injected `Clock` (`nowUtcMs()`) rather than calling `Date.now()` directly:
- Feed Health `15s` heartbeat & `5s` candle-close timeouts
- `30s` Approval Token TTL expiration
- Tilt daily (`00:00`) & weekly rollover windows + NY DST boundaries
- Binance `23h` proactive WebSocket rotation
*(Allows full multi-hour/multi-day safety timelines to run in milliseconds with zero `sleep()` flakiness.)*

---

## 5. Live-Isolation Negative Build/Bundle & Secret-Leak Tests

Automated negative tests execute against every build:
1. **Paper & Backtest Isolation Check:** Verifies `packages/execution/paper` and Backtester modules contain zero imports or references to `LiveExecutionAdapter` or live exchange order URLs (backed by `dependency-cruiser`).
2. **Frontend Bundle & `VITE_*` Scan (`pnpm scan:secrets`):** Scans `apps/web/dist` and source env usage for `VITE_*` secret definitions, `AIza...`, Telegram token patterns, and backend credential keys—failing the build on any match.

---

## 6. Playwright Behavioral E2E & WCAG 2.2 AA Accessibility Gate

- **Deterministic Fixture Target:** Playwright boots local `apps/backend` + built PWA against `MockMarketDataAdapter` across `MOCK_SCENARIO=normal`, `liquidity_sweep`, `stale_dropout`, and `market_closed`.
- **Zero-Noise Browser Policy:** Every test fixture attaches `page.on('pageerror')` and `page.on('console')` listeners, failing immediately on any uncaught exception or unexpected `console.error`.
- **Behavioral Coverage:**
  - Persistent `SafetyStatusBar` visible on all 9 routes, Mobile, and Zen Mode (`Z`).
  - `MOCK DATA` badges & diagonal canvas watermark visible; `"LIVE"` text absent.
  - All 7 overlay toggles (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, `Killzones`), `Hide All` (`O`), and `Active Only` toggle cleanly.
  - Timezone toggle (`NY` / `KHI` / `UTC`) updates displayed timestamps without altering underlying prices.
  - Honest AI Analysis panel displays all 7 sections including the non-collapsible caveat footer.
  - `stale_dropout` triggers dimmed canvas + amber `STALE` band; `market_closed` displays neutral closed band.
  - Mobile bottom sheet drags smoothly (`96px` / `50vh` / `92vh`) without fighting chart gestures.
- **Automated WCAG 2.2 AA Accessibility (`@axe-core/playwright`):** Asserts zero critical/serious contrast or ARIA violations across **Dark**, **Light**, **Color-Blind**, **Zen Mode**, and **Mobile** viewports.

---

## 7. CLI Test Commands Reference

```powershell
# Full root quality gate (typecheck + lint + dep-check + unit/integration tests + secret scan)
pnpm verify

# Unit & integration tests with coverage thresholds
pnpm test:coverage

# Property-based fast-check fuzz suite
pnpm test:fuzz

# Headless Playwright E2E + axe-core WCAG AA checks
pnpm test:e2e

# Architectural boundary check only
pnpm dep-check

# Frontend bundle & secret hygiene scan only
pnpm scan:secrets
```

---

## 8. CI Pipeline Automation

Every push and pull request targeting `main` runs on **Node.js 22 LTS** (`ubuntu-latest` / Windows matrix where applicable):
1. `pnpm install --frozen-lockfile`
2. `pnpm verify` (`typecheck` → `lint` → `dep-check` → `test` → `scan:secrets`)
3. `pnpm build`
4. `pnpm test:e2e` (headless Playwright + `@axe-core/playwright` across deterministic `MOCK_SCENARIO` modes)

Merges to `main` are blocked if any step fails.

---

## 9. Phase-by-Phase QA Matrix (Phases 1–10)

| Phase | Mandatory Automated Suites Required Before Tagging |
| :--- | :--- |
| **Phase 1** | `pnpm verify`, invariants `(a)(b)(c)(i)(k)`, `MockMarketDataAdapter` MTF rollup tests, Playwright Desktop/Mobile + `@axe-core/playwright`, `apps/web/dist` scan |
| **Phase 2** | Binance REST/WS adapter tests (virtual clock 23h rotation, 75% weight throttler, gap backfill), 3-state Feed Health `(f)(j)`, Overview route E2E |
| **Phase 3** | `analysis-engine` `>= 90%` coverage, Golden-Dataset fixtures, `fast-check` fuzzing, Zero-Lookahead `(h)` & DST `(l)` tests |
| **Phase 4** | AI Zod schema & non-fabrication tests, `(signalId, promptVersion)` cache tests, circuit-breaker outage isolation `(g)` |
| **Phase 5** | Closed Rule AST Zod validation, `strategies.is_enabled = 0` draft tests, `strategy_versions` immutability `(a)` |
| **Phase 6** | Backtest-vs-Replay parity `(h)`, subsequent-bar & SL-first tests, Paper isolation negative tests, Paper Tilt lock tests |
| **Phase 7** | Attachment PNG/WebP magic-byte & `nosniff` tests, Telegram scrubber & anti-storm cooldown tests, MCP `readonly` tests |
| **Phase 8** | **Phase 6 → 8 Soak Gate**, `Idempotency-Key` `(d)`, 30s HMAC token `(e)`, `UNKNOWN` reconciliation `(j)`, DPAPI & key permission preflight `(k)` |
| **Phase 9** | **Phase 8 → 9 Soak Gate** (`>= 2w` & `>= 20` Approval trades), Turbo risk/tilt/E-Stop interruption chaos tests |
| **Phase 10** | Full regression `pnpm verify` + `pnpm test:e2e`, mobile Lighthouse/PWA installability check, hardened VPS security audit |

---

## 10. Manual UAT & Mobile Device Sign-Off Template

Complete before tagging each phase milestone (`v0.x.0-phase-N`):

- **Tester / Environment:** `Owner` | **OS / Browser:** `Windows 11 + Chrome / Mobile Safari or Chrome` | **Phase / Tag:** `_______`
- **Automated Gate:** `pnpm verify` & `pnpm test:e2e` passed cleanly (`[ ] Yes`)

| Check Item | Desktop Verified | Mobile (Tailscale / Local) Verified |
| :--- | :---: | :---: |
| Persistent `SafetyStatusBar` visible on all screens & Zen Mode (`Z`) | `[ ]` | `[ ]` (single compact row) |
| `MOCK DATA` badge & watermark unmistakable (`"LIVE"` absent when mock) | `[ ]` | `[ ]` |
| Touch targets `>= 44×44px`; chart pan/pinch never fights swipe-up sheet or pull-to-refresh | `N/A` | `[ ]` |
| All 7 SMC overlays, `Hide All` (`O`), and `Active Only` de-clutter cleanly | `[ ]` | `[ ]` |
| Timezone toggle (`NY` / `KHI` / `UTC`) updates displayed times cleanly | `[ ]` | `[ ]` |
| AI Analysis panel shows all 7 sections + non-collapsible caveat footer | `[ ]` | `[ ]` |
| 1-tap Emergency Stop blocks entries immediately; typed `"DISARM"` required to release | `[ ]` | `[ ]` |
| Dark, Light, and Color-Blind themes legible without semantic warning collisions | `[ ]` | `[ ]` |
