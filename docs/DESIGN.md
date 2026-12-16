# LIQORA — Design System & UX Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Product & Architecture Baselines:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md)

---

## 1. Design Principles

1. **Safety Signals Are Never Ambiguous:** Operating mode, feed health, data provenance (`MOCK DATA` vs. verified provider), live-lock state, watchdog health, and Emergency Stop stay persistently visible and unmistakable.
2. **Honesty Over Hype:** Deterministic rule grades, explicit invalidation levels, and evidence-backed model estimates replace profit meters, certainty gauges, or gamified nudges.
3. **Chart First:** Price action, market structure, and POIs command maximum screen real estate across desktop, tablet, and mobile.
4. **Never Rely on Color Alone:** Every critical state pairs color with an explicit icon, text label, or surface pattern (stripes/hatching) and meets WCAG 2.2 AA contrast.
5. **Dense but Calm Pro Terminal:** Layered deep slate/obsidian surfaces (never harsh `#000000`) keep multi-hour chart inspection comfortable without visual fatigue.
6. **Phase Honesty:** Unbuilt screens display clean `Planned — Phase X` placeholders—never dead links, fake forms, or simulated live labels.

---

## 2. Brand Identity: Wordmark & App Icon

### Wordmark Concept
- **Typography:** `Inter` 700, uppercase, letter-spacing `0.18em`, rendered in `--text-primary` (`#E6EDF3`).
- **Liquidity Accent:** The **O** is highlighted in `--accent` (`#22D3EE`), anchored by a thin horizontal accent rule (`opacity: 0.35`) beneath the full wordmark representing a liquidity level.
- **Asset Note:** When building production assets in Phase 1, convert the wordmark text to outlined vector paths so rendering does not depend on system font availability.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 64" role="img" aria-label="LIQORA">
  <text x="0" y="42" font-family="Inter, system-ui, sans-serif" font-size="40" font-weight="700" letter-spacing="7" fill="#E6EDF3">LIQ<tspan fill="#22D3EE">O</tspan>RA</text>
  <rect x="0" y="54" width="268" height="3" rx="1.5" fill="#22D3EE" opacity="0.35"/>
</svg>
```

### App Icon & Favicon Concept
- **Shape:** Obsidian rounded square (`#0B1117`) housing a geometric cyan **L** (`#22D3EE`) whose vertical stem represents market structure and base represents support.
- **Liquidity Bars:** Two short horizontal bars to the right of the stem with stepped opacity (`0.45`, `0.75`) represent equal-high liquidity pools.
- **Maskable Safe Zone:** All artwork sits inside the central `80%` circular maskable safe zone.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="LIQORA icon">
  <rect width="512" height="512" rx="112" fill="#0B1117"/>
  <path d="M160 120h56v216h136v56H160z" fill="#22D3EE"/>
  <rect x="248" y="120" width="104" height="24" rx="12" fill="#22D3EE" opacity="0.45"/>
  <rect x="248" y="176" width="72" height="24" rx="12" fill="#22D3EE" opacity="0.75"/>
</svg>
```

### PWA Asset List (Generated in Phase 1)
- `favicon.svg`
- `icon-192.png`, `icon-512.png`
- `icon-maskable-512.png`
- `apple-touch-icon-180.png`
- **Web App Manifest:** `name` = `"LIQORA"`, `short_name` = `"LIQORA"`, `theme_color` = `"#0B1117"`, `background_color` = `"#0B1117"`, `display` = `"standalone"`.

---

## 3. Design Tokens (Single Source of Truth)

All visual values originate in `apps/web/src/theme/tokens.ts`. A build/runtime helper outputs:
1. CSS custom properties on `:root[data-theme="dark" | "light"]`, consumed by Tailwind via `theme.extend.colors` (`var(--...)`).
2. A typed `chartTheme` object passed directly to Lightweight Charts and custom canvas Series Primitives.

Raw hex color literals are forbidden inside UI and charting components (enforced by lint).

### 3.1 Surface & Text Tokens

| Token | Dark (Default) | Light | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-base` | `#0B1117` | `#F6F8FA` | App root background (never `#000000`) |
| `--bg-surface` | `#111A22` | `#FFFFFF` | Sidebars, cards, watchlist, analysis panel |
| `--bg-elevated` | `#17222D` | `#FFFFFF` | Chart headers, dropdowns, popovers |
| `--bg-overlay` | `#1E2B38` | `#EEF2F6` | Hover states, modals, command palette |
| `--border-subtle` | `#243241` | `#D0D7DE` | Panel dividers, hairlines |
| `--border-strong` | `#607790` | `#6E7F91` | Interactive control borders, focus frames |
| `--text-primary` | `#E6EDF3` | `#0F172A` | Primary headings, active values |
| `--text-secondary` | `#9FB0C0` | `#475569` | Labels, checklists, table metadata |
| `--text-muted` | `#8596A8` | `#52637A` | Captions, disabled states, placeholders (WCAG AA contrast-safe) |
| `--accent` | `#22D3EE` | `#0891B2` | Liquidity brand accent, active focus ring |
| `--accent-strong` | `#06B6D4` | `#0E7490` | Primary active buttons, selected tabs |
| `--accent-teal` | `#14B8A6` | `#0F766E` | Secondary accents, NY AM session tint |

