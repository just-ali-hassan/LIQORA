# LIQORA — System Architecture

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Product Baseline:** [PRD.md](./PRD.md)

---

## 1. Purpose & Architectural Principles

This document defines the modular architecture, dependency boundaries, internal messaging, real-time transport, state machines, and fail-safe mechanisms for **LIQORA**.

### Core Architectural Principles
1. **Deterministic Core, AI on the Side:** Market structure, overlays, setup grading, position sizing, and risk validation are strictly deterministic. The AI layer consumes deterministic outputs asynchronously and has zero control over order execution or risk limits.
2. **Fail-Closed by Default:** Unknown feed state, stale data, ambiguous broker responses, SQLite write errors, or expired/mismatched approval tokens immediately block new entries.
3. **One Process, One Port:** Daily local execution runs inside a single Fastify process serving the built PWA, REST API, and multiplexed WebSocket on one origin.
4. **Provider-Agnostic Adapters:** Market data, chart rendering, AI providers, alerts, and order execution sit behind strict TypeScript interfaces defined in `packages/contracts`.
5. **UTC Everywhere Internally:** All stored candles, events, and logs use UTC timestamps. IANA timezone conversion occurs strictly at display and session-window layers.
6. **Event-Driven Auditability:** Every safety-relevant transition traverses the typed internal Event Bus and persists to an append-only, hash-chained audit log.

---

## 2. Runtime Topology & Serving Model

### Development vs. Daily Local Runtime
- **Development Mode (`pnpm dev`):** Vite runs the `apps/web` dev server with HMR and proxies `/api/*` and `/ws` directly to the local Fastify backend (`apps/backend`).
- **Daily Local Mode:** Fastify acts as the single unified runtime on one port (`LIQORA_PORT`, default `8787`), serving the static PWA bundle, REST endpoints (`/api/*`), and multiplexed WebSocket (`/ws`).
- **Network Binding:** Defaults strictly to `127.0.0.1` (localhost-only). Binding to a LAN or Tailscale interface is opt-in and requires the single-user PIN/passphrase gate to be configured (specified in `AUTHENTICATION_AND_SECURITY.md`).
- **Same-Origin Advantage:** Serving UI, REST, and `/ws` from one origin eliminates CORS configuration issues and ensures `httpOnly` auth cookies work cleanly across desktop and mobile browsers.

### System Context

```mermaid
flowchart LR
    UI["Browser / PWA (Desktop and Mobile)"]
    Server["Fastify Local Backend (REST + /ws + Static PWA)"]

    subgraph Core["Backend Internal Modules"]
        Bus["Typed Internal Event Bus"]
        MD["Market-Data Adapters"]
        RB["Candle and Overlay Ring Buffer"]
        AE["Deterministic Analysis Engine"]
        AI["AI Layer (Async)"]
        RE["Independent Risk Engine"]
        EX["Execution Adapters (Paper and Live)"]
        DB["SQLite Storage and Audit Log"]
        WD["System Health Watchdog"]
        AL["Alert Dispatcher"]
    end

    subgraph Ext["External Systems (Backend-Only)"]
        Binance["Binance Public API (Phase 2)"]
        Gemini["Gemini API (Primary AI)"]
        Ollama["Ollama Localhost (Fallback AI)"]
        MT5["Optional MT5 Sidecar (127.0.0.1)"]
        TG["Telegram Bot Webhook (Phase 7)"]
    end

    UI <-->|"HTTP + WS (Same Origin)"| Server
    Server <--> Bus
    Server <--> MD
    Server <--> RB
    Server <--> AE
    Server <--> AI
    Server <--> RE
    Server <--> EX
    Server <--> DB
    Server <--> WD
    Server <--> AL

    MD <--> Binance
    MD <-->|"Disabled by default"| MT5
    EX <-->|"Disabled by default"| MT5
    AI --> Gemini
    AI --> Ollama
    AL --> TG
```

---

## 3. Module Catalog (9 Domains → Monorepo Packages)

| Domain / Module | Workspace Path | Core Responsibility | Phase Introduced |
| :--- | :--- | :--- | :--- |
| **1. Frontend UI** | `apps/web` | Responsive React + Vite + Tailwind PWA implementing the 9 planned screens, safety banners, and WS client state. | Phase 1 (shell + Live Chart) |
| **2. Charting Module** | `apps/web/src/charting` | Isolated TradingView Lightweight Charts (Apache 2.0) wrapper + custom canvas Series Primitives for SMC/ICT overlays. Zero provider knowledge. | Phase 1 |
| **3. Local Backend** | `apps/backend` | Composition root: loads backend-only secrets, mounts Fastify REST/WS, owns the Event Bus, ring buffers, and watchdog. | Phase 1 |
| **Shared Contracts** | `packages/contracts` | Pure Zod schemas, DTOs, `LiqoraEvent` union, state enums, and canonical hashing types shared across frontend and backend. | Phase 1 |
| **4. Market-Data Adapters** | `packages/market-data` | `MarketDataAdapter` interface, `MockMarketDataAdapter` (`MOCK DATA`), `BinancePublicAdapter`, and future `Mt5BridgeAdapter`. | Phase 1 (Mock), Phase 2 (Binance) |
| **5. Analysis Engine** | `packages/analysis-engine` | Pure deterministic SMC/ICT math (swings, BOS/CHOCH, OB, FVG, liquidity sweeps, POI, Killzones, Setup Grading, rule AST evaluator). | Phase 3 (interfaces in Phase 1) |
| **6. AI Layer** | `packages/ai-layer` | Provider-agnostic LLM client (Gemini primary, Ollama fallback) with Zod validation for setup rationales and NL-to-rule drafts. | Phase 4 |
| **7. Risk Engine** | `packages/risk-engine` | Pure deterministic limit validator + HMAC-SHA256 single-use approval token signer/verifier (`TTL <= 30s`). | Phase 6 (Paper), Phase 8 (Live) |
| **8. Execution Adapters** | `packages/execution` | Physically separated `execution/paper` (`PaperExecutionAdapter`) and `execution/live` (`LiveExecutionAdapter` stub, hard-disabled by default). | Phase 6 (Paper), Phase 8 (Live) |
| **9. Storage & Audit** | `packages/storage` | SQLite (`better-sqlite3` WAL + Drizzle ORM) repositories and immutable, hash-chained `audit_events` store. | Phase 1 |

