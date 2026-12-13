# LIQORA — Local Setup, Environment & Mobile PWA Guide

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DATABASE.md](./DATABASE.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [INTEGRATIONS.md](./INTEGRATIONS.md) | [PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md)

---

## 1. Prerequisites & Supported Platforms

- **Primary OS:** Windows 10 / Windows 11 (PowerShell 5.1+ or PowerShell 7); full support on macOS and Linux.
- **Required Runtime:**
  - **Node.js 22 LTS** (`>=22.0.0 <23.0.0`) — pinned in `.nvmrc` and `package.json` `"engines"`. Using Node 22 LTS ensures native SQLite (`better-sqlite3`) resolves prebuilt Windows x64 binaries automatically without requiring Visual Studio C++ Build Tools.
  - **`pnpm`** via Corepack (`corepack enable`).
  - **Git** (`>= 2.40`).
- **Optional Tools (Later Phases):**
  - **Tailscale** — recommended HTTPS remote/mobile access (`tailscale serve`).
  - **Ollama** — local offline LLM fallback in Phase 4+.

---

## 2. First-Run Setup (Windows PowerShell + macOS/Linux)

### 2.1 Windows PowerShell (Primary)
1. **Install Node.js 22 LTS** (skip if `node -v` already prints `v22.x`):
   ```powershell
   winget install OpenJS.NodeJS.LTS
   node -v
   ```
2. **PowerShell Script Execution Note:** If PowerShell blocks `pnpm` or `corepack` `.ps1` shims on first run with an execution-policy error, run once and reopen PowerShell:
   ```powershell
   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
   ```
3. **Enable Corepack (`pnpm`) & Install Workspace Dependencies:**
   ```powershell
   corepack enable
   pnpm --version
   pnpm install --frozen-lockfile
   ```
4. **Create Local Backend Config (Never Committed):**
   ```powershell
   Copy-Item .env.example .env.local
   ```
5. **Run Environment Preflight & Start Development Mode:**
   ```powershell
   pnpm doctor
   pnpm dev
   ```
6. Open `http://127.0.0.1:8787` (or the Vite dev URL shown in terminal proxying `/api` and `/ws`).

### 2.2 macOS / Linux Equivalent
```bash
fnm use 22 # or nvm use 22
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local
chmod 600 .env.local
pnpm doctor
pnpm dev
```

---

## 3. Environment Preflight (`pnpm doctor`) & Safe Dev DB Reset

### 3.1 `pnpm doctor` Preflight Checks
Run `pnpm doctor` anytime after pulling changes or altering environment config. It verifies:
1. Node.js matches `22.x` LTS (`>=22.0.0 <23.0.0`).
2. Pinned `pnpm` version is active.
3. Native `better-sqlite3` addon loads cleanly.
4. `LIQORA_DATA_DIR` (`%LOCALAPPDATA%\LIQORA\` default) exists, is writable, and enforces owner-only permissions.
5. `.env.local` is strictly untracked by Git (`git ls-files --error-unmatch .env.local` fails as expected).
6. `LIVE_TRADING_ENABLED` defaults to `false`.
7. `LIQORA_PORT` (`8787`) is available (or healthy LIQORA instance detected).
8. Existing `liqora.db` (if present) passes non-destructive `PRAGMA quick_check`.
9. Optional Ollama endpoint (`http://127.0.0.1:11434/api/tags`) reachability when configured.

### 3.2 Safe Disposable Dev DB Reset (`pnpm dev:reset-db`)
Resets **only** `./.tmp/dev-liqora.db` used by QA fixtures and dev-time SQLite MCP inspection.
- **Hard Safety Assertions Built into Script:**
  1. Resolves target path and asserts it lies strictly inside `<repo>/.tmp/`.
  2. Unconditionally aborts if `LIVE_TRADING_ENABLED=true` or `NODE_ENV=production`.
  3. Never capable of touching `%LOCALAPPDATA%\LIQORA\liqora.db`.

---

## 4. Phase-Grouped `.env.example` Reference Template

> **SECURITY WARNING:** Never place any secret, API key, Telegram token, or PIN hash under a `VITE_*` prefix (Vite bundles `VITE_*` variables into client JS). Never commit `.env.local` to Git.

```dotenv
# ==============================================================================
# LIQORA LOCAL CONFIGURATION TEMPLATE (.env.example -> .env.local)
# WARNING: NEVER prefix secrets with VITE_*. NEVER commit .env.local to Git.
# ==============================================================================

# --- Phase 1: Core Local Runtime & Mock Fixture Mode ---
NODE_ENV=development
LIQORA_HOST=127.0.0.1
LIQORA_PORT=8787
# Leave blank to use OS default (%LOCALAPPDATA%\LIQORA on Windows)
LIQORA_DATA_DIR=
# Mock QA scenario: normal | liquidity_sweep | stale_dropout | market_closed
MOCK_SCENARIO=normal
ALLOWED_HOSTS=localhost:8787,127.0.0.1:8787
PUBLIC_ORIGIN=http://127.0.0.1:8787

# --- LAN / Tailscale Security (Single-User Auth) ---
LAN_MODE_ENABLED=false
TRUST_PROXY_TLS=false
# Dev-only override; hard-blocks LIVE_TRADING_ENABLED=true if enabled
ALLOW_INSECURE_LAN_HTTP=false
# Generate strictly via `pnpm setup:pin` (hidden stdin prompt)
LIQORA_PIN_HASH=

# --- Phase 2: Binance Public Market Data & Future MT5 Sidecar ---
BINANCE_PUBLIC_ENABLED=false
BINANCE_REST_BASE_URL=https://api.binance.com
BINANCE_WS_BASE_URL=wss://stream.binance.com:9443
BINANCE_TESTNET_ENABLED=false
MT5_SIDECAR_ENABLED=false

# --- Phase 4: AI Explanation Layer (Backend-Only) ---
GEMINI_MODEL=gemini-2.5-flash
GEMINI_API_KEY=
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:7b
AI_REQUEST_TIMEOUT_MS=15000
AI_DAILY_CALL_CAP=200

# --- Phase 7: Outbound Telegram Alerts (Backend-Only) ---
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=

# --- Phase 8: Live Execution Hard Lock ---
# MUST remain false until Phase 6->8 Testnet + Security Gate pass.
# Phase 8 live exchange keys MUST live in Windows Credential Manager / DPAPI.
LIVE_TRADING_ENABLED=false
```

---

## 5. Single-User PIN / Passphrase Setup (`pnpm setup:pin`)

Required before enabling `LAN_MODE_ENABLED=true` or `LIVE_TRADING_ENABLED=true`:

```powershell
pnpm setup:pin
```

- **No-Echo / `PSReadLine` Hygiene:** `pnpm setup:pin` reads input strictly via hidden/no-echo `stdin` prompting and **rejects** any CLI flags or positional PIN arguments—preventing your passphrase or PIN from ever landing in PowerShell `ConsoleHost_history.txt`.
- **Policy:** Minimum `8`-character passphrase for general LAN access (`6+` digit PIN permitted strictly when gated exclusively behind Tailscale WireGuard).
- Copy the generated Argon2id (or `scrypt`) PHC hash into `LIQORA_PIN_HASH` inside `.env.local`.

---

## 6. Daily Local Launch Mode & Graceful Shutdown

### 6.1 Standard Daily Launch (Single Process, Single Port)
```powershell
pnpm build
pnpm start
```
Fastify serves the built PWA, REST `/api/v1/*`, and `/ws` from `http://127.0.0.1:8787`.

### 6.2 Graceful Shutdown & Sleep Behavior
- **Graceful Shutdown:** Press `Ctrl+C` (`SIGINT` / `SIGTERM`). Fastify closes active WebSocket streams, flushes audit writes, runs a clean SQLite WAL checkpoint, and exits.
- **Local Power / Sleep Note:** Because v1 runs on your local machine, feeds, analysis, and alerts pause whenever the computer sleeps or powers off (always-on 24/7 hosting is deferred to optional Phase 10 VPS).

### 6.3 Optional Opt-In Windows Task Scheduler Recipe (Never Auto-Installed)
If you want LIQORA to start automatically when you sign in to Windows:
1. Open **Task Scheduler → Create Task**.
2. **Security Options (Mandatory):** Run strictly under your **own logged-in Windows user account** with **"Run only when user is logged on"** selected—this ensures access to `%LOCALAPPDATA%\LIQORA\` and Phase 8 Windows Credential Manager / DPAPI keys.
3. **Trigger:** *At log on* (current user).
4. **Action:** Start a program `pwsh.exe` (or `powershell.exe`) with arguments `-NoProfile -WindowStyle Hidden -Command "Set-Location 'A:\Projects\LIQORA\LIQORA'; pnpm start"`.

---

## 7. Mobile PWA & Tailscale Serve Setup (HTTPS Access)

Tailscale Serve provides automatic valid HTTPS certificates and WireGuard device authentication while keeping LIQORA bound strictly to `127.0.0.1` with zero open LAN firewall ports.

1. Install Tailscale on both your Windows PC and mobile phone, signed into the same tailnet.
2. Generate and save `LIQORA_PIN_HASH` via `pnpm setup:pin`.
3. Update `.env.local` (replace `<machine>.<tailnet>.ts.net` with your exact Tailscale MagicDNS hostname):
   ```dotenv
   LIQORA_HOST=127.0.0.1
   LAN_MODE_ENABLED=true
   TRUST_PROXY_TLS=true
   ALLOWED_HOSTS=localhost:8787,127.0.0.1:8787,<machine>.<tailnet>.ts.net
   PUBLIC_ORIGIN=https://<machine>.<tailnet>.ts.net
   ```
   *(Adding your `*.ts.net` hostname to `ALLOWED_HOSTS` and `PUBLIC_ORIGIN` allows the backend's DNS-rebinding/CSRF guard to accept Tailscale traffic cleanly.)*
4. Start LIQORA (`pnpm start`), then expose it via Tailscale Serve in PowerShell:
   ```powershell
   tailscale serve https / http://127.0.0.1:8787
   tailscale serve status
   ```
   *(Quick disable anytime: `tailscale serve reset`.)*
5. **Install Standalone Mobile PWA:**
   - **Android (Chrome):** Browse to `https://<machine>.<tailnet>.ts.net`, log in with your PIN/passphrase, tap browser menu → **Install app**.
   - **iOS (Safari):** Browse to `https://<machine>.<tailnet>.ts.net`, tap **Share → Add to Home Screen**, and launch from the Home Screen icon *(iOS Safari requires standalone Home Screen launch before PWA notifications work)*.

---

## 8. Local Ollama Fallback Setup (Phase 4)

1. Install Ollama and verify it binds **strictly to loopback** (`OLLAMA_HOST=127.0.0.1:11434` — never expose on `0.0.0.0`).
2. Pull the fallback model matching your hardware:
   - **Standard (`~6–8 GB` RAM/VRAM):**
     ```powershell
     ollama pull qwen2.5:7b
     ```
   - **Lower-RAM Laptops (`~3–4 GB` RAM):**
     ```powershell
     ollama pull qwen2.5:3b
     ```
     *(Update `OLLAMA_MODEL=qwen2.5:3b` in `.env.local`.)*
3. Verify local API health:
   ```powershell
   Invoke-RestMethod http://127.0.0.1:11434/api/tags
   ```

---

## 9. Phase 8 Live Key Vault Preview (DPAPI)

- Plaintext `.env.local` is strictly for Phases 1–7 (Gemini, Telegram, LAN PIN hash).
- Before enabling `LIVE_TRADING_ENABLED=true` in Phase 8, live broker/exchange API keys and secrets must be stored inside **Windows Credential Manager / DPAPI** (`AUTHENTICATION_AND_SECURITY.md §5–6, §12`) and verified against Binance Spot Testnet first.

---

## 10. Windows Clock-Sync (NTP) & Firewall Hygiene

- **Exchange Clock Drift (`<= 1000ms` healthy, `> 1500ms` blocks Phase 8 live orders):**
  ```powershell
  w32tm /query /status
  ```
  If drift exceeds `1000ms`, run an elevated PowerShell prompt:
  ```powershell
  w32tm /resync /force
  ```
- **Windows Defender Firewall Hygiene:** Do **not** add inbound allow rules for TCP `8787` on public or private Wi-Fi profiles. Keeping LIQORA bound to `127.0.0.1` behind `tailscale serve` avoids exposing ports on shared networks.

---

## 11. Backup & Restore Quick Reference

- **Backup Paths:** Daily online snapshots live under `%LOCALAPPDATA%\LIQORA\backups\daily\`; pre-migration snapshots live under `%LOCALAPPDATA%\LIQORA\backups\pre-migration\`.
- **WAL Copy Warning:** Never copy `liqora.db` using `Copy-Item` while LIQORA is running (`WAL` mode). Always use SQLite's online backup command or stop LIQORA cleanly (`Ctrl+C`) first.
- **Integrity & Restore Playbook:** See [DATABASE.md §9–10](./DATABASE.md) for boot `PRAGMA quick_check`, hash-chain verification, and forensic restore steps.