### 3.2 Market Candle & Price-Line Tokens

| Token | Default (Dark) | Default (Light) | Color-Blind-Safe (Settings Toggle) |
| :--- | :--- | :--- | :--- |
| `--bull` | `#22C55E` | `#16A34A` | `#3B82F6` (Blue) |
| `--bear` | `#EF4444` | `#DC2626` | `#F97316` (Orange) |
| `--bear-text` | `#F87171` | `#B91C1C` | WCAG AA contrast-safe bearish HUD/watchlist text |

### 3.3 Reserved Safety Tokens (Strict Semantic Reservation)

| Token | Dark | Light | Strictly Reserved Meaning |
| :--- | :--- | :--- | :--- |
| `--warn` | `#F59E0B` | `#B45309` | `MOCK DATA` badges, `STALE` feed warnings, `DEGRADED` watchdog |
| `--danger` | `#E11D48` | `#BE123C` | `EMERGENCY STOP`, `LIVE ARMED` / live-order actions, `CRITICAL` watchdog |
| `--ok` / `--ok-text` | `#10B981` | `#059669` / `#065F46` | `HEALTHY` feed status, Watchdog `OK` |
| `--neutral-state` | `#64748B` | `#475569` | `MARKET_CLOSED`, `Planned — Phase X` badges |

**Reservation Rules:**
1. `--warn` and `--danger` appear **only** in UI chrome (status bar, badges, banners, safety dialogs)—never inside candle fills or SMC/ICT overlays.
2. Every reserved state pairs color with an icon and explicit text label (`--warn` also uses diagonal stripes).
3. `--danger` uses solid crimson fills with white text so it remains visually distinct from `--bear` candle red.
4. **Color-Blind Mode Conflict Resolution:** Color-blind `--bear` (`#F97316`) is strictly confined to candles and SL price lines inside the chart canvas, while `--warn` (`#F59E0B`) appears only in striped, labeled UI chrome—so the two never compete in the same layer.

### 3.4 Overlay Tokens

| Overlay | Stroke | Fill / Pattern | Opacity | Visual Style |
| :--- | :--- | :--- | :--- | :--- |
| **OB Bull** | `#3B82F6` (`60%`) | `#3B82F6` solid | `18%` | Translucent filled rectangle |
| **OB Bear** | `#A855F7` (`60%`) | `#A855F7` solid | `18%` | Translucent filled rectangle |
| **FVG Bull** | `#2DD4BF` (`55%`) | `#2DD4BF` 45° hatch | `14%` | Translucent hatched box |
| **FVG Bear** | `#F472B6` (`55%`) | `#F472B6` 45° hatch | `14%` | Translucent hatched box |
| **Liquidity** | `#E2E8F0` | None | `75%` | Dashed `4-4` horizontal line + `$$$` tag; sweep = `×` marker |
| **BOS** | `#CBD5E1` | None | `80%` | Thin `1px` solid line + `BOS` label |
| **CHOCH** | `#C4B5FD` | None | `85%` | Thin `1px` dashed line + `CHoCH` label |
| **POI** | `--accent` (`100%`) | None | `100%` | `1.5px` crisp outline box |
| **Entry Line** | `--text-primary` | None | `100%` | Solid horizontal line + right-axis price tag |
| **Stop Loss (SL)** | `--bear` | None | `100%` | Dashed horizontal line + right-axis price tag |
| **Take Profit (TP)** | `--bull` | None | `100%` | Dashed horizontal line + right-axis price tag |
| **Killzone Bands** | None | Vertical full-height tint | `6%–9%` | Asian `#6366F1` (`6%`), London `#0EA5E9` (`6%`), NY AM `#14B8A6` (`6%`), Silver Bullet `#22D3EE` (`9%`) |
| **Phase 1 Placeholder** | `#94A3B8` (`45%`) | 45° diagonal stripes | `25%` | Striped pattern + explicit `PLACEHOLDER` chip |

**Lifecycle Opacity:** Active = `100%` of token opacity; Mitigated = `40%`; Invalidated = `20%` + strikethrough label.