---

## 4. Module Dependency Rules (Hard Boundaries)

Boundaries are enforced continuously via TypeScript project references and `dependency-cruiser` lint rules in CI. Any forbidden import fails the build.

| Package / App | Allowed Internal Imports | Strictly Forbidden |
| :--- | :--- | :--- |
| `packages/contracts` | None (only `zod`) | Any workspace package, Node I/O, secrets |
| `packages/analysis-engine` | `packages/contracts` | Network I/O, `Date.now()` / wall-clock reads (time passed as input), `Math.random()`, `execution`, `ai-layer`, `storage` |
| `packages/risk-engine` | `packages/contracts` (`node:crypto` for HMAC) | `execution`, `ai-layer`, `market-data`, `storage` |
| `packages/ai-layer` | `packages/contracts` | `risk-engine`, `execution`, `storage` writers, order submission APIs |
| `packages/market-data` | `packages/contracts` | `execution`, `risk-engine`, `ai-layer`, `storage` |
| `packages/execution` | `packages/contracts`, `packages/risk-engine` (`verifyApprovalToken` export only) | Importing `execution/live` from `execution/paper`, backtest, or replay paths; importing `ai-layer` |
| `packages/storage` | `packages/contracts` | `execution`, `market-data`, `ai-layer`, `apps/backend` |
| `apps/backend` | All `packages/*` (sole composition root) | Importing `apps/web` source |
| `apps/web` | `packages/contracts` (types and Zod schemas only) | Importing any backend package, SQLite, LLM SDKs, or exchange APIs directly |

### Module Dependency Graph

```mermaid
flowchart TD
    Web["apps/web (UI + Charting)"]
    Backend["apps/backend (Composition Root)"]
    Contracts["packages/contracts"]
    Analysis["packages/analysis-engine"]
    Risk["packages/risk-engine"]
    AI["packages/ai-layer"]
    Market["packages/market-data"]
    ExecPaper["packages/execution/paper"]
    ExecLive["packages/execution/live"]
    Storage["packages/storage"]

    Web --> Contracts
    Backend --> Contracts
    Backend --> Analysis
    Backend --> Risk
    Backend --> AI
    Backend --> Market
    Backend --> ExecPaper
    Backend --> ExecLive
    Backend --> Storage

    Analysis --> Contracts
    Risk --> Contracts
    AI --> Contracts
    Market --> Contracts
    Storage --> Contracts
    ExecPaper --> Contracts
    ExecLive --> Contracts
    ExecLive -->|"verifyApprovalToken only"| Risk
```

---

## 5. Typed Internal Event Bus

All domain state changes flow through a single in-process typed Event Bus defined in `packages/contracts` (`LiqoraEvent` discriminated union).

### Envelope & Dispatch Semantics
- **Envelope Shape:** `{ eventId (ULID), type, seq (global monotonic uint64), occurredAtUtc, source, correlationId, payload }`.
- **Synchronous Safety Path:** Safety-critical subscribers (`audit_events` writer and Risk/System state reducers) execute **synchronously** before `bus.emit()` returns.
- **Asynchronous Fan-Out:** UI WebSocket broadcasting, AI explanation generation, and Alert Dispatching subscribe asynchronously so slow I/O never stalls deterministic pipelines.
- **Write-Ahead Audit Rule:** `OrderRequested` **must** be durably committed to SQLite `audit_events` *before* `ExecutionAdapter.submitOrder()` is invoked. If the audit write fails, the order is aborted immediately and `SystemError` + `WatchdogStatusChanged (CRITICAL)` are emitted.

### Event Catalog

