# LIQORA — Authentication & Security Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md) | [DATABASE.md](./DATABASE.md) | [API.md](./API.md) | [VPS_DEPLOYMENT_AND_RECOVERY.md](./VPS_DEPLOYMENT_AND_RECOVERY.md)

---

## 1. Security Posture & Single-User Scope

**LIQORA** is a single-owner, local-first trading workspace. v1 explicitly excludes public registration, multi-tenant auth, RBAC, and payment processing, focusing security controls on protecting local secrets, preventing unauthorized LAN access, isolating paper/AI layers from live execution, and enforcing fail-closed execution safety.

### Core Security Invariants
1. **Fail-Closed Startup:** Invalid config, insecure non-loopback binding, DB/audit corruption, or failed live-key permission preflights block execution automatically.
2. **Backend-Only Secrets:** API keys, broker credentials, Telegram tokens, and passphrase hashes live strictly on the local backend—never in `apps/web`, browser storage, SQLite, screenshots, or logs.
3. **Physical Paper/AI vs. Live Isolation:** AI, backtesting, and paper trading have zero code, config, or runtime path to live broker endpoints.
4. **Non-Overridable Safety Controls:** Risk Engine limits, Tilt locks, and Emergency Stop cannot be bypassed by UI shortcuts or AI outputs.

---

## 2. Threat Model & Mitigations Matrix

| # | Threat | Attack Surface | Mandatory Mitigation | Phase |
| :--- | :--- | :--- | :--- | :--- |
| **T1** | Browser DNS-rebinding targeting `127.0.0.1:8787` | Local REST & `/ws` | Strict `Host` allowlist + `Origin` / `Sec-Fetch-Site` check on all state-changing REST routes and `/ws` upgrades. | P1 |
| **T2** | Unauthorized device on shared Wi-Fi / LAN | Network binding | Default `127.0.0.1` loopback bind; Tailscale Serve HTTPS + Argon2id/scrypt passphrase + progressive lockout. | P1 |
| **T3** | Lost or stolen mobile device with active cookie | Mobile browser / PWA | Server-side revocable SHA-256 opaque session tokens (`12h` idle / `7d` max) + **"Revoke All Sessions"** action. | P1 |
| **T4** | Secret bundled into frontend JS or browser storage | Vite build & client storage | Hard prohibition on `VITE_*` secrets + automated `apps/web/dist` secret scan + zero secrets in `localStorage`/SQLite. | P1 |
| **T5** | Secret leaked in Git commits, logs, or screenshots | Repo, Pino logs, PNGs | Gitignored `.env.local` + boot Git-tracking check + Pino/audit redactor + `gitleaks` CI check + UI **Privacy Mask**. | P1 |
| **T6** | Over-privileged live key (withdrawal/transfer risk) | Exchange API keys | Phase 8 boot preflight queries exchange permissions (fail-closed) + separate read/trade slots + IP allowlist & sub-account cap. | P8 |
| **T7** | AI prompt injection or malicious rule execution | Gemini / Ollama I/O | Tool-less read-only AI layer + input delimiters + Zod validation + declarative AST only (zero `eval`/`new Function`); drafts start `disabled`. | P4/P5 |
| **T8** | Paper/Backtest accidentally hitting live broker | Execution layer | Double-lock (`dependency-cruiser` + `LIVE_TRADING_ENABLED=false` + 30s hash-bound token) + separate routes/tables. | P6/P8 |
| **T9** | Double-click, replay, or post-approval payload tampering | Order & approval routes | Mandatory `Idempotency-Key` (`clientOrderId`) + canonical `payloadHash` bound to single-use 30s HMAC token + write-ahead audit. | P8 |
| **T10** | Malicious attachment upload (XSS, traversal, DoS) | Journal uploads | ULID-only filenames + PNG/WebP magic-byte verification + `10 MB` cap + `nosniff` + `Content-Security-Policy: sandbox`. | P7 |
| **T11** | Supply-chain compromise before live trading | npm / pnpm dependencies | `pnpm install --frozen-lockfile`, self-hosted fonts/libs (zero CDNs), clean `pnpm audit --prod` gate prior to Phase 8. | P1/P8 |

---

## 3. Authentication & Revocable Session Lifecycle

### 3.1 Localhost vs. Live Auth Boundary
- **Passwordless Loopback Convenience (Strictly Restricted):** Allowed **only** when bound to `127.0.0.1` **AND** `LIVE_TRADING_ENABLED === false` (Signal / Backtest / Paper modes only).
- **Mandatory Session Authentication:** Enforced unconditionally whenever `LIVE_TRADING_ENABLED === true` **OR** non-loopback/LAN/Tailscale access is enabled.