### 3.5 Typography
- **UI Font:** `Inter` (`400`, `500`, `600`, `700`).
- **Numeric / Terminal Font:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` enforced on all prices, PnL, timestamps, R:R ratios, lot/coin sizes, and timers.
- **Type Scale (`px`):** `11` (status bar micro), `12`, `13`, `14` (base), `16`, `20`, `24`, `32`.

### 3.6 Spacing, Radius, Elevation, Motion & Z-Index
- **Spacing Grid:** `4px` base unit (`4`, `8`, `12`, `16`, `20`, `24`, `32`).
- **Border Radius:** `sm = 6px`, `md = 10px`, `lg = 14px`, `pill = 999px`.
- **Elevation:** Layered surface lightness in dark mode (`--bg-base` → `--bg-surface` → `--bg-elevated`); subtle shadows in light mode.
- **Motion:** `120–200ms` `ease-out` transitions; honors `@media (prefers-reduced-motion: reduce)`. Emergency Stop visual state transitions have **zero animation delay**.
- **Z-Index Hierarchy (low → high):** Chart canvas (`10`) → Side panels (`20`) → Mobile bottom sheet (`30`) → Navigation rail/tab bar (`40`) → Toasts (`50`) → Modals & Command Palette (`60`) → **Persistent Safety Status Bar & Emergency Stop (`100`)**.

---

## 4. Layout System & Breakpoints

- **Mobile:** `< 768px`
- **Tablet:** `768px – 1279px`
- **Desktop:** `>= 1280px`

### Desktop (`>= 1280px` — 3-Pane Workspace)
- Persistent Safety Status Bar (`36px`, top full width)
- Left icon nav rail (`56px`)
- Collapsible watchlist rail (`240px`)
- Center Chart workspace (`flex: 1`)
- Resizable/collapsible AI Analysis panel (`360px` default, `320px–440px` bounds)

```text
+-----------------------------------------------------------------------------+
| SAFETY STATUS BAR (36px): Mode | Feed | Source | Lock | Watchdog | NY | STOP|
+----+--------------+--------------------------------------+------------------+
| N  | Watchlist    | Chart Header (Symbol, TF, TZ, Layers)| AI Analysis      |
| A  | (240px,      +--------------------------------------+ (360px default,  |
| V  |  collapsible)|                                      |  resizable       |
|    |              |        Lightweight Charts Canvas     |  320-440px,      |
| 56 | BTCUSDT      |        + SMC/ICT Primitives          |  collapsible)    |
| px | ETHUSDT ...  |                                      |                  |
+----+--------------+--------------------------------------+------------------+
```

### Tablet (`768px – 1279px` — 2-Pane + Drawers)
- Nav rail (`56px`) + full-height Chart workspace; Watchlist and AI Analysis open as slide-over drawers (left and right).

```text
+-------------------------------------------------------------------+
| SAFETY STATUS BAR (36px)                                          |
+----+--------------------------------------------------------------+
| N  | Chart Header [Watchlist Drawer Btn]     [Analysis Drawer Btn]|
| A  +--------------------------------------------------------------+
| V  |                  Lightweight Charts Canvas                   |
|    |                  (Overlays + Primitives)                     |
+----+--------------------------------------------------------------+
```

### Mobile (`< 768px` — Full-Width Chart + Bottom Sheet)
- Compact single-row Safety Status Bar (`32px`)
- Full-width Chart canvas
- Swipe-up AI Analysis bottom sheet (peek `96px`, half `50vh`, full `92vh`)
- Bottom Tab Bar (`56px` + `env(safe-area-inset-bottom)`)

```text
+----------------------------------+
| SIG | OK | MOCK | LOCK | OK |STOP|  32px compact row
+----------------------------------+
| BTCUSDT  15m  NY  [Layers]  [Z]  |
+----------------------------------+
|                                  |
|     Full-Width Chart Canvas      |
|                                  |
+----------------------------------+
| === Drag Handle (Sheet Peek) === |  96px peek -> 50vh -> 92vh
| LONG  Grade: A   R:R 2.4   [!]   |
+----------------------------------+
| Overview | Chart | Signals |More |  56px + safe-area
+----------------------------------+
```

### Zen / Focus Mode (`Z` Shortcut or Header Button)
- Collapses the nav rail, watchlist rail, AI Analysis panel, and mobile bottom tab bar to maximize chart area.
- **Invariant:** The Persistent Safety Status Bar **always remains visible** in Zen Mode. State persists per device in local UI preferences.

---

## 5. Persistent Safety Status Bar

Rendered outside all scroll containers at `z-index: 100` on every route and viewport.

### Desktop Segments (Left → Right)
1. **Mode Chip:** `SIGNAL` | `APPROVAL` | `TURBO`
2. **Feed Health Chip (active symbol):** `HEALTHY` (`--ok` + check icon) | `MARKET_CLOSED` (`--neutral-state` + moon icon) | `STALE` (`--warn` striped + warning icon)
3. **Source Badge:** `MOCK DATA` (`--warn` striped) or verified provider name (e.g., `BINANCE PUBLIC`)
4. **Live-Lock Chip:** `LIVE LOCKED` (lock icon) or `LIVE ARMED` (`--danger` crimson)
5. **Watchdog Chip:** `OK` | `DEGRADED` (`--warn`) | `CRITICAL` (`--danger`)
6. **Display Clock:** Active display timezone time (e.g., `NY 09:41:05` in `JetBrains Mono`)
7. **Emergency Stop Button (Right-Aligned):** Crimson outline when `DISARMED`; solid `--danger` crimson labeled `E-STOP ACTIVE` when `ENGAGED`.

### Mobile Compact Row (`32px`)
- Single row displaying icon + abbreviated label (`SIG`/`APR`/`TRB`, `OK`/`CLOSED`/`STALE`, `MOCK`/provider, `LOCK`, watchdog dot, `STOP`).
- Tapping any non-Stop area opens a full Status Detail Sheet. The `STOP` button enforces a minimum `44×44px` touch hit area.
- **Engaged E-Stop Banner:** Whenever `ENGAGED`, a full-width crimson banner renders directly beneath the status bar (`aria-live="assertive"`): **"EMERGENCY STOP ACTIVE — new orders blocked"**.
- **Phase 1 State:** Mode is fixed to `SIGNAL`, Source is `MOCK DATA`, Lock shows `LIVE LOCKED`, Feed Health reflects `MockMarketDataAdapter`, and E-Stop toggles UI state without live execution wiring.

---

## 6. Navigation & Phase-Gated Screens

- **Desktop:** Left icon rail (`56px`) with tooltips and accessible labels for all workspace screens, displaying small phase badges on unbuilt screens.
- **Mobile:** 4 primary bottom tabs (`Overview`, `Chart`, `Signals`, `Journal`) + `More` sheet (`Alerts`, `Execution`, `Strategy`, `Backtest`, `Paper`, `Settings`).
- **Default Landing Route (Phase 1):** `Live Chart`.

| Screen | Phase Availability | Phase 1 Behavior |
| :--- | :--- | :--- |
| **Live Chart** | **Phase 1 (Active)** | Full interactive chart, watchlist, TZ/TF controls, placeholder overlays & AI panel |
| **Settings** | **Phase 10 (Active)** | Appearance (dark/light, color-blind toggle), default TZ, active Phase 4 AI Providers & Phase 7 Alert Channels diagnostics, Phase 10 System Ops (SQLite WAL & audit hash-chain integrity, verified hot backups, deployment/security posture, remote owner session Sign Out / Revoke All), and TradingView Apache 2.0 attribution |
| **Overview** | **Phase 2 (Active)** | Live operational dashboard: System & Safety Posture summary, 6-symbol Watchlist Market Snapshot cards (`BINANCE PUBLIC` vs `MOCK DATA`), and Feed Health & Persistence Diagnostics (`candles` cache, last backfill, throttler headroom) |
| **Signal Details** | **Phase 3/4 (Active)** | Active & recent graded setups (`A+`/`A`/`B`/`Skip`), MTF alignment strip (`1D`/`4h`/`1h`/`15m`), 6-rule auditable checklist, Trade Plan, and Phase 4 AI narrative (`GEMINI`, `OLLAMA LOCAL`, `CACHED`, or `DETERMINISTIC ONLY`) |
| **Strategy Builder** | **Phase 5 (Active)** | Strategy library (`smc-ict-baseline v1` protected + custom strategies), closed Rule AST editor + dry-run validation, immutable version history, and owner-reviewed NL-to-AST translator |
| **Backtesting** | **Phase 6 (Active)** | Historical Backtest runner & analytics (KPIs, grade breakdown, SVG equity curve, auditable trade log, saved runs with `runHash` & `strategyHash`) plus zero-lookahead Bar-by-Bar Replay (`Step Back`, `Step Forward`, `Jump to Next Trade`, `Play/Pause`) |
| **Paper Trading** | **Phase 6 (Active)** | Isolated `PAPER / SIMULATED` blotter with persistent neutral safety banner, `EXEC LOCKED` & data provenance badges, Risk Engine dry-run preview, simulated Market/Limit/Stop order ticket, Open Positions & Working Orders blotter, Fill History, Paper Tilt override, and confirmed Account Reset |
| **Trade Journal** | **Phase 7 (Active)** | Chronological filterable trade log with paper/backtest/signal linking, PNG/WebP screenshot attachments, planned-vs-actual execution notes, and AI post-trade review (`GEMINI` / `OLLAMA LOCAL` / `DETERMINISTIC ONLY` + non-collapsible caveat) |
| **Alerts & Rules** | **Phase 7 (Active)** | Real-time `/ws` local alert feed with header unread badge, acknowledge/dismiss actions, configurable event/grade/symbol/channel routing rules, and scrubbed outbound Telegram status & test dispatch |
| **Execution Controls** | **Phase 8–9 (Active)** | Phase 8 human-in-the-loop Approval Queue (`EXEC LOCKED · LIVE_TRADING_ENABLED=false` separated from `TESTNET / SANDBOX`, Risk Engine dry-run preview, mandatory two-step `approvalHash` modal, 30s TTL, orders/fills/positions blotter, `CLOSE_ALL`) + Phase 9 Turbo Execution Controls tab (`DISARMED`/`ARMED`/`AUTO_DISARMED` header + `SafetyStatusBar` badge, server-computed Phase 8→9 soak-gate progress, bounded policy editor with disarm-on-edit, mandatory two-step `TURBO` arm confirmation modal with Cancel focused first, instant 1-tap Disarm, and `/ws`-updated evaluation & dispatch audit log) |

### Roadmap Placeholder Pattern
Centered card containing: screen icon + title, neutral `Planned — Phase X` badge (never `--warn`), a 2–3 line summary of planned capabilities, and a primary **"Back to Live Chart"** action. Never renders fake forms, disabled mock inputs, or dead links.

---

## 7. Live Chart Screen (Phase 1 Primary)

1. **Chart Header Row:** Searchable `SymbolSelector` with source badge, `TimeframeSegmented` (`15m` | `1h` | `4h` | `1D`), `TimezoneToggle` (`NY` | `KHI` | `UTC`), `OverlayToolbar` (`Layers` sheet on mobile), and `ZenToggle`.
2. **Watchlist Rail:** Displays the 6 PRD starter symbols (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `XAUUSD`, `EURUSD`, `NAS100`) with symbol, mono last price, `%` change, source badge, and feed status dot + label.
3. **Chart Canvas:** Lightweight Charts candlesticks + optional toggleable volume histogram pane. Crosshair OHLCV readout in `JetBrains Mono`. Lightweight Charts attribution logo stays enabled in the bottom-left corner with layout clearance preserved.
4. **`MOCK DATA` Treatment:** Centered non-interactive diagonal `"MOCK DATA"` watermark (`8%` opacity) across the chart canvas plus warn-striped `MOCK DATA` badges in the header, watchlist rows, and status bar. The word `"LIVE"` must never appear while `provenance === 'MOCK'`.
5. **Display Timezone Axis:** X-axis and crosshair timestamps render in the selected display timezone (`America/New_York` default, `Asia/Karachi`, or `UTC`) while underlying candles remain strictly UTC.

---

## 8. SMC/ICT Overlay Visual Language & De-Cluttering

### Overlay Label Conventions
- `OB 4h` / `OB 15m`
- `FVG 1h (62% filled)`
- `$$$ EQH` / `$$$ EQL` (with `×` sweep marker)
- `BOS` / `CHoCH`
- `POI`
- `ENTRY <price>` / `SL <price>` / `TP1 <price>` / `TP2 <price>`

### De-Cluttering Controls
- **Quick Overlay Toolbar (Desktop) / `Layers` Sheet (Mobile):**
  - Individual toggles: `OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, `Killzones`
  - `Hide All` master toggle (remembers prior active layer selection; hotkey `O`)
  - `Active / Unmitigated Only` filter toggle