| Event Type | Primary Producer | Primary Consumers |
| :--- | :--- | :--- |
| `CandleUpdated` | Market-Data Ingestion | Ring Buffer (forming bar), WS Hub (`candles` topic) |
| `CandleClosed` | Market-Data Ingestion | Ring Buffer, Analysis Engine, WS Hub, Audit (optional) |
| `FeedHealthChanged` | Feed Health Monitor | Risk State Reducer, Watchdog, WS Hub (`system_health`), Audit |
| `OverlaysComputed` | Analysis Engine | Ring Buffer Overlay Cache, WS Hub (`overlays` topic) |
| `SetupDetected` | Analysis Engine | Setup Grader, Audit, WS Hub (`signals` topic) |
| `SetupGraded` | Analysis Engine | AI Layer (async), Alert Dispatcher, WS Hub (`signals`), Audit |
| `AiExplanationReady` | AI Layer | Signal Store, WS Hub (`signals` topic) |
| `AiDegraded` | AI Layer / Watchdog | Watchdog, WS Hub (`system_health`), Audit |
| `OrderIntentCreated` | Approval/Turbo/Paper Orchestrator | Risk Engine, Audit |
| `RiskEvaluated` | Risk Engine | Order Orchestrator, Audit, WS Hub (`risk_state`) |
| `OrderAwaitingApproval` | Approval Orchestrator | Alert Dispatcher, WS Hub (`mode_state` / `alerts`), Audit |
| `OrderUserApproved` | REST API Handler | Order Orchestrator, Audit |
| `OrderUserRejected` | REST API Handler | Order Orchestrator, Audit |
| `OrderApprovalExpired` | Approval Timer | Order Orchestrator, Audit, WS Hub |
| `OrderRequested` | Order Orchestrator (Write-Ahead) | Audit (sync commit required), Execution Adapter |
| `OrderAcknowledged` | Execution Adapter | Order Store, WS Hub, Audit |
| `OrderFilled` | Execution Adapter | Position/Risk State Reducer, Journal Draft, Alert Dispatcher, Audit |
| `OrderRejectedByBroker` | Execution Adapter | Order Store, Alert Dispatcher, Audit |
| `OrderStateUnknown` | Execution Adapter | Watchdog (trips global entry block), Reconciler, Alert Dispatcher, Audit |
| `PositionClosed` | Execution Adapter / Paper Broker | Risk/Tilt Evaluator, Journal, Audit |
| `TiltLockEngaged` | Risk/Tilt Evaluator | Risk State Reducer, Alert Dispatcher, WS Hub (`risk_state`), Audit |
| `TiltOverrideUsed` | REST API Handler (Owner Confirm) | Risk State Reducer, Audit |
| `EmergencyStopEngaged` | REST API / Watchdog | Risk State Reducer, Execution Gate, Alert Dispatcher, WS Hub, Audit |
| `EmergencyStopReleased` | REST API Handler (Owner Confirm) | Risk State Reducer, Audit |
| `ModeChanged` | Mode Controller | WS Hub (`mode_state`), Audit |
| `LiveGateChanged` | Mode Controller | WS Hub (`mode_state`), Audit |
| `WatchdogStatusChanged` | System Health Watchdog | Execution Gate, WS Hub (`system_health`), Alert Dispatcher, Audit |
| `AlertDispatched` | Alert Dispatcher | Audit, WS Hub (`alerts`) |
| `SystemError` | Any Module | Watchdog, Audit |

---

## 6. Real-Time Transport Contract (REST + Multiplexed `/ws`)

REST handles historical queries, CRUD operations, and authoritative state snapshots. The single multiplexed WebSocket (`/ws`) pushes real-time deltas.

### WebSocket Envelope & Topics
- **Envelope:** `{ v: 1, topic, kind: 'snapshot_ref' | 'delta' | 'heartbeat' | 'error', seq, snapshotVersion, sentAtUtc, data }`
- **Stream Topics (Per-View):**
  - `market:<symbol>:<tf>`
  - `overlays:<symbol>:<tf>`
  - `signals`
- **Global Topics (Always Subscribed):**
  - `risk_state` (open exposure, daily/weekly loss, tilt lock, active limits)
  - `alerts` (in-app notifications & chimes)
  - `system_health` (watchdog status, per-provider feed health, AI status)
  - `mode_state` (operating mode, auto-trading gate, emergency stop state)

### Topic-Based Subscriptions
- Clients send `{ op: 'subscribe' | 'unsubscribe', topics: string[] }`.
- To minimize mobile battery and bandwidth usage, `apps/web` subscribes **only** to the active `(symbol, timeframe)` stream topics plus the 4 global topics. Switching symbols or timeframes unsubscribes the previous stream topics before subscribing to the new ones.
- The backend pushes zero events for unsubscribed topics.

### Snapshot-Then-Delta Resync Protocol
Every topic maintains a monotonic per-topic `seq` integer paired with a `snapshotVersion`.
1. Client opens `/ws`, subscribes to target topics, and **buffers** incoming `delta` frames locally.
2. Client calls `GET /api/snapshots/{topicParams}` to fetch the authoritative snapshot `{ snapshotVersion, seq, data }`.
3. Client applies the snapshot, **discards** buffered deltas where `delta.seq <= snapshot.seq`, and applies remaining buffered deltas strictly in order.
4. Any sequence gap (`received.seq !== lastSeq + 1`), WebSocket reconnect, browser `online` event, or mobile tab wake (`document.visibilityState === 'visible'`) triggers an immediate resync for all active subscribed topics.

### Transport Heartbeat
- Server sends a WebSocket `ping` frame every `10s`.
- If no `pong` is received within `20s`, the server terminates the dead socket.
- Client reconnects using exponential backoff (`1s`, `2s`, `4s`, `8s`, `16s`, capped at `30s` with random jitter).

### Reconnect & Mobile-Wake Resync Sequence

```mermaid
sequenceDiagram
    participant Mobile as "Mobile Browser (PWA)"
    participant WS as "Fastify /ws Hub"
    participant REST as "Fastify REST /api/snapshots"

    Note over Mobile,WS: Mobile tab wakes or WS reconnects
    Mobile->>WS: "Connect and send subscribe for active topics"
    WS-->>Mobile: "Buffer incoming deltas (seq 43, 44)"
    Mobile->>REST: "GET /api/snapshots (candles, overlays, global)"
    REST-->>Mobile: "Return snapshot (snapshotVersion 7, seq 42)"
    Mobile->>Mobile: "Replace local state with snapshot at seq 42"
    Mobile->>Mobile: "Drop buffered deltas at or below seq 42"
    Mobile->>Mobile: "Apply seq 43 then seq 44 in order"
    loop Every 10s
        WS->>Mobile: "WS ping"
        Mobile-->>WS: "WS pong"
    end
```

---

## 7. Market-Data Adapter Interface & Feed Health

### Adapter Interface Contract
All market-data sources implement `MarketDataAdapter` (`packages/market-data`):

