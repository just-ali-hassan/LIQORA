# LIQORA

**Personal-Use, Local-First AI Trading Analysis & Execution Workspace**  
**Status:** `Phase 10 Complete (Slices 10A–10C) — Ready for Final Release Exit Gate (LIVE_TRADING_ENABLED=false)`

---

## Overview & Safety Boundaries

**LIQORA** is a single-owner, local-first responsive web application and standalone PWA designed to inspect market data using deterministic **Smart Money Concepts (SMC)** and **Inner Circle Trader (ICT)** frameworks across `15m`, `1h`, `4h`, and `1D` timeframes, explain setups transparently via an AI layer, support custom rule building, historical backtesting, and bar-by-bar replay, isolate paper trading, and eventually support strictly controlled, user-approved execution.

### Non-Negotiable Safety Guardrails
- **Default Signal Mode & Hard Live Lock:** `LIVE_TRADING_ENABLED=false` at boot; live execution routes are hard-locked (`403 LIVE_LOCKED`) and physically separated from paper/backtest code paths.
- **Provenance Honesty:** Mock/sample data is always unmistakably labeled `MOCK DATA` (never labeled `"LIVE"` without a verified adapter).
- **Strict UTC & Backend-Only Secrets:** Candle storage and audit logs use UTC epoch ms; API keys never touch frontend bundles (`VITE_*` prohibited), SQLite, or logs (Phase 8 live keys require Windows Credential Manager / DPAPI).
- **Deterministic Core & Non-Overridable Safety:** SMC/ICT math, Setup Grading (`A+`/`A`/`B`/`Skip`), Independent Risk Engine limits, Tilt cooldowns, Emergency Stop, and hash-chained `audit_events` cannot be overridden by AI.
- **Out of Scope (v1):** Public registration, multi-tenant SaaS, admin panels, subscriptions/billing/payments, paid cloud/VPS hosting (optional Phase 10), profit guarantees, or unrestricted autonomous trading.

---

## Tech Stack Snapshot

| Layer | Technology |
| :--- | :--- |
| **Runtime & Monorepo** | Node.js 22 LTS + `pnpm` workspaces + strict TypeScript + shared Zod contracts |
| **Frontend & Charting** | React + Vite + Tailwind CSS + `vite-plugin-pwa` + TradingView Lightweight Charts (Apache 2.0) |
| **Local Backend** | Fastify single-port runtime (`127.0.0.1:8787`, REST `/api/v1/*` + multiplexed `/ws`) |
| **Storage & Audit** | Local SQLite (`better-sqlite3` WAL + Drizzle ORM) under `%LOCALAPPDATA%\LIQORA\` |
| **Market Data & AI** | Seeded MTF Mock (Phase 1) → Binance Spot Public (Phase 2) → Exness/FX spike (Phase 2b); Gemini API primary + local Ollama fallback (Phase 4) |
| **Mobile Remote Access** | Tailscale Serve HTTPS (`tailscale serve`) + revocable Argon2id/scrypt session auth |

---

## Quickstart & Engineering Documentation

- **Local Setup, Preflight & Mobile PWA Guide:** [./docs/SETUP.md](./docs/SETUP.md)
- **Full Engineering Documentation Hub (All 14 Specs & Top-10 Invariants):** [./docs/Readme.md](./docs/Readme.md)
- **Implementation Plan & Phase 1 Slices (`1A–1D`):** [./docs/PROJECT_IMPLEMENTATION.md](./docs/PROJECT_IMPLEMENTATION.md)
- **Core Specifications:** [./docs/PRD.md](./docs/PRD.md) | [./docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | [./docs/DESIGN.md](./docs/DESIGN.md) | [./docs/AUTHENTICATION_AND_SECURITY.md](./docs/AUTHENTICATION_AND_SECURITY.md)

---

## Risk & Open-Source Attribution Notice

LIQORA is a personal analysis and execution tool—not financial advice and carries no guarantee of profit. Chart rendering uses open-source **TradingView Lightweight Charts** (Apache License 2.0), created by TradingView ([https://www.tradingview.com/](https://www.tradingview.com/)).