- **Visual Hierarchy:** Mitigated zones automatically drop to `40%` opacity; invalidated zones drop to `20%` with strikethrough labels; active POIs render on top.
- **Label Collision & Density Control:** Overlapping labels stack/offset vertically; zooming out past a bar-density threshold hides text tags while preserving geometric zones.
- **Phase 1 Placeholders:** Rendered using the exact target geometry overlaid with the 45° `PLACEHOLDER` stripe pattern and badge; Phase 3 swaps in deterministic `analysis-engine` outputs seamlessly.

---

## 9. Honest AI Analysis Panel Pattern

Sections render strictly in this top-to-bottom order:

1. **Header:** Symbol, timeframe, source badge, Strategy Name + Version, `"Analyzed at"` timestamp (display TZ, mono).
2. **Setup Direction & Deterministic Grade:**
   - Direction chip (`LONG` ↑ / `SHORT` ↓ / `NO SETUP`), always paired with text.
   - Grade badge (`A+` / `A` / `B` / `Skip`) with subtext: *"Deterministic rule grade — not a probability of profit"*.
3. **Rule Confirmation Checklist:** Row-per-rule status (`✓ Confirmed` / `✗ Not met` / `— N/A`) with concrete deterministic evidence (e.g., *"HTF bias (4h) bullish — BOS at 1.0842"*, *"Liquidity sweep — PDL swept 09:45 NY"*) and summary count (`5 of 6 rules confirmed`).
4. **Invalidation:** Exact invalidation price (mono) + plain condition (*"Setup invalid if a 15m candle body closes below 1.0821"*).
5. **Trade Plan:** `Entry`, `SL`, `TP1`, `TP2` in mono with distance (`ticks/pips` and `%`), explicit visible formula `R:R = (TP − Entry) ÷ (Entry − SL) = 2.4`, and minimum R:R (`>= 1:2`) pass/fail chip. Position sizing appears only from Phase 8 labeled `"Risk Engine estimate"`.
6. **AI Rationale:**
   - Labeled `"AI-generated explanation"` with explicit provider/state badges (`GEMINI`, `OLLAMA LOCAL`, `CACHED`, or `DETERMINISTIC ONLY`), active model name, and an explicit `"Explain Setup"` / `"Refresh AI"` action trigger.
   - Plain-language rationale, invalidation summary, trade plan R:R summary, and evidence checklist.
   - **Qualified Model Confidence:** Categorical `Low` | `Moderate` | `High` *model estimate* paired explicitly with evidence basis (*"Model estimate: Moderate — based on 5/6 confirmed rules and HTF alignment"*).