```ts
export interface MarketDataAdapter {
  readonly id: string;                 // e.g., 'mock', 'binance-public', 'exness-mt5'
  readonly provenance: 'MOCK' | 'VERIFIED';
  readonly capabilities: {
    supportedTimeframes: Timeframe[];
    supportsLiveStream: boolean;
    hasScheduledClosures: boolean;     // false for 24/7 crypto, true for FX/Metals/Indices
  };
  getHistory(symbol: string, tf: Timeframe, range: TimeRangeUtc): Promise<Candle[]>;
  subscribeCandles(symbol: string, tf: Timeframe, onCandle: (c: Candle) => void): Promise<UnsubscribeFn>;
  getSessionCalendar(symbol: string): SessionCalendar;
  getTransportHealth(): { lastHeartbeatUtc: number; connected: boolean };
  close(): Promise<void>;
}
```

- Every emitted `Candle` carries `{ symbol, tf, openTimeUtc, closeTimeUtc, o, h, l, c, v, isClosed, provider, provenance }`.
- `MockMarketDataAdapter` sets `provenance: 'MOCK'`. The UI derives the `MOCK DATA` badge directly from `provenance`—never from a hardcoded screen flag.

### 3-State Feed Health Model
Feed health per `(provider, symbol)` uses exactly three states: `HEALTHY`, `MARKET_CLOSED`, and `STALE`. Every adapter starts in `STALE` (fail-closed) until initial snapshot backfill succeeds and a live transport heartbeat is confirmed.

1. **Transport Heartbeat vs. Trade Ticks:** The monitor tracks WS keepalive/ping-pong separately from price ticks. During open hours, a quiet symbol with an active transport heartbeat remains `HEALTHY`.
2. **`HEALTHY` → `STALE`:** Triggered during open market hours if **either**:
   - More than `15s` elapse with **neither** a transport heartbeat **nor** a tick, **OR**
   - More than `5s` elapse past an expected closed candle boundary without receiving the closed candle.
3. **`HEALTHY` / `STALE` → `MARKET_CLOSED`:** Triggered by the instrument's `SessionCalendar` (e.g., Forex/Gold/Index weekend closures or daily rollover). Suppresses false-alarm `STALE` warning banners while still blocking new orders. Crypto (`Binance`) is 24/7 (`hasScheduledClosures: false`), so any dropout is always `STALE`.
4. **`STALE` → `HEALTHY`:** Allowed **only** after transport reconnect, REST backfill of all missed closed candles, and a continuity check verifying zero missing `openTimeUtc` intervals in the ring buffer.
5. **Reconnect Backoff:** Provider WS reconnects use exponential backoff (`1s`, `2s`, `4s`, … capped at `60s` with jitter).
6. **Order Eligibility:** `OrderIntent` validation rejects any symbol whose feed health is not `HEALTHY`.

```mermaid
stateDiagram-v2
    [*] --> STALE: "Boot fail-closed"
    STALE --> HEALTHY: "Connected + REST backfill + gap-free check"
    HEALTHY --> STALE: "Over 15s no heartbeat and no tick OR over 5s missed candle close"
    HEALTHY --> MARKET_CLOSED: "Scheduled session close (FX, Metals, Indices)"
    STALE --> MARKET_CLOSED: "Scheduled session close reached"
    MARKET_CLOSED --> HEALTHY: "Session open + fresh REST snapshot + heartbeat"
    MARKET_CLOSED --> STALE: "Session open failed to connect"
```

---

## 8. Analysis Pipeline & In-Memory Ring Buffer

### Deterministic Sliding-Window Ring Buffer
- Maintained in `apps/backend` per active `(provider, symbol, tf)` key.
- **Candle Capacity:** Deterministic sliding window capped at `1,000` candles by default (configurable between `500` and `1,000`). Appending beyond capacity evicts the oldest candle.
- **Active-Key Cap:** Maximum `12` active `(provider, symbol, tf)` buffers in memory. Opening a 13th key evicts the least-recently-subscribed inactive buffer (LRU) so RAM footprint stays flat and predictable.

### Closed-Candle Deterministic Execution (Zero Repainting)
- Forming bars (`isClosed === false`) update only the live chart price bar via `CandleUpdated`.
- Deterministic SMC/ICT analysis (`packages/analysis-engine`) executes **only** on `CandleClosed` events (and initial snapshot load).
- On `CandleClosed`, the orchestrator updates the ring buffer, runs incremental SMC/ICT detection (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Killzones`) plus MTF bias alignment across higher timeframes, and computes a deterministic `inputHash` (`SHA-256` over the candle window + strategy ID + strategy version + parameter values).
- `OverlaysComputed`, `SetupDetected`, and `SetupGraded` are emitted to the Event Bus, cached against `inputHash`, pushed to `/ws`, and handed off asynchronously to the AI Layer.

```mermaid
sequenceDiagram
    participant Adapter as "MarketDataAdapter"
    participant Buffer as "Ring Buffer (Max 1000)"
    participant Bus as "Typed Event Bus"
    participant Engine as "Analysis Engine (Pure)"
    participant AI as "AI Layer (Async)"
    participant Hub as "Fastify /ws Hub"

    Adapter->>Bus: "Emit CandleUpdated (forming)"
    Bus->>Buffer: "Update latest forming bar"
    Bus-->>Hub: "Push forming candle delta"

    Adapter->>Bus: "Emit CandleClosed"
    Bus->>Buffer: "Commit closed candle and evict oldest if full"
    Bus->>Engine: "Run deterministic SMC and Setup Grading"
    Engine-->>Bus: "Emit OverlaysComputed + SetupDetected + SetupGraded"
    Bus-->>Hub: "Push deterministic overlays and signal to UI"
    Bus--)AI: "Async request rationale for setup inputHash"
    AI--)Bus: "Emit AiExplanationReady or AiDegraded"
    Bus--)Hub: "Push AI rationale attachment (never blocks chart)"