### 3.2 Credential Policy & Hashing
- **Passphrase / PIN Standard:** Minimum `8`-character passphrase for general LAN mode (a `6+` digit PIN is permitted strictly when access is exclusively gated behind Tailscale WireGuard).
- **Key Derivation:** Hashed with **Argon2id** (primary; or Node.js `crypto.scrypt` with random 16-byte salt if native bindings are unavailable), verified strictly in constant time via `crypto.timingSafeEqual`.
- **No Plaintext Storage:** Only the PHC-formatted hash is stored in local backend configuration; never logged or exposed via API. Provision hashes strictly via hidden stdin (`pnpm ops:hash-password` or `pnpm setup:pin`) so credentials never enter shell history.

### 3.3 Revocable Opaque Server-Side Sessions (No Stateless JWTs)
- **Token Generation:** `256`-bit cryptographically random opaque token (`crypto.randomBytes(32).toString('base64url')`).
- **Server-Side Persistence:** Backend stores **only** `SHA-256(token)` alongside `{ sessionId, createdUtcMs, lastSeenUtcMs, expiresUtcMs, userAgent, clientIp }` in an isolated server-side session store—never raw tokens and never stateless JWTs.
- **Cookie Attributes:** `HttpOnly; SameSite=Strict; Path=/;` + `Secure` (enforced over HTTPS/Tailscale; omitted strictly under dev-only `ALLOW_INSECURE_LAN_HTTP=true`).
- **Session Lifetimes:** `12h` sliding idle timeout; `7d` hard absolute maximum lifetime.
- **Progressive Brute-Force Lockout:** `5` consecutive failed `POST /api/v1/auth/pin` attempts trigger a `15m` IP lockout and emit `AuthLockoutTriggered` to `audit_events`.
- **Emergency Device Revocation:** **"Revoke All Sessions"** in Settings (`POST /api/v1/auth/revoke-all`) immediately purges all stored session hashes across desktop and mobile devices (audited).

### Auth & Revocation Flow

```mermaid
sequenceDiagram
    participant Mobile as "Mobile PWA (Tailscale HTTPS)"
    participant API as "Fastify Auth and Session Guard"
    participant Store as "Server Session Store (SHA-256)"
    participant Audit as "Immutable Audit Log"

    Mobile->>API: "POST /api/v1/auth/pin (passphrase)"
    API->>API: "Verify Argon2id/scrypt hash (constant-time)"
    alt Invalid attempt (5 failures)
        API->>Audit: "Log AuthLockoutTriggered (15m lock)"
        API-->>Mobile: "429 RATE_LIMITED"
    else Valid passphrase
        API->>API: "Generate 256-bit random token"
        API->>Store: "Persist SHA-256(token) with 12h idle and 7d max TTL"
        API->>Audit: "Log SessionCreated"
        API-->>Mobile: "200 OK + Set-Cookie (HttpOnly, SameSite=Strict, Secure)"
    end
    Note over Mobile,Audit: If mobile device is lost
    API->>Store: "Owner triggers Revoke All Sessions -> purge all hashes"
    API->>Audit: "Log AllSessionsRevoked"
```

---

## 4. Network Binding & Tailscale / LAN Transport Security

- **Default Loopback Binding:** Fastify binds strictly to `127.0.0.1:${LIQORA_PORT:-8787}`—unreachable from any external network device.
- **Recommended Mobile Remote / LAN Path (`tailscale serve`):**
  - Terminate TLS cleanly using **Tailscale Serve** (`tailscale serve https / http://127.0.0.1:8787`), providing automatic valid HTTPS certificates, WireGuard device-level authentication, and zero open LAN firewall ports.
- **Optional Hardened VPS Path (`deploy/`):**
  - Publish container port strictly to `127.0.0.1:8787` (`deploy/docker-compose.yml`), terminate TLS via Caddy (`deploy/Caddyfile`) or Nginx (`deploy/nginx.conf`), enforce non-root container execution + `read_only` rootfs + `cap_drop: ALL`, and follow [VPS_DEPLOYMENT_AND_RECOVERY.md](./VPS_DEPLOYMENT_AND_RECOVERY.md).