7. **Mandatory Caveat Footer (Always Visible, Non-Collapsible):**
   > *"Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting."*

### Panel Variants & Forbidden Patterns
- **AI Degraded:** Section 6 is replaced by *"AI explanation unavailable — deterministic analysis only"*; Sections 1–5 remain intact.
- **Phase 1:** Displays sample placeholder values with a `PLACEHOLDER` badge and `"MOCK DATA — sample values"` header note.
- **Mobile Sheet Peek (`96px`):** Shows Direction + Grade + R:R + caveat icon.
- **Strictly Forbidden:** Profit or "guaranteed" meters, percentage win-probability dials, unqualified win-rate gauges, `"sure shot"`/`"100%"` copy, urgency countdowns, gamified confetti, hiding the caveat, or displaying confidence without evidence.

---

## 10. Safety Interactions: Asymmetric Friction & Emergency Stop

### Asymmetric Friction Matrix

| Action | Direction | Required Friction | Audit Event Emitted |
| :--- | :--- | :--- | :--- |
| **Engage Emergency Stop** | Increase safety | **1 tap** (zero confirm, zero animation delay) | `EmergencyStopEngaged` |
| **Drop to `SIGNAL` Mode** | Increase safety | **1 tap** (cancels pending previews) | `ModeChanged` |
| **Disarm Emergency Stop** | Reduce safety | Typed confirmation: `DISARM` | `EmergencyStopReleased` |
| **Enable Auto-Trading Master Gate** | Reduce safety | Typed confirmation: `ENABLE` | `LiveGateChanged` |
| **Enter `TURBO` Mode** | Reduce safety | Typed confirmation: `TURBO` + testing-gate checklist | `ModeChanged` |
| **Override Tilt / Cooldown Lock** | Reduce safety | **2.0s hold-to-confirm** + mandatory written reason | `TiltOverrideUsed` |
| **Close All Open Positions** | Destructive order | **1.5s hold-to-confirm** | Order events |