```

---

## 9. AI Layer & Strict Fault Isolation

- **Off the Critical Path:** Charts, deterministic overlays, setup grades, alerts, and the Risk Engine never wait on LLM responses.
- **Provider Chain:** `Gemini API` (primary) → `Ollama` (local fallback) → `DETERMINISTIC_ONLY` mode.
- **Timeouts & Circuit Breaker:**
  - Hard `15s` per-call request timeout (`AI_REQUEST_TIMEOUT_MS=15000`) via `AbortController`.
  - Per-provider circuit breaker: `5` failures within a `2-minute` window opens the breaker for `60s`, followed by a single half-open probe.
- **Schema Enforcement & Caching:**
  - All LLM responses must pass strict `zod` schema validation (`rationale`, `invalidationSummary`, `riskRewardSummary`, `qualifiedConfidence`, `evidenceChecklist`). Invalid JSON/shapes are discarded, logged as `SystemError`, and trigger fallback.
  - Validated outputs are cached in memory/SQLite by `setup.inputHash` to avoid redundant API calls.
- **Graceful Degradation:** When both Gemini and Ollama fail or trip breakers, `AiDegraded` is emitted; the UI displays *"AI explanation unavailable — deterministic analysis only"* while all charting, SMC/ICT signals, and risk checks remain 100% operational.
- **Hard Capability Boundary:** `packages/ai-layer` cannot emit `OrderIntentCreated`, alter risk limits, switch operating modes, or release Emergency Stop.

---

## 10. Risk Engine, Approval Tokens & Double-Lock Execution Isolation

### Independent Risk Evaluation
`RiskEngine.evaluate(orderIntent, accountState, riskLimits, systemState)` is a pure function enforcing all baseline PRD rules:
- `1.0%` max risk per trade
- `2.5%` max concurrent open risk across open positions
- `3.0%` max daily loss
- `6.0%` max weekly loss
- `3` max concurrent open positions
- `1:2` (`2.0`) minimum R:R
- `5` max daily trades
- Verified instrument & allowed trading-session checks
- Tilt / Cooldown lock check (`3` consecutive losses or `3%` daily loss limit)

### Hash-Bound Single-Use Approval Tokens
- Signed via `HMAC-SHA256` using an ephemeral per-boot 256-bit secret held **only** in backend RAM (invalidated automatically on process restart).
- **Token Claims:** `{ tokenId, clientOrderId, payloadHash, mode, issuedAtUtc, expiresAtUtc }`.
- **TTL & Single-Use:** `expiresAtUtc - issuedAtUtc <= 30s`. `ExecutionAdapter` records every `tokenId` in an in-memory consumed set and rejects expired or replayed tokens.
- **Canonical `payloadHash`:** `SHA-256` of canonical JSON (sorted keys) over `{ symbol, side, type, qty, entry, sl, tp, mode }`, where all prices and quantities are normalized to fixed-precision decimal strings matching the instrument's tick and step sizes (zero IEEE-754 floating-point ambiguity).
- **Approval Mode Timing:** Initial order preview runs a *provisional* risk check. Only when the owner clicks **Approve** does the backend run the final risk evaluation against live state and mint the 30s token immediately prior to submission—ensuring human review time never races the token TTL.

### Double-Lock Isolation ("Code + Config + Runtime")

| Lock Layer | Enforcement Mechanism |
| :--- | :--- |
| **1. Code Lock** | `packages/execution/paper` (`PaperExecutionAdapter`) and `packages/execution/live` (`LiveExecutionAdapter`) are physically separate submodules. The execution factory unconditionally binds `PaperExecutionAdapter` whenever context is `PAPER`, `BACKTEST`, or `REPLAY`. `dependency-cruiser` forbids any simulation/paper/backtest path from importing `execution/live`. |
| **2. Config Lock** | `LIVE_TRADING_ENABLED` defaults to `false`, is read once at process boot, and is immutable at runtime. Changing it requires editing local config and restarting the backend. When `false`, `LiveExecutionAdapter` is never instantiated. |
| **3. Runtime Gate** | `canOpenNewPositions` evaluates `true` **only** when all conditions hold simultaneously: Auto-Trading master gate ON ∧ mode ∈ `{APPROVAL, TURBO}` ∧ Emergency Stop `DISARMED` ∧ symbol feed `HEALTHY` ∧ Watchdog ≠ `CRITICAL` ∧ Tilt lock inactive ∧ zero orders in `UNKNOWN` state ∧ final Risk Engine `APPROVED` ∧ valid unconsumed HMAC token whose `payloadHash` matches the outbound order payload. |

### Order Idempotency (`clientOrderId`)
- Generated once at `OrderIntentCreated` as `lq-<ULID>`.
- Enforced with a `UNIQUE` index in SQLite and forwarded to the broker (e.g., Binance `newClientOrderId`).
- Retries, network hiccups, or UI double-clicks carrying the same `clientOrderId` return the existing order record and never dispatch a duplicate broker order.

---

## 11. State Machines

### 11.1 Operating Mode State Machine

```mermaid
stateDiagram-v2
    [*] --> SIGNAL: "Default on boot"
    SIGNAL --> APPROVAL: "LIVE_TRADING_ENABLED + Master Gate ON"
    APPROVAL --> SIGNAL: "Owner disables Master Gate or selects Signal"
    APPROVAL --> TURBO: "Explicit Turbo opt-in + Testing gate passed"
    TURBO --> APPROVAL: "Owner steps down to Approval"
    TURBO --> SIGNAL: "Owner disables Master Gate or selects Signal"