- **Fail-Closed Non-Loopback & Remote/LAN Startup Guard:** Backend refuses to boot unless a valid `LIQORA_PIN_HASH` is configured **AND** TLS termination (`TRUST_PROXY_TLS=true`) is enabled **OR** dev-only `ALLOW_INSECURE_LAN_HTTP=true` is explicitly set whenever:
  1. `LIQORA_HOST` is set to a non-loopback address (`0.0.0.0` or LAN IP), **OR**
  2. `LAN_MODE_ENABLED=true` (e.g., Tailscale Serve or VPS reverse proxy over `127.0.0.1`).
  Non-loopback binds also require non-empty `ALLOWED_HOSTS` and `PUBLIC_ORIGIN`. When `TRUST_PROXY_TLS=true`, Fastify restricts `trustProxy` to local loopback proxy hops (`127.0.0.1`, `::1`, `loopback`) and rejects non-HTTPS `X-Forwarded-Proto` requests unless `ALLOW_INSECURE_LAN_HTTP=true`.
- **Insecure Dev Override Hard-Block:** When `ALLOW_INSECURE_LAN_HTTP=true` is active:
  - Backend **hard-blocks `LIVE_TRADING_ENABLED=true`** (refuses to boot or arm live execution).
  - `SafetyStatusBar` displays a persistent warning indicator noting unencrypted local HTTP.

---

## 5. Secret Storage & Zero-Frontend-Exposure Policy

### 5.1 Phased Secret Storage Backend
- **Phases 1–7 (Analysis, Gemini/Ollama, Binance Public, Telegram Alerts):**
  - Stored in backend-only `.env.local` (strictly gitignored).
  - **Boot Hygiene Check:** Backend verifies `.env.local` is not tracked by Git (`git ls-files`) and checks OS file permissions (warns on Windows non-owner ACLs or Unix group/world readability `mode & 0o077 !== 0`).
- **Phase 8 Live Execution Keys (Mandatory Upgrade):**
  - **Windows Credential Manager / DPAPI** (OS Credential Vault) is the default required storage backend for live exchange/broker API keys and secrets (with OS Keychain / Secret Service on macOS/Linux). `.env` plaintext storage is disallowed for live trade keys.

### 5.2 Hard `VITE_*` Build Rule & Bundle Scan
- **Prohibition:** Zero API keys, broker credentials, Telegram tokens, or passphrase hashes may ever use a `VITE_*` prefix.
- **Automated Build Gate:** CI and pre-release scripts scan `apps/web/dist` for secret prefixes (`AIza`, `sk-`, `LIVE_`, exchange key patterns) and fail the build on any match.

### 5.3 Credential Separation & Privacy Mask
- **Separate Credential Slots:** Public/read-only market-data configuration is completely decoupled from trade-only execution credential slots.
- **Zero Secrets in SQLite:** `settings` and `audit_events` never persist secrets (`API.md §2.5`).
- **UI Privacy Mask:** Settings/Header provides a 1-click **Privacy Mask** toggle obscuring account balances, equity, and dollar PnL on screen before taking screenshots.

---

## 6. Phase 8 Live Key Startup Preflight & Exchange-Side Hardening

### 6.1 Automated Startup Permission Preflight (Fail-Closed)
Before instantiating or arming `LiveExecutionAdapter` in Phase 8:
1. Backend queries the exchange's API-key permission endpoint (e.g., Binance `GET /sapi/v1/account/apiRestrictions`).
2. **Hard Refuse:** Refuses to arm live execution if any withdrawal, internal transfer, universal transfer, or sub-account transfer permission is `true`.
3. **Fail-Closed on Error:** If the permission check times out, fails network/auth, or returns an unexpected schema, live execution remains **hard-locked**—never assume safe on error.

### 6.2 Mandatory Exchange-Side Operator Prerequisites
Prior to enabling `LIVE_TRADING_ENABLED=true`, the owner must configure on the exchange/broker portal:
1. **Trade-Only Key Scope:** Spot/Trade permission only; withdrawals and transfers permanently disabled.
2. **IP Allowlist:** Key restricted strictly to the owner's local public IP.
3. **Isolated Sub-Account / Capital Cap:** Funds isolated inside a dedicated v1 sub-account holding only bounded risk capital.

---

## 7. HTTP Security Headers, CSP & DNS-Rebinding / CSRF Guard