- Destructive or safety-reducing buttons never receive default keyboard focus.
- **Hold-to-Confirm Component:** Circular progress ring completes over `1.5s` / `2.0s`; releasing early cancels cleanly. Keyboard accessible via holding `Enter` or `Space`.

### Unambiguous Emergency Stop Flow

```mermaid
flowchart TD
    Tap["Owner taps Emergency Stop button"] --> Engage["Immediately set ENGAGED and block all new entries"]
    Engage --> CheckPos{"Are open positions present?"}
    CheckPos -- "No" --> Banner["Show crimson E-STOP ACTIVE banner"]
    CheckPos -- "Yes" --> CheckCfg{"closeOpenPositionsOnStop setting"}
    CheckCfg -- "false (Default)" --> Prompt["Open EStopPositionsDialog"]
    Prompt --> Keep["Leave existing SL/TP active (Default focus)"]
    Prompt --> Close["Close all open positions (1.5s hold-to-confirm)"]
    CheckCfg -- "true" --> AutoClose["Submit market-close orders and display live status"]
```

- The positions dialog never disarms Emergency Stop.

---

## 11. Command Palette & Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | Open Command Palette (symbol search, screen jump, quick toggles) |
| `1` / `2` / `3` / `4` | Switch timeframe (`15m` / `1h` / `4h` / `1D`) |
| `O` | Toggle all overlays (`Hide All`) |
| `T` | Cycle display timezone (`NY` → `KHI` → `UTC`) |
| `Z` | Toggle Zen / Focus Mode |
| `?` | Open Keyboard Shortcuts help sheet |
| `Esc` | Close active palette, drawer, or modal |

- **Input Suppression:** Shortcuts are ignored when focus resides inside `input`, `textarea`, `select`, `[contenteditable]`, or rule editors.
- **No E-Stop Hotkey (v1):** Only the persistent E-Stop button triggers Emergency Stop to prevent accidental single-key activations.

---

## 12. Mobile Ergonomics & Gesture Rules

- **Touch Targets:** Minimum `44×44px` on all interactive buttons, chips, and toggles.
- **Gesture Isolation:** `touch-action: none` applies **only** inside the Lightweight Charts canvas container so pan/pinch zoom operates smoothly without fighting page scrolling.
- **Bottom Sheet Drag Zone:** The swipe-up AI Analysis sheet drags exclusively from its dedicated top handle/header bar—never over the chart canvas.
- **Snap Points:** `96px` (peek), `50vh` (half), `92vh` (full). At `92vh`, chart touch interaction locks until lowered.
- **Pull-to-Refresh Prevention:** `overscroll-behavior-y: contain` set on the app root prevents accidental browser reload during chart/sheet drags.
- **Safe Areas & Landscape:** Respects `env(safe-area-inset-*)`; on landscape phones (`< 768px` height), the bottom sheet docks as a right-side drawer.

---

## 13. System & Data States