```

| Transition | Guard / Precondition | Side Effect |
| :--- | :--- | :--- |
| `* → SIGNAL` | Always allowed (1-click safety downgrade). | Emits `ModeChanged`; cancels pending approval prompts. |
| `SIGNAL → APPROVAL` | `LIVE_TRADING_ENABLED === true` at boot AND Auto-Trading Master Gate enabled. | Emits `ModeChanged` + `LiveGateChanged`. |
| `APPROVAL → TURBO` | Explicit Turbo opt-in confirmed AND backtest/paper/approval testing gates verified. | Emits `ModeChanged`. |
| Any `CRITICAL` / `EmergencyStop` | Does not silently mutate configured mode label; overrides runtime execution gate to **blocked**. | Emits `EmergencyStopEngaged` or `WatchdogStatusChanged`. |

### 11.2 Emergency Stop State Machine

```mermaid
stateDiagram-v2
    [*] --> DISARMED: "Initial clean state (persisted across restarts)"
    DISARMED --> ENGAGED: "1-tap UI Stop OR Watchdog Critical"
    ENGAGED --> DISARMED: "Explicit owner confirmation only"
```

- **1-Tap Engage:** Immediately blocks all new entries across Approval, Turbo, and Paper modes.
- **Separate Close-Positions Policy:** `closeOpenPositionsOnStop` defaults to `false`. Only if explicitly configured `true` by the owner does engaging Emergency Stop also emit market-close intents for open positions via the audited execution path.
- **Restart Persistence:** If Emergency Stop was `ENGAGED` prior to a crash/restart, it remains `ENGAGED` on boot.

### 11.3 Order Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PREVIEW: "Provisional Risk Check"
    PREVIEW --> AWAITING_USER_APPROVAL: "Approval Mode"
    PREVIEW --> RISK_FINAL_CHECK: "Turbo Mode"
    AWAITING_USER_APPROVAL --> USER_REJECTED: "Owner Rejects"
    AWAITING_USER_APPROVAL --> APPROVAL_EXPIRED: "Preview TTL elapsed"
    AWAITING_USER_APPROVAL --> RISK_FINAL_CHECK: "Owner Approves"
    RISK_FINAL_CHECK --> RISK_REJECTED: "Final Risk Check Failed"
    RISK_FINAL_CHECK --> TOKEN_ISSUED: "Approved + Hash-Bound 30s Token"
    TOKEN_ISSUED --> SUBMITTING: "Audit Write-Ahead Committed"
    SUBMITTING --> ACKNOWLEDGED: "Broker Ack"
    SUBMITTING --> BROKER_REJECTED: "Broker Reject"
    SUBMITTING --> UNKNOWN: "Timeout or Ambiguous Response"
    UNKNOWN --> ACKNOWLEDGED: "Reconciled by clientOrderId"
    UNKNOWN --> BROKER_REJECTED: "Reconciled as Not Found or Rejected"
    ACKNOWLEDGED --> PARTIALLY_FILLED: "Partial Fill"
    PARTIALLY_FILLED --> FILLED: "Final Fill"
    ACKNOWLEDGED --> FILLED: "Full Fill"
    ACKNOWLEDGED --> CANCELLED: "Cancelled"
    FILLED --> CLOSED: "SL, TP, or Manual Close"
```

- **`UNKNOWN` Order Handling:** Any timeout (`> 10s`) or ambiguous broker response transitions the order to `UNKNOWN` and triggers a **global new-entry block** until automated or owner-assisted reconciliation queries the broker by `clientOrderId` and resolves the order to a terminal/known state.

---

## 12. System Health Watchdog & Circuit Breakers

The Watchdog tracks system integrity continuously and publishes aggregate status (`OK` | `DEGRADED` | `CRITICAL`) over the `system_health` WS topic.

| Monitored Signal | Threshold / Condition | Health Status | Automatic System Action |
| :--- | :--- | :--- | :--- |
| **Feed Health (per symbol)** | `STALE` (over `15s` no heartbeat/tick or over `5s` missed candle close) | `DEGRADED` | Blocks new orders for affected symbol; triggers REST backfill + reconnect. |
| **WebSocket Client Drops** | Over `5` client drops within `1 minute` | `DEGRADED` | Logs diagnostic event; surfaces connection warning in UI shell. |
| **SQLite Write Failure** | Any failed audit or state write | `CRITICAL` | Trips global trading lock immediately (if audit fails, trading halts). |
| **Node Event-Loop Lag** | Over `500ms` sustained for `10s` | `DEGRADED` | Warns owner; pauses non-essential background jobs (backtest/AI) first. |
| **Broker Order Timeout** | Over `10s` or ambiguous response | `CRITICAL` | Marks order `UNKNOWN`; locks all new entries pending `clientOrderId` reconciliation. |
| **AI Provider Breaker** | `5` failures in `2 minutes` | `OK` (AI `DEGRADED` flag only) | Switches to fallback/deterministic-only; **never** blocks charts or Risk Engine. |
| **MT5 Sidecar Timeout** | Over `5s` data / `10s` order | `DEGRADED` / `CRITICAL` | Marks MT5 feed `STALE` or order `UNKNOWN`; Fastify remains non-blocking. |

---

## 13. Storage & Audit Architecture

- **Database Engine:** Local SQLite in **WAL mode** (`better-sqlite3` + Drizzle ORM), stored in a dedicated local data directory outside source control.
- **Immutable Audit Log (`audit_events`):**
  - Protected by SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers executing `RAISE(ABORT, 'audit_events is append-only')`.
  - Each row stores `prevHash` and `hash = SHA-256(prevHash + canonicalEventJson)` to provide cryptographic tamper evidence across the local chain.
  - **Secret Redaction:** Event serialization passes through a mandatory key/token redactor before hitting SQLite or logs.
  - Full table schemas, indexes, and retention policies are defined in `DATABASE.md`.