### 7.1 Production Security Headers
Fastify applies strict headers across all static PWA and API responses:
- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` *(emitted when HTTPS / `TRUST_PROXY_TLS` is active)*

*(All fonts (`Inter`, `JetBrains Mono`), Lightweight Charts, and UI dependencies are self-hosted/bundled locally—zero external CDNs.)*

### 7.2 DNS-Rebinding & CSRF Protection
- **Strict `Host` Allowlist:** Requests with an unrecognized `Host` header (anything outside `localhost:<port>`, `127.0.0.1:<port>`, or the configured Tailscale hostname) receive `403 Forbidden`.
- **Origin & Fetch-Metadata Validation:** Every state-changing REST route (`POST`/`PUT`/`PATCH`/`DELETE`) and `/ws` HTTP Upgrade verifies `Origin` (exact same-origin match) and `Sec-Fetch-Site` (`same-origin` or `none`).

---

## 8. Central Secret Redaction & Git Leak Prevention

- **Pino Logger Redactor:** Strips `req.headers.authorization`, `req.headers.cookie`, `req.headers['x-mbx-apikey']`, `*.apiKey`, `*.apiSecret`, `*.secret`, `*.token`, `*.pin`, `*.passphrase` at logger serialization time.
- **Audit Event Scrubber:** Every `audit_events` payload passes through a recursive key-name and regex scrubber (`AIza[0-9A-Za-z_-]{35}`, Telegram bot tokens `\d{8,10}:[A-Za-z0-9_-]{35}`, Bearer tokens, hex secrets) before hashing and SQLite insert.
- **Git & Pre-Commit Leak Gate:** `.gitignore` excludes `.env*` (except `.env.example`), `*.db*`, `backups/`, and `attachments/`. Pre-commit/CI runs `gitleaks` (or regex secret scan) plus the `apps/web/dist` secret check.

---

## 9. AI Prompt-Injection & Output Containment

1. **Tool-Less Read-Only Sandbox:** `packages/ai-layer` receives only pre-computed data objects; it has zero access to `ExecutionAdapter`, `RiskEngine`, child processes, or filesystem APIs.
2. **Structured Prompt Delimiters:** Untrusted text (user strategy descriptions, journal notes, external strings) is isolated inside explicit XML/fence delimiters separated from system instructions.
3. **Strict Zod Output Containment:** LLM outputs must validate into plain-text explanation strings or declarative rule AST JSON—never `eval`, `new Function`, dynamic SQL, or order submission payloads.
4. **Disabled-by-Default Rule Drafts:** AI-translated custom strategies always save with `is_enabled = 0` (`disabled`) and require explicit owner review before activation or backtesting.

---

## 10. Attachment & Optional Sidecar Controls

- **Journal Attachments (Phase 7):** ULID-only filenames (`attachments/YYYY/MM/<ULID>.(png|webp)`), PNG/WebP magic-byte verification, `10 MB` max size, served with `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox`.
- **Optional MT5 Sidecar (Phase 2b+):** Disabled by default; binds strictly to `127.0.0.1`, authenticates every HTTP/WS call with an ephemeral per-launch 256-bit bearer token (never logged), and enforces `5s`/`10s` `AbortController` timeouts.

---

## 11. Supply-Chain & Local Dependency Hygiene

- All installs use `pnpm install --frozen-lockfile` against a committed `pnpm-lock.yaml`.
- Zero unreviewed third-party CDNs or runtime script loaders.
- **Pre-Live Audit Gate:** Running `pnpm audit --prod` with zero unresolved high/critical advisories is mandatory before enabling Phase 8 live execution.

---

## 12. Phase 8 Live-Execution Security Gate Checklist

- [ ] Live execution API keys stored in OS Credential Vault (Windows Credential Manager / DPAPI), not `.env`
- [ ] Exchange API key verified trade-only with zero withdrawal or transfer scopes
- [ ] Automated boot permission preflight passes (and fail-closed error handling verified)
- [ ] Exchange-side IP allowlist and isolated v1 sub-account capital limit configured
- [ ] Active session auth enabled (`127.0.0.1` passwordless convenience disabled automatically)
- [ ] Mobile/remote access served exclusively via Tailscale Serve HTTPS (`ALLOW_INSECURE_LAN_HTTP` unset)
- [ ] `apps/web/dist` bundle scan and `gitleaks` CI check pass cleanly
- [ ] `pnpm audit --prod` passes with zero unresolved high/critical vulnerabilities
- [ ] `audit_events` hash-chain boot verification passes cleanly
- [ ] Emergency Stop, Approval Mode (`payloadHash` + 30s HMAC token), `Idempotency-Key`, and `UNKNOWN` reconciliation verified end-to-end