| State | Chart Canvas Treatment | Status Bar / Chrome | AI Panel Treatment |
| :--- | :--- | :--- | :--- |
| **Loading** | Skeleton candle bars (static if reduced motion) | Normal + syncing dot | Skeleton lines |
| **Empty / No Data** | Centered neutral message + retry action | Normal | Empty state message |
| **`MOCK DATA`** | `8%` diagonal `"MOCK DATA"` watermark | Warn-striped `MOCK DATA` badge | `"MOCK DATA — sample values"` |
| **`STALE` Feed** | Dimmed (`70%`) + amber striped top band (*"STALE — data may be outdated, orders blocked"*) | `--warn` striped `STALE` chip | Warning banner above rationale |
| **`MARKET_CLOSED`** | Neutral top band (*"Market closed — next open {time}"*) | Neutral `MARKET CLOSED` chip | Shows last closed candle analysis |
| **Resyncing** | Subtle `"Syncing..."` badge in chart header | Subtle spinner on feed chip | Retains last snapshot |
| **AI Degraded** | Normal (unaffected) | Normal | Section 6 replaced with deterministic-only notice |
| **Watchdog `DEGRADED`** | Normal | `--warn` `DEGRADED` chip | Normal |
| **Watchdog `CRITICAL`** | Orders locked indicator | `--danger` `CRITICAL` chip + banner | Normal |
| **Emergency Stop Active** | Orders blocked indicator | Solid `--danger` `E-STOP ACTIVE` + full-width banner | Normal |
| **Error Boundary** | Recoverable fallback card with reload action | Status bar stays mounted above boundary | Recoverable fallback |

---

## 14. Screen Inventory (9 Planned Screens)

1. **Overview (`Phase 2`):** Mode & safety posture summary, 6-symbol watchlist snapshot cards (`BINANCE PUBLIC` vs `MOCK DATA`, timeframe readiness, `FeedHealth`), and Feed Health & Persistence Diagnostics (`candles` cache, last backfill, throttler headroom).
2. **Live Chart (`Phase 1`):** Primary workspace (§7) with watchlist rail, Lightweight Charts + SMC/ICT overlays, and AI Analysis panel.
3. **Signal Details (`Phase 3`):** Full-page expansion of §9 Analysis Panel plus active/recent graded setups list, `1D`/`4h`/`1h`/`15m` MTF alignment breakdown, auditable 6-rule checklist, and chart focus action.
4. **Execution Controls (`Phase 8–9`):** Workspace switcher (`Approval Queue` | `Turbo Execution`) with persistent `EXEC LOCKED · LIVE_TRADING_ENABLED=false` vs `TESTNET / SANDBOX` environment header, Risk Engine guardrail meters (equity, daily PnL/loss cap, drawdown, open risk/positions, daily trades, tilt/clock drift), Risk-Gated Approval Ticket drafting & mandatory two-step `approvalHash` confirmation modal (`Cancel` focused first), Execution Orders/Positions/Fills blotter, and Phase 9 Turbo Execution Controls (`DISARMED` / `ARMED` with TTL countdown / `AUTO_DISARMED` reason banner, server-computed Phase 8→9 soak-gate progress card, bounded Turbo policy editor with automatic disarm-on-edit, two-step `TURBO` arm modal with `Cancel` focused first, instant 1-tap Disarm, `SafetyStatusBar` Turbo status badge, and live `/ws` evaluation/dispatch audit log).
5. **Strategy Builder (`Phase 5`):** Strategy Library (`smc-ict-baseline v1` protected preset + custom strategies), immutable `strategy_versions` history, structured closed-world Rule AST & mechanical parameter editor (plus raw AST JSON + dry-run validation), single-active activation controls, and owner-reviewed NL-to-AST translator (`Apply to Draft` preview; custom strategies save disabled by default). Active strategy name & version surface in Chart Workspace, Analysis Panel, and Signal Details.
6. **Backtesting (`Phase 6`):** Strategy version & date range selector, spread/fee/slippage model inputs, KPI summary & grade breakdown (`A+`/`A`/`B`), token-styled SVG equity curve, auditable trade-by-trade log, saved runs history (`runHash` & `strategyHash`), and Bar-by-Bar Replay mode (`Step Back`, `Step Forward`, `Jump to Next Trade`, `Play / Pause`).
7. **Paper Trading (`Phase 6`):** Persistent neutral `PAPER / SIMULATED` environment banner (never crimson), `EXEC LOCKED` & provenance badges, virtual equity/PnL/margin KPIs, simulated order ticket (`MARKET`/`LIMIT`/`STOP` + Risk dry-run preview), open positions & working orders blotter (`Close`/`Cancel`), fill history, confirmed account reset dialog, and Paper Tilt status/override.
8. **Trade Journal (`Phase 7`):** Chronological filterable trade log with paper/backtest/signal linking, PNG/WebP screenshot attachments, planned-vs-actual diff, user tags/notes, offline PWA read-only fallback, and AI post-trade review panel (`DETERMINISTIC ONLY` fallback + mandatory caveat footer).
9. **Alerts & Notification Rules (`Phase 7`):** Header unread alert indicator, active/acknowledged/dismissed alert feed with `/ws` `alerts` delta updates, alert routing rule creation/toggling/deletion, and scrubbed outbound Telegram status & test dispatch.
10. **Settings (`Phase 10 Active`):**
   - *Core Preferences:* Theme (`Dark`/`Light`), Candle Palette (`Default`/`Color-Blind Safe`), Default Display Timezone (`NY`/`KHI`/`UTC`), About & Open-Source Licenses (TradingView Lightweight Charts Apache 2.0 attribution & link).
   - *Active Diagnostics & Ops:* Phase 4 AI Explanation Providers status card, Phase 7 Alert Channels & Outbound Telegram quick link, and Phase 10 **System Ops, Backup & Integrity** (DB WAL & `INTACT` / `TAMPER DETECTED` audit hash-chain badge, verified hot backup list & one-click trigger, deployment/security posture summary, and remote owner Sign Out / Revoke All Sessions controls; paired with the `OwnerAuthGate` on remote/VPS `401` and global offline read-only banner).