---

## 14. Optional Exness / MT5 Sidecar Boundary

- **Disabled by Default:** Not started or required for Phases 1–2a (Mock & Binance Public).
- **Loopback-Only Isolation:** If Exness later requires Windows MetaTrader 5 Python bindings, the bridge runs as a separate local process bound strictly to `127.0.0.1` over HTTP/WS.
- **Per-Launch Auth:** Fastify generates or shares a per-launch random bearer token (never logged or exposed to frontend) required on every sidecar request.
- **Strict Adapter Wrapping & Timeouts:** Exposed strictly through `MarketDataAdapter` and `ExecutionAdapter` implementations using `AbortController` timeouts (`5s` for market data, `10s` for order operations) so an unresponsive MT5 terminal trips feed `STALE` or order `UNKNOWN` rather than hanging Fastify.

---

## 15. Failure-Mode Matrix

| Failure Scenario | Detection | System Response | User-Visible Effect | Recovery Path |
| :--- | :--- | :--- | :--- | :--- |
| **Binance WS Drop** | Close/error event or over `15s` no pong/tick | Mark feed `STALE`; block orders for symbol; start backoff reconnect | Amber/Red `STALE` badge + order-blocked banner | Reconnect + REST backfill + continuity check → `HEALTHY` |
| **Quiet Open Market** | No price ticks, WS ping/pong still active | Keep feed `HEALTHY` | Normal `HEALTHY` status (no false alarm) | Automatic on next tick/candle |
| **Scheduled Market Close** | Instrument `SessionCalendar` window | Transition to `MARKET_CLOSED`; block orders | Neutral `MARKET CLOSED` badge (no alarm) | Automatic at session open + fresh snapshot |
| **REST Backfill Fails** | HTTP error/timeout during gap fill | Keep feed `STALE`; retry with backoff | `STALE` banner persists; orders remain blocked | Succeeding backfill restores `HEALTHY` |
| **Candle Gap Detected** | Missing `openTimeUtc` step in ring buffer | Reject transition to `HEALTHY`; re-request range | `STALE` badge until contiguous history loaded | Gap filled by REST history |
| **AI Timeout / Rate Limit** | `15s` AbortController or HTTP 429/5xx | Open provider breaker (`5` fails / `2m`); try Ollama | *"AI unavailable — deterministic only"* notice | Half-open probe succeeds after `60s` |
| **Ollama Offline** | Connection refused on `127.0.0.1` | Skip to `DETERMINISTIC_ONLY` mode | Deterministic setup & grade still shown | Start Ollama; auto-recovers on next probe |
| **Invalid AI JSON** | `zod.safeParse()` failure | Discard output; log `SystemError`; fallback | Deterministic rationale omitted safely | Next valid response populates cache |
| **SQLite Write Failure** | `better-sqlite3` throw on write/audit | Watchdog → `CRITICAL`; abort write-ahead order | Red `CRITICAL` banner; trading locked | Fix disk/permissions; verify DB integrity |
| **Broker Order Timeout** | Over `10s` on `submitOrder()` | Mark order `UNKNOWN`; lock all new entries | `UNKNOWN ORDER` alert; new trades blocked | Query broker by `clientOrderId` to reconcile |
| **Duplicate Submit / Double-Click** | `UNIQUE(clientOrderId)` hit | Return existing order status; skip broker call | Single order shown; no duplicate fill | Automatic (idempotent) |
| **Token Expired or Hash Mismatch** | `verifyApprovalToken()` fails | Abort `submitOrder()`; log `SystemError` | Rejection toast; prompt fresh approval | Re-approve fresh preview |
| **Tilt Trigger Hit** | `3` consecutive losses or `3%` daily loss | Engage `TiltLock`; block new entries | `TILT LOCK ACTIVE` banner with timer | Session rollover or explicit logged override |
| **Emergency Stop Triggered** | 1-tap UI button or Watchdog `CRITICAL` | Set `ENGAGED`; block entries (optional close if armed) | Full-width Red `EMERGENCY STOP ACTIVE` bar | Explicit owner confirmation to disarm |
| **Backend Crash / Restart** | Process restart recovery boot hook | Force mode → `SIGNAL`; preserve `ENGAGED` Stop; reconcile `UNKNOWN` orders | Safe `SIGNAL` mode shown on reconnect | Review reconciled state before re-arming |
| **Mobile Sleep / Wake** | `visibilitychange` → visible or WS reconnect | Run snapshot-then-delta resync per subscribed topic | Brief syncing indicator, then exact live state | Automatic |
| **MT5 Sidecar Hang** | `AbortController` timeout (`5s`/`10s`) | Mark MT5 feed `STALE` or order `UNKNOWN` | Sidecar `STALE` / `CRITICAL` alert | Restart MT5 terminal/sidecar; backfill |

---

## 16. Approval-Mode Order Data Flow

