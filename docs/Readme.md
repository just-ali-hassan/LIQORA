# LIQORA — Engineering Documentation Hub

**Document Version:** 1.0  
**Status Banner:** `Phase 10 Complete (Slices 10A–10C) — Ready for Final Release Exit Gate (v0.10.0-phase-10)`  
**Scope Note:** `docs/Readme.md` is the engineering specification hub. See [../README.md](../README.md) for the concise repository front door.

> **Risk & Attribution Notice:** LIQORA is a personal trading analysis and execution workspace—not financial advice and carries no guarantee of profit. Chart rendering uses open-source **TradingView Lightweight Charts** (Apache 2.0) with required TradingView attribution ([https://www.tradingview.com/](https://www.tradingview.com/)).

---

## 1. Top-10 Non-Negotiable Invariants

1. **Provenance Honesty:** `MOCK DATA` badges and canvas watermarks render whenever a non-verified feed is active; `"LIVE"` never appears on mock or stale data.
2. **Hard Live Lock by Default:** `LIVE_TRADING_ENABLED=false` at boot; live execution routes return `403 LIVE_LOCKED` unless explicitly enabled and double-locked (Code + Config + Runtime 30s hash-bound HMAC token).
3. **Strict UTC Internally:** All candle timestamps, events, backtest slices, and audit records store UTC epoch ms; IANA timezone conversion (`America/New_York`, `Asia/Karachi`, `UTC`) occurs strictly at display/session layers.
4. **Zero Frontend Secrets:** Zero `VITE_*` secrets, zero keys in SQLite or browser storage, and mandatory Phase 8 DPAPI / Windows Credential Manager storage for live keys.
5. **Deterministic Core, Async Tool-Less AI:** SMC/ICT math, setup grading, and Risk Engine run pure and deterministic; AI runs asynchronously off the critical path with zero execution or risk-override capability.
6. **Physical Paper vs. Live Isolation:** Separate `/api/v1/paper/*` vs. `/api/v1/live/*` routes, separate `paper_*` vs. `live_*` SQLite table families, and `dependency-cruiser` boundary enforcement.
7. **Tamper-Evident Audit & Write-Ahead Logging:** `audit_events` and `strategy_versions` are trigger-locked append-only (`SHA-256` hash-chained); `OrderRequested` writes ahead before broker submission.
8. **Asymmetric Safety Friction & Unambiguous E-Stop:** 1 tap engages Emergency Stop (blocks new entries immediately without silently closing open positions); safety-reducing actions require server-verified confirmation phrases (`DISARM`, `ENABLE`, `TURBO`, `OVERRIDE_TILT`).
9. **Single Root Quality Gate (`pnpm verify`):** Node.js 22 LTS + `pnpm` workspace executing `typecheck`, `lint`, `dep-check`, `test`, and `scan:secrets` before every merge to `main`.
10. **Mandatory Phase-Boundary Stop Rule:** At the end of each phase, report *what works, what is mocked, and what remains*, tag `main`, and wait for explicit owner approval before starting the next phase.

---

## 2. Project Snapshot & Locked v1 Boundaries

- **Product:** Personal-use, single-owner, local-first AI Trading Analysis & Execution Workspace (responsive web app + standalone PWA).
- **Stack:** Pure TypeScript `pnpm` monorepo — Fastify (`127.0.0.1:8787` single unified runtime), React + Vite + Tailwind CSS, TradingView Lightweight Charts (Apache 2.0), SQLite (`better-sqlite3` WAL + Drizzle ORM), Gemini API primary + local Ollama fallback.
- **Storage Location:** `LIQORA_DATA_DIR` outside Git, defaulting to `%LOCALAPPDATA%\LIQORA\` on Windows.
- **Markets & Timeframes:** Starter watchlist `BTCUSDT`, `ETHUSDT`, `SOLUSDT` (Binance Spot Public in Phase 2) + `XAUUSD`, `EURUSD`, `NAS100` (`MOCK DATA` until Phase 2b verified); timeframes `15m`, `1h`, `4h`, `1D`.
- **Strictly Out of Scope (v1):** Public registration, multi-tenant SaaS, admin panels, subscriptions/billing/payment gateways, paid cloud/VPS hosting (optional Phase 10), profit guarantees, or unrestricted autonomous trading.
- **Quickstart:** See [./SETUP.md](./SETUP.md) for Windows PowerShell setup, `.env.example`, `pnpm doctor`, and Tailscale Serve mobile HTTPS instructions.

---

## 3. Documentation Index (All 13 Sibling Specs)

### Product
| Document | Purpose |
| :--- | :--- |
| [./PRD.md](./PRD.md) | Product identity, v1 exclusions, watchlist, 4 operating modes, 9 screens, risk/tilt guardrails, 10-phase roadmap |

### Architecture & UX Design
| Document | Purpose |
| :--- | :--- |
| [./ARCHITECTURE.md](./ARCHITECTURE.md) | 9 decoupled domains, `dependency-cruiser` rules, Event Bus, `/ws` snapshot-then-delta protocol, 3-state Feed Health, double-lock execution |
| [./DESIGN.md](./DESIGN.md) | Brand wordmark/icon SVGs, CSS/chart design tokens, Safety Status Bar, SMC/ICT overlay language, honest AI panel, mobile ergonomics |

### Data, API & Security
| Document | Purpose |
| :--- | :--- |
| [./DATABASE.md](./DATABASE.md) | SQLite WAL pragmas, ER diagram, 21 tables (`paper_*` vs `live_*`), immutability triggers, SHA-256 audit chain, online backups |
| [./API.md](./API.md) | `/api/v1/*` REST envelope, error codes, `no-store` headers, `Idempotency-Key`, server-enforced confirmation phrases, `/ws` protocol |
| [./AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | Threat model, revocable Argon2id/scrypt sessions, Tailscale Serve TLS, DPAPI vault, CSP/CSRF guards, Phase 8 permission preflight |

### Integrations & MCP
| Document | Purpose |
| :--- | :--- |
| [./INTEGRATIONS.md](./INTEGRATIONS.md) | Seeded MTF mock generator, Binance Spot + 23h WS rotation + 75% weight throttler + Testnet, Exness Phase 2b spike, Gemini/Ollama, Telegram |
| [./ADR_EXNESS_FX_SPIKE.md](./ADR_EXNESS_FX_SPIKE.md) | Phase 2b ADR & technical spike for `XAUUSD`, `EURUSD`, `NAS100` (MT5 sidecar vs. FX APIs vs. `MOCK DATA` retention in `v0.2.0`) |
| [./MCP_CONNECTION.md](./MCP_CONNECTION.md) | Dev-time MCP isolation (`context7`, `chrome-devtools`, disposable dev DB), pinned `.mcp.example.json`, Phase 7+ read-only `stdio` MCP server |

### Feature Spec, Implementation & Ops
| Document | Purpose |
| :--- | :--- |
| [./FEATURE_DEVELOPMENT.md](./FEATURE_DEVELOPMENT.md) | Zero-lookahead `onCandleClosed`, `smc-ict-baseline v1` parameters, 6-rule setup grading, Rule AST DSL, conservative backtesting, DoD |
| [./PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md) | Node 22 LTS baseline, monorepo scripts, `pnpm verify`, Phase 1 Slices `1A–1D`, 10-phase exit gates, Phase `6→8` & `8→9` soak gates |
| [./SETUP.md](./SETUP.md) | Windows PowerShell & macOS/Linux first-run setup, `pnpm doctor`, `pnpm setup:pin`, `.env.example`, Tailscale Serve, Ollama, NTP |
| [./VPS_DEPLOYMENT_AND_RECOVERY.md](./VPS_DEPLOYMENT_AND_RECOVERY.md) | Optional hardened VPS Docker deployment, TLS reverse-proxy templates, `ops:backup` / `ops:verify-backup` / `ops:hash-password`, restore drill, and incident runbooks |
| [./TESTING_AND_QA.md](./TESTING_AND_QA.md) | Zero-network CI isolation, coverage gates (`>= 90%`), 12 safety/chaos invariants `(a)–(l)`, `fast-check`, `@axe-core/playwright`, Manual UAT |
| [./DEBUGGING.md](./DEBUGGING.md) | Pino redaction + rotation, `X-Request-Id`/`correlationId`, `/system/health`, read-only CLI tools, 8 incident runbooks, 5-step triage |

---

## 4. Start Here by Task (Reading Map)

| Task / Workstream | Read First | Then Reference |
| :--- | :--- | :--- |
| **Starting Phase 1 (Slices `1A–1D`)** | [./PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md) | [./DESIGN.md](./DESIGN.md), [./DATABASE.md](./DATABASE.md), [./SETUP.md](./SETUP.md) |
| **Building Market-Data / Binance / Exness Adapters** | [./INTEGRATIONS.md](./INTEGRATIONS.md) | [./ARCHITECTURE.md](./ARCHITECTURE.md), [./API.md](./API.md) |
| **Implementing SMC/ICT Rules, Grading & Backtests** | [./FEATURE_DEVELOPMENT.md](./FEATURE_DEVELOPMENT.md) | [./DATABASE.md](./DATABASE.md), [./TESTING_AND_QA.md](./TESTING_AND_QA.md) |
| **Touching Risk Engine, Execution or Safety Controls** | [./ARCHITECTURE.md](./ARCHITECTURE.md) | [./AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md), [./API.md](./API.md), [./TESTING_AND_QA.md](./TESTING_AND_QA.md) |
| **Configuring Security, LAN Auth or Tailscale Serve** | [./AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [./SETUP.md](./SETUP.md), [./API.md](./API.md) |
| **Running QA, Fuzzing, Accessibility or DevTools MCP** | [./TESTING_AND_QA.md](./TESTING_AND_QA.md) | [./MCP_CONNECTION.md](./MCP_CONNECTION.md), [./FEATURE_DEVELOPMENT.md](./FEATURE_DEVELOPMENT.md) |
| **Triaging Incidents, `STALE` Feeds or `UNKNOWN` Orders** | [./DEBUGGING.md](./DEBUGGING.md) | [./DATABASE.md](./DATABASE.md), [./INTEGRATIONS.md](./INTEGRATIONS.md) |

---

## 5. Live 10-Phase Implementation Tracker

| Phase | Scope Summary | Milestone Tag | Status |
| :--- | :--- | :--- | :--- |
| **Phase 1 (1A–1D)** | Monorepo, SQLite P1, Fastify + Mock Adapter + `/ws`, PWA Shell, Charting + SMC Placeholders + Honest AI Panel | `v0.1.0-phase-1` | Complete |
| **Phase 2** | Binance Spot Public Adapter (`BTC/ETH/SOL`), `candles` persistence, 3-state Feed Health, Overview, Phase 2b Exness spike | `v0.2.0-phase-2` | Complete |
| **Phase 3** | Deterministic `analysis-engine` (`smc-ict-baseline v1`), MTF confluence, Killzones, Setup Grading, Signal Details | `v0.3.0-phase-3` | Complete |
| **Phase 4** | Provider-agnostic `ai-layer` (Gemini primary + Ollama fallback), `(signalId, promptVersion)` cache | `v0.4.0-phase-4` | Complete |
| **Phase 5** | Custom Strategy Builder, closed Rule AST DSL, AI rule translator (`is_enabled = 0` drafts) | `v0.5.0-phase-5` | Complete |
| **Phase 6** | Historical Backtesting, Bar-by-Bar Replay, isolated Paper Trading + Paper Tilt Guardrail | `v0.6.0-phase-6` | Complete |
| **Phase 7** | Trade Journal, PNG/WebP attachments, local + Telegram outbound alerts, optional read-only `stdio` MCP | `v0.7.0-phase-7` | Complete |
| **Phase 8** | Risk Engine 30s HMAC tokens, DPAPI live keys, Approval Mode UI, `LiveExecutionAdapter` (Testnet → bounded live) | `v0.8.0-phase-8` | Complete |
| **Phase 9** | Turbo Mode execution (unlocked strictly after Phase `8→9` Soak Gate) | `v0.9.0-phase-9` | Complete |
| **Phase 10 (10A–10C)** | Online SQLite backup/integrity & auth hardening (`10A`), hardened Docker/Caddy/Nginx/systemd & ops CLIs (`10B`), Mobile PWA polish, offline read-only UX, remote auth & System Ops UI (`10C`) | `v1.0.0-phase-10` | **Complete (Exit Gate)** |

---

## 6. Before You Code Checklist (Owner & Coding Agents)

- [ ] Node.js **22 LTS** (`>=22.0.0 <23.0.0`) and Corepack **`pnpm`** active (`pnpm doctor` clean).
- [ ] Read the task-mapped specs in §4 before editing files.
- [ ] Respect hard package boundaries enforced by `.dependency-cruiser.cjs` (`ARCHITECTURE.md §4`).
- [ ] Never introduce `VITE_*` secrets, raw UI hex literals, or live-execution imports inside paper/backtest code.
- [ ] Run `pnpm verify` (`typecheck`, `lint`, `dep-check`, `test`, `scan:secrets`) before every commit.
- [ ] Honor the **Phase-Boundary Stop Rule** after completing each phase exit gate.

---

## 7. Documentation Governance & Zero-Drift Rule

All 14 documents in `docs/` are governed by the **Zero-Drift Documentation Sync Matrix** in [./PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md): any PR changing API routes, DB migrations, env vars, SMC defaults, design tokens, or MCP boundaries **must** update the corresponding `docs/*.md` files in the same PR.
