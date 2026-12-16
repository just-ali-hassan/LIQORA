# LIQORA — VPS Deployment, Operations & Disaster Recovery Runbook

**Document Version:** 1.0  
**Phase Scope:** Phase 10 (Slice 10B)  
**Related Specs:** [ARCHITECTURE.md](./ARCHITECTURE.md) | [AUTHENTICATION_AND_SECURITY.md](./AUTHENTICATION_AND_SECURITY.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [SETUP.md](./SETUP.md) | [DEBUGGING.md](./DEBUGGING.md) | [PROJECT_IMPLEMENTATION.md](./PROJECT_IMPLEMENTATION.md)

---

## 1. Topology Options (Localhost-First vs. Tailscale / TLS Reverse Proxy)

**LIQORA** never exposes an unauthenticated or plaintext HTTP port to the public internet or shared LANs. Choose one of three approved topologies:

| Topology | Host Bind | TLS Termination | Auth Requirement | Recommended Use |
| :--- | :--- | :--- | :--- | :--- |
| **1. Localhost-Only** | `127.0.0.1:8787` | None (loopback) | Optional when `LIVE_TRADING_ENABLED=false` | Local desktop analysis & paper trading |
| **2. Tailscale Serve (VPN)** | `127.0.0.1:8787` (host) | `tailscale serve` WireGuard HTTPS | Mandatory (`LAN_MODE_ENABLED=true`, `LIQORA_PIN_HASH`) | Personal mobile PWA without public DNS |
| **3. Hardened VPS + TLS Proxy** | Docker publishes `127.0.0.1:8787` only | Caddy (`deploy/Caddyfile`) or Nginx (`deploy/nginx.conf`) | Mandatory (`LAN_MODE_ENABLED=true`, `LIQORA_PIN_HASH`, `TRUST_PROXY_TLS=true`) | 24/7 always-on analysis, alerts, and guarded execution |

### Non-Negotiable VPS Invariants
1. **Never bind container ports to `0.0.0.0` on the host.** `deploy/docker-compose.yml` publishes `127.0.0.1:8787:8787` so only the host reverse proxy or Tailscale daemon can reach Fastify.
2. **Fail-Closed Startup Guard:** Inside the container, `LIQORA_HOST=0.0.0.0` and `LAN_MODE_ENABLED=true` force Slice 10A's boot guard to abort unless `LIQORA_PIN_HASH`, `TRUST_PROXY_TLS=true`, `ALLOWED_HOSTS`, and `PUBLIC_ORIGIN` are all configured.
3. **Live Trading Hard Lock:** `LIVE_TRADING_ENABLED=false` is locked by default in both `Dockerfile` and `deploy/docker-compose.yml`. Never enable live execution on a VPS until the Phase 6 → 8 and Phase 8 → 9 soak gates pass (`§6`).
4. **No Secrets in Image or Browser:** `.dockerignore` excludes `.env*`, `*.db*`, `backups/`, and `attachments/`. Zero secrets use `VITE_*` prefixes.

---

## 2. Step-by-Step VPS Provisioning

### 2.1 Prerequisites on VPS (Ubuntu 24.04 / Debian 12+)
- Docker Engine (`>= 24`) with Docker Compose v2 (`docker compose version`)
- TLS front-end: **Caddy v2** (recommended for automatic ACME TLS) or **Nginx + Certbot**, or **Tailscale**
- Firewall (`ufw`): allow only SSH (`22` or Tailscale SSH) and `80`/`443` (if using public HTTPS); **block port `8787`** externally.

### 2.2 Clone & Build Workspace / Container
```bash
git clone <your-liqora-repo-url> /opt/liqora
cd /opt/liqora

# Build production image (Node 22 LTS multi-stage, non-root user UID 1000)
docker compose -f deploy/docker-compose.yml build
```

### 2.3 Generate Owner Passphrase Hash (`ops:hash-password`)
Generate a salted scrypt PHC hash (`$scrypt$N=16384,r=8,p=1$...`) using hidden stdin so plaintext never enters shell history:

```bash
# If Node 22 + built packages are on the host:
pnpm build
pnpm ops:hash-password

# Or directly via the newly built container image (zero host Node install needed):
docker run --rm -i liqora:local node /app/scripts/ops-hash-password.mjs
```

*(For general HTTPS/VPS access, use at least an `8`-character passphrase. Use `--pin-mode` only when access is strictly restricted behind Tailscale WireGuard.)*

### 2.4 Provision `.env` with Strict Permissions (`chmod 600`)
Create `/opt/liqora/deploy/.env` (used automatically by `docker compose -f deploy/docker-compose.yml`, strictly excluded from Git and Docker image builds):

```dotenv
# Required Fail-Closed VPS Auth & Origin Guards
LIQORA_PORT=8787
LIQORA_PIN_HASH=$scrypt$N=16384,r=8,p=1$...
ALLOWED_HOSTS=localhost:8787,127.0.0.1:8787,liqora.example.com
PUBLIC_ORIGIN=https://liqora.example.com

# Market Data & AI (Backend-Only)
MOCK_SCENARIO=normal
BINANCE_PUBLIC_ENABLED=true
BINANCE_TESTNET_ENABLED=false
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:7b

# Outbound Alerts (Optional)
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
```

Lock file ownership and permissions immediately:
```bash
chmod 600 /opt/liqora/deploy/.env
```

### 2.5 Configure TLS Reverse Proxy (Caddy or Nginx) or Tailscale Serve
- **Option A — Caddy (`deploy/Caddyfile`):**
  ```bash
  sudo cp /opt/liqora/deploy/Caddyfile /etc/caddy/Caddyfile
  # Edit domain in /etc/caddy/Caddyfile, then:
  sudo systemctl reload caddy
  ```
- **Option B — Nginx (`deploy/nginx.conf`):**
  ```bash
  sudo cp /opt/liqora/deploy/nginx.conf /etc/nginx/sites-available/liqora.conf
  sudo ln -s /etc/nginx/sites-available/liqora.conf /etc/nginx/sites-enabled/liqora.conf
  # Update server_name & TLS certificate paths, then:
  sudo nginx -t && sudo systemctl reload nginx
  ```
- **Option C — Tailscale Serve (no public ports `80`/`443` needed):**
  ```bash
  tailscale serve https / http://127.0.0.1:8787
  ```
  Ensure `ALLOWED_HOSTS` and `PUBLIC_ORIGIN` in `.env` use your exact `<machine>.<tailnet>.ts.net` hostname.

### 2.6 Start Hardened Container & Verify Health / Integrity
```bash
cd /opt/liqora
docker compose -f deploy/docker-compose.yml up -d
docker compose -f deploy/docker-compose.yml ps
```

Verify container hardening (`read_only`, `cap_drop: ALL`, `no-new-privileges`, `127.0.0.1` loopback bind, non-root UID `1000`):
```bash
docker inspect liqora --format '{{.State.Health.Status}} uid={{.Config.User}} ro={{.HostConfig.ReadonlyRootfs}}'
```

Verify authenticated `/api/v1/system/health` and `/api/v1/system/integrity` through the TLS proxy:
```bash
# 1. Authenticate and store HttpOnly session cookie in a temporary cookie jar (never commit)
curl -fsS -c /tmp/liqora.cookies \
  -H "Content-Type: application/json" \
  -H "Origin: https://liqora.example.com" \
  -d '{"passphrase":"<your-passphrase>"}' \
  https://liqora.example.com/api/v1/auth/pin

# 2. Check Watchdog, SQLite quick_check, WAL status, and backup summary
curl -fsS -b /tmp/liqora.cookies https://liqora.example.com/api/v1/system/health
curl -fsS -b /tmp/liqora.cookies https://liqora.example.com/api/v1/system/integrity

rm -f /tmp/liqora.cookies
```

Confirm `"status": "OK"`, `"sqliteQuickCheck": "ok"`, and `"auditVerification": { "valid": true, ... }`.

---

## 3. Automated Backups, Off-Box Sync & Restore Drill

### 3.1 Online Backup Policy (Never Copy Active WAL Files Raw)
SQLite runs in `WAL` mode (`synchronous=FULL`). **Never** copy `/data/liqora.db` with `cp` or `rsync` while the backend is running—raw copies risk missing uncommitted `-wal` frames and producing corrupted snapshots.

Always use `pnpm ops:backup` (`scripts/ops-backup.mjs`), which executes `better-sqlite3` online `.backup()`, writes an atomic SHA-256 + audit-tip + attachment manifest, runs `PRAGMA integrity_check` + full `audit_events` hash-chain verification, and prunes snapshots beyond retention (`14` per `daily`/`manual` kind; `pre-migration` snapshots are never auto-pruned).

### 3.2 Install Daily Systemd Backup Timer
```bash
sudo cp /opt/liqora/deploy/systemd/liqora-backup.service /etc/systemd/system/
sudo cp /opt/liqora/deploy/systemd/liqora-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now liqora-backup.timer

# Trigger an immediate manual test run and inspect logs:
sudo systemctl start liqora-backup.service
sudo journalctl -u liqora-backup.service -n 20 --no-pager
```

Manual backup & verification inside the running container:
```bash
docker compose -f deploy/docker-compose.yml exec -T liqora \
  node /app/scripts/ops-backup.mjs --kind manual --json

docker compose -f deploy/docker-compose.yml exec -T liqora \
  node /app/scripts/ops-verify-backup.mjs --latest --json
```

### 3.3 Off-Box Encrypted Sync Recommendation
Backups inside `/data/backups/` only protect against logical corruption or bad migrations—not VPS disk failure.
- Sync verified `/data/backups/` and `/data/attachments/` off-box daily using an encrypted backup tool (`restic`, `borgbackup`, or `rclone` with crypt remote) to S3-compatible object storage or a secondary machine.
- Exclude `.env` from unencrypted object storage; back up `.env` separately in your password manager / encrypted secrets vault.
- Re-run `pnpm ops:verify-backup` (or `node scripts/ops-verify-backup.mjs --manifest <path>`) after pulling an off-box snapshot before trusting it for recovery.

### 3.4 Step-by-Step Disaster Recovery Restore Drill
Practice this drill on a staging copy (or during a scheduled maintenance window) before relying on a VPS in production:

1. **Verify candidate snapshot BEFORE stopping or touching live data (Restore Preflight):**
   ```bash
   docker compose -f deploy/docker-compose.yml exec -T liqora \
     node /app/scripts/ops-verify-backup.mjs \
       --backup-id <backupId> \
       --target-db /data/liqora.db \
       --json
   ```
   Confirm `"valid": true`, `"checksumMatch": true`, `"integrityCheck": "ok"`, `"auditVerification": { "valid": true, ... }`, and `"restorePreflightReady": true`.
2. **Stop LIQORA gracefully (`stop_grace_period: 30s` flushes WAL checkpoint):**
   ```bash
   docker compose -f deploy/docker-compose.yml stop liqora
   ```
3. **Preserve existing database files for forensic inspection (never overwrite blindly):**
   ```bash
   STAMP=$(date -u +%Y%m%dT%H%M%SZ)
   docker compose -f deploy/docker-compose.yml run --rm --no-deps liqora sh -c "
     mkdir -p /data/backups/corrupted-${STAMP} && \
     mv /data/liqora.db* /data/backups/corrupted-${STAMP}/ 2>/dev/null || true
   "
   ```
4. **Restore the verified snapshot into `/data/liqora.db`:**
   ```bash
   docker compose -f deploy/docker-compose.yml run --rm --no-deps liqora sh -c "
     cp /data/backups/daily/<backupId>.db /data/liqora.db && \
     chmod 600 /data/liqora.db
   "
   ```
   *(If restoring from `manual` or `pre-migration`, substitute the corresponding folder.)*
5. **Start LIQORA and verify 5-step boot integrity:**
   ```bash
   docker compose -f deploy/docker-compose.yml up -d liqora
   docker compose -f deploy/docker-compose.yml logs -n 40 liqora
   ```
   Confirm `/api/v1/system/integrity` reports `"status": "OK"`, `"sqliteQuickCheck": "ok"`, and `"auditVerification.valid": true`.

---

## 4. Incident Response Runbooks

### 4.1 Triggering & Disarming Emergency Stop
- **Trigger (Zero Friction, Rate-Limit Exempt):**
  - UI: Click the persistent crimson **E-Stop** button in `SafetyStatusBar` (1 tap/click).
  - CLI/API:
    ```bash
    curl -fsS -b /tmp/liqora.cookies -X POST \
      -H "Origin: https://liqora.example.com" \
      https://liqora.example.com/api/v1/safety/emergency-stop
    ```
  - **Behavior:** Immediately locks all Paper, Approval, and Turbo new entries (`423 EMERGENCY_STOP_ACTIVE`) and persists across container restarts. **Never silently closes open positions** (closing open positions requires a separate explicit `POST /api/v1/live/emergency-close` or `POST /api/v1/execution/emergency-close` action).
- **Disarm (Asymmetric Confirmation):**
  - Requires exact `"confirmationPhrase": "DISARM"` and an audited `reason` (`POST /api/v1/safety/emergency-stop/disarm`) after resolving the underlying incident.

### 4.2 Handling `UNKNOWN` Broker Order Locks (`423 UNKNOWN_ORDER_LOCK`)
1. Do **not** restart blindly or tamper with SQLite (`audit_events` triggers block edits anyway).
2. Inspect the locked order's `clientOrderId` (`lq-<ULID>`) in Execution Controls or `GET /api/v1/live/orders` / `GET /api/v1/audit`.
3. Verify the true order status directly on the exchange portal.
4. Trigger `POST /api/v1/live/orders/:id/reconcile` so LIQORA queries the broker by `clientOrderId`, records the reconciled status in `audit_events`, and clears the global entry lock safely.

### 4.3 Rotating Credentials, Session Tokens & Owner Passphrase
- **Lost Phone / Suspected Session Compromise:**
  1. Immediately trigger **"Revoke All Sessions"** (`POST /api/v1/auth/revoke-all`) from Settings or authenticated `curl`—all server-side SHA-256 session hashes across every device are purged immediately (`AllSessionsRevoked` audit event).
  2. Generate a fresh passphrase hash via `ops:hash-password`, update `LIQORA_PIN_HASH` in `/opt/liqora/deploy/.env` (`chmod 600`), and recreate the container (`docker compose -f deploy/docker-compose.yml up -d`).
- **API Key / Bot Token Rotation (`GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, Exchange Keys):**
  1. Revoke the old credential at the provider portal (Google AI Studio, `@BotFather`, or Exchange API Management).
  2. Provision the new credential (`Trade-Only`, zero withdrawal/transfer permissions, VPS/owner IP allowlisted for exchange keys), update `.env` (or OS credential vault on local Windows hosts), and restart LIQORA (`docker compose -f deploy/docker-compose.yml up -d`).
  3. Confirm `GET /api/v1/system/health` returns `OK` and never prints raw secret values in `docker compose logs`.

---

## 5. Phase 8 → Phase 9 Testnet Soak & Pre-Live Checklist

Before ever changing `LIVE_TRADING_ENABLED` from `false` on any deployment, verify **every** gate in [PROJECT_IMPLEMENTATION.md §7](./PROJECT_IMPLEMENTATION.md#7-phase-graduation-soak-gates-phase-6--8-and-phase-8--9) and [AUTHENTICATION_AND_SECURITY.md §12](./AUTHENTICATION_AND_SECURITY.md#12-phase-8-live-execution-security-gate-checklist):

- [ ] `LIVE_TRADING_ENABLED=false` verified by default in container & compose config until explicitly approved
- [ ] `pnpm verify` (`typecheck`, `lint`, `dep-check`, `test`, `scan:secrets`) and `pnpm audit --prod` pass cleanly
- [ ] TLS reverse proxy (`HTTPS` + HSTS + `/ws` upgrade) and `LIQORA_PIN_HASH` active (`ALLOW_INSECURE_LAN_HTTP=false`)
- [ ] Daily verified backups (`liqora-backup.timer`) running + at least one full **Restore Drill** (`§3.4`) completed cleanly
- [ ] **Phase 6 → 8 Testnet Gate:** Binance Spot Testnet Approval Mode (`payloadHash` + 30s HMAC token), `Idempotency-Key` replay/conflict, `UNKNOWN` reconciliation, `STALE` / `CLOCK_DRIFT_BLOCK` (`<= 1000ms` NTP sync), and E-Stop drill verified
- [ ] **Phase 8 → 9 Soak Gate (before Turbo):** Minimum **2 weeks** AND **>= 20 completed Approval Mode trades** with zero unrecovered `UNKNOWN` orders, zero Risk Engine bypasses, and zero `audit_events` hash-chain failures
- [ ] Exchange API key strictly **Trade-Only** (withdrawals & transfers disabled), **IP-allowlisted**, and capped to an isolated v1 sub-account