```mermaid
sequenceDiagram
    participant UI as "Frontend UI"
    participant API as "Fastify API and Orchestrator"
    participant Risk as "Risk Engine (Pure)"
    participant Bus as "Event Bus and Audit Log"
    participant Exec as "LiveExecutionAdapter"
    participant Broker as "Verified Broker API"

    API->>Risk: "Provisional evaluate(intent, state, limits)"
    Risk-->>API: "Provisional APPROVED"
    API->>Bus: "Emit OrderAwaitingApproval"
    API-->>UI: "Display Order Preview (symbol, side, size, risk, rationale)"
    UI->>API: "Owner clicks Approve (clientOrderId)"
    API->>Risk: "Final evaluate against live state + mint 30s HMAC token"
    Risk-->>API: "Final APPROVED + token (bound to canonical payloadHash)"
    API->>Bus: "Write-ahead commit OrderRequested to audit_events"
    Bus-->>API: "Durable SQLite commit confirmed"
    API->>Exec: "submitOrder(payload, token)"
    Exec->>Risk: "verifyApprovalToken(token, recomputed payloadHash)"
    Risk-->>Exec: "Valid and unconsumed"
    Exec->>Broker: "Place order with newClientOrderId"
    Broker-->>Exec: "Broker Ack / Fill"
    Exec->>Bus: "Emit OrderAcknowledged / OrderFilled"
    Bus-->>UI: "Push live order update via /ws"
```

---

## 17. Phase-to-Architecture Mapping

| Phase | Modules Active | Architectural Boundaries Enforced |
| :--- | :--- | :--- |
| **Phase 1** | `apps/web` (shell + Live Chart), `charting`, `apps/backend`, `contracts`, `market-data` (`MockMarketDataAdapter`), `storage` (settings + `audit_events`), Ring Buffer, Watchdog skeleton | `MOCK DATA` provenance forced end-to-end; empty/stub interfaces for analysis, AI, risk, and execution. |
| **Phase 2** | `market-data` (`BinancePublicAdapter` + 3-state Feed Health + REST backfill) | Verified provenance badge for Binance crypto; `MOCK DATA` retained for unverified symbols. |
| **Phase 3** | `analysis-engine` (SMC/ICT overlays, MTF confluence, Killzones, Setup Grading) | Pure deterministic calculations on closed candles only; visual placeholders replaced cleanly. |
| **Phase 4** | `ai-layer` (Gemini primary + Ollama fallback + circuit breaker) | Async off-critical-path execution; strict Zod validation; zero execution authority. |
| **Phase 5** | `analysis-engine` (custom rule AST) + Strategy repository in `storage` | AI produces draft rules only; owner reviews/saves versioned strategies. |
| **Phase 6** | `execution/paper` (`PaperExecutionAdapter`), Backtester, Bar-by-Bar Replay, `risk-engine` (Paper Tilt/Limits) | `dependency-cruiser` proves zero import path to `execution/live`. |
| **Phase 7** | `storage` (Trade Journal + snapshots) + `AlertDispatcher` (local + Telegram webhook) | Journal captures immutable setup/grade context; alerts remain pluggable. |
| **Phase 8** | `risk-engine` (HMAC 30s approval tokens), `execution/live`, Approval UI, Emergency Stop verification | Double-lock (Code + Config + Runtime) + write-ahead audit + `clientOrderId` idempotency. |
| **Phase 9** | Turbo Orchestrator inside `apps/backend` | Unlocked only after Phase 8 verification; strictly governed by Risk Engine, Tilt Lock, and Emergency Stop. |
| **Phase 10** | Mobile PWA optimizations + optional hardened VPS reverse-proxy deployment | Separate deployment guide; preserves single-user security model. |

---

## 18. Architecture Decision Record (ADR) Summary

| ID | Decision | Rationale |
| :--- | :--- | :--- |
| **ADR-01** | Pure TypeScript monorepo (`pnpm` workspaces + Fastify + Vite/React) | Single language and shared Zod contracts eliminate schema drift across UI, API, and engines. |
| **ADR-02** | Single unified local runtime & single port (`LIQORA_PORT`, default `8787`) | Simplifies daily launch, avoids CORS, and ensures `httpOnly` LAN cookies work seamlessly. |
| **ADR-03** | Multiplexed `/ws` with topic subscriptions + snapshot-then-delta resync | Minimizes mobile battery/bandwidth while guaranteeing gap-free state recovery on wake/reconnect. |
| **ADR-04** | Explicit 3-state Feed Health (`HEALTHY`, `MARKET_CLOSED`, `STALE`) | Prevents weekend FX false alarms while failing closed on real open-market outages. |
| **ADR-05** | Binance Public API first (Phase 2); Exness/FX later | Enables immediate live-data validation with zero API keys while Exness access is verified separately. |
| **ADR-06** | Provider-agnostic AI (Gemini primary + Ollama fallback) off critical path | Balances speed and offline resilience while isolating LLM failures from deterministic trading logic. |
| **ADR-07** | `127.0.0.1` default + opt-in LAN/Tailscale mode with single-user PIN | Protects local workspace on shared Wi-Fi without multi-user SaaS bloat. |
| **ADR-08** | Typed Event Bus with synchronous write-ahead audit logging | Guarantees every order attempt and safety transition is durably logged before execution. |
| **ADR-09** | Double-lock execution isolation + 30s hash-bound single-use HMAC tokens | Prevents accidental live calls from paper/backtest and prevents payload tampering after approval. |
| **ADR-10** | `clientOrderId` (`lq-<ULID>`) idempotency + `UNKNOWN` reconciliation lock | Eliminates duplicate orders on retries/double-clicks and halts trading on ambiguous broker responses. |
| **ADR-11** | Bounded in-memory ring buffer (`500–1,000` candles, max `12` active keys) | Keeps RAM flat while making `15m`/`1h`/`4h`/`1D` chart switching instant. |
| **ADR-12** | Isolated `127.0.0.1` authenticated MT5 sidecar (if needed for Exness) | Preserves TypeScript core if Windows MT5 Python bindings are required, without blocking Fastify. |
| **ADR-13** | TradingView Lightweight Charts (Apache 2.0) behind `ChartingModule` | Zero vendor/feed lock-in, full custom canvas overlay support, compliant with Apache 2.0 attribution. |