---

## 15. Toasts, Alerts & Sound

- **Placement:** Top-right on desktop (`>= 768px`); top-center below the Safety Status Bar on mobile.
- **Lifetimes:** Info toasts auto-dismiss after `4s`; Warning and Critical alerts remain sticky until dismissed.
- **Screen-Reader Priority:** `aria-live="polite"` for informational toasts; `aria-live="assertive"` for safety/risk/E-Stop alerts.
- **Audio & PWA Notifications:** Optional setup chime enabled by default with volume slider in Settings. Browser/PWA notification permission is requested **only** via an explicit user button click inside Settings—never on initial page load.

---

## 16. Accessibility Standards

- **Contrast:** WCAG 2.2 AA (`>= 4.5:1` for text, `>= 3:1` for UI controls/borders).
- **Focus Visibility:** `2px solid var(--accent)` with `2px` offset across all interactive elements.
- **Keyboard Operability:** Full Tab order, arrow navigation inside segmented controls, and accessible Hold-to-Confirm (`Enter`/`Space`).
- **Screen Readers:** Explicit `aria-label` on icon buttons and abbreviated mobile status chips (`SIG` → `"Mode: Signal"`).
- **Color Independence & Reduced Motion:** Pattern/label redundancy on all semantic states; `@media (prefers-reduced-motion: reduce)` disables non-essential transitions.
- **Chart Readout:** Crosshair OHLCV + active overlay summary exposed to an accessible status region.

---

## 17. Component Inventory

- **Safety Chrome:** `SafetyStatusBar`, `ModeChip`, `FeedHealthChip`, `SourceBadge`, `LiveLockChip`, `WatchdogChip`, `EStopButton`, `EStopBanner`, `EStopPositionsDialog`
- **Navigation & Shell:** `NavRail`, `BottomTabBar`, `MoreSheet`, `PlaceholderScreen`
- **Chart Workspace:** `SymbolSelector`, `WatchlistRail`, `WatchlistRow`, `TimeframeSegmented`, `TimezoneToggle`, `OverlayToolbar`, `LayersSheet`, `ZenToggle`
- **Charting Module:** `ChartCanvas`, `MockWatermark`, `StaleBand`
- **Analysis & Mobile Sheet:** `AnalysisPanel`, `DirectionGradeHeader`, `RuleChecklist`, `TradePlanTable`, `AiRationaleBlock`, `CaveatFooter`, `BottomSheet`
- **Interactions & Utilities:** `TypedConfirmDialog`, `HoldToConfirmButton`, `CommandPalette`, `ShortcutHelp`, `Toast`

---

## 18. Phase 1 Design Acceptance Checklist

- [ ] Persistent `SafetyStatusBar` renders on all 9 routes, on mobile, and inside Zen Mode.
- [ ] `MOCK DATA` appears unmistakably in the status bar, chart header, watchlist rows, analysis panel, and canvas watermark.
- [ ] `"LIVE"` text never renders anywhere while `provenance === 'MOCK'`.
- [ ] All 7 overlay layer toggles (`OB`, `FVG`, `Liquidity`, `BOS/CHOCH`, `POI`, `Entry/SL/TP`, `Killzones`), `Hide All`, and `Active / Unmitigated Only` filter function cleanly.
- [ ] Phase 1 overlays use the diagonal stripe pattern + `PLACEHOLDER` badge.
- [ ] `AnalysisPanel` renders all 7 required sections with sample values and the non-collapsible caveat footer (zero profit/certainty meters).
- [ ] `TimezoneToggle` updates axis/panel timestamps between `America/New_York`, `Asia/Karachi`, and `UTC` without altering underlying candle data.
- [ ] Keyboard shortcuts (`Ctrl+K`, `1/2/3/4`, `O`, `T`, `Z`, `?`, `Esc`) work globally and suppress cleanly inside inputs.
- [ ] All mobile touch targets measure `>= 44×44px`; bottom sheet drag does not conflict with chart pan/zoom or browser pull-to-refresh.
- [ ] Color-blind-safe toggle swaps candle/SL palette without colliding with chrome `--warn` stripes.
- [ ] WCAG 2.2 AA contrast verified across Dark and Light themes.
- [ ] Unbuilt screens display `Planned — Phase X` placeholders cleanly; Settings displays Appearance + TradingView Lightweight Charts Apache 2.0 attribution.
- [ ] `favicon.svg` and PWA icons (`192`, `512`, `maskable-512`, `apple-touch-icon-180`) exported from §2 SVG sources.
