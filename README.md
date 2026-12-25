# RideSuraksha

**B2B Parametric Risk-Map, Live Weather/AQI Oracle, IRDAI Regulatory Sandbox Simulator, and Bilingual (English / Tamil) Gig-Worker Companion for Chennai's 62 Delivery Corridors.**

> **Regulatory Notice:** RideSuraksha v1.0 operates strictly as B2B parametric infrastructure and an **IRDAI Regulatory Sandbox** simulator. It does **not** underwrite retail insurance policies, does **not** collect live retail premiums, and collects **zero** Aadhaar, PAN, or biometric KYC data.

## Architecture (Hybrid Rust Core)

```text
[apps/app-dashboard]                       [apps/user-dashboard]
B2B Insurer Risk-Map & IRDAI Sandbox       Bilingual EN/TA Worker Companion
Next.js 16.5 / React 19.3 / Leaflet        Next.js 16.5 / Clerk 7 / Convex 1.52
62 Chennai Zones + Scenario Simulator      Zero-PII Tokenized Onboarding + Alerts
        \                                        /
         \--- HTTPS + Clerk RS256 JWT + SSE ----/
                           |
                           v
           [services/oracle-rs (Rust 1.97)]
           Single ~3 MB release binary (~18 MB RAM)
           - #![forbid(unsafe_code)], Axum 0.8, Tokio, Reqwest (rustls)
           - Keyless live Open-Meteo Weather + US AQI batch oracle (62 zones)
           - Deterministic parametric triggers (Rain / Heat / AQI / Flood / Civil)
           - Deterministic actuarial pricing, 72h hazard forecast & reserve model
           - Exact-parity anti-spoofing rules (ERR_01..ERR_04 + Haversine)
           - Strict Clerk RS256 JWKS auth + RBAC (INSURER / ADMIN / WORKER)
           - One-way Server-Sent Events (/api/v1/stream), per-IP rate limits,
             idempotent sandbox payout ledger & forward-only SQL migrations
```

### What Replaced Legacy Bloat in v1.0
- Replaced the broken Express/Socket.io backend (duplicate non-compiling `payments.ts`, nonexistent Prisma `payoutService.ts`, 10-char `mock-insurer-token-12345` bypass, 4 conflicting ports) and the 4-process TensorFlow + PyTorch + Flask + FastAPI container (which OOMed Render's 512 MB free tier with dummy bootstrap weights) with one lean **Rust 1.97** service (`services/oracle-rs/`).
- Removed duplicate `apps/web`, empty `packages/ui`, committed 75 KB `build-error.txt`, and raw `aadhar` / PAN / selfie storage from `convex/schema.ts` and onboarding.
- Unified all API calls onto a single `NEXT_PUBLIC_ORACLE_API_URL` and a single configurable `PORT`.

## Chennai 62-Zone Taxonomy

- **18 Red Zones (Priority 1):** High waterlogging and coastal scrutiny (`CH-RED-01` Sholinganallur through `CH-RED-18` Perambur).
- **28 Orange Zones (Priority 2):** Standard parametric monitoring (`CH-ORG-01` Velachery through `CH-ORG-28` Adyar).
- **16 Green Zones (Priority 3):** Fast-track lower baseline corridors (`CH-GRN-01` Nungambakkam through `CH-GRN-16` Santhome).

## Oracle API Endpoints (`services/oracle-rs`)

### Public Read-Only Endpoints (Rate-Limited, Keyless Open-Meteo)
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Public read/service liveness (always HTTP 200 so public risk-map traffic stays up even if control ledger fences), uptime, 62-zone status, `ledger_healthy`, `journal_bytes` |
| `GET` | `/health/control` | Control-ledger fence status (HTTP 200 when unfenced; HTTP 503 `fenced` if an uncertain commit could not be rolled back; monitor protected mutation 5xx rates separately for transient/rolled-back disk write errors) |
| `GET` | `/api/v1/zones` | All 62 Chennai zones with live Open-Meteo weather + US AQI (`?tier=red\|orange\|green`) |
| `GET` | `/api/v1/zones/{id}` | Single zone snapshot by ID or locality name |
| `GET` | `/api/v1/triggers` | Trigger gauges and recent live/sandbox parametric events |
| `GET` | `/api/v1/reserves/global` | Global & Chennai corridor sandbox solvency and reserve health |
| `GET` | `/api/v1/forecast/72hr` | All 62 Chennai corridor hazard projections over the next 72 hours from Open-Meteo |
| `GET` | `/api/v1/analytics/loss-ratio` | 30-day deterministic loss-ratio telemetry |
| `POST` | `/api/v1/pricing/quote` | Deterministic actuarial premium quote (sandbox estimate) |
| `POST` | `/api/v1/fraud/evaluate` | Anti-spoofing rule evaluator (`ERR_01`..`ERR_04` + Haversine distance) |
| `GET` | `/api/v1/stream` | One-way public SSE telemetry stream (`oracle:connected`, `oracle:poll`, `trigger:fired`, anonymous `zone:status`) |

### Protected Insurer / Admin Mutations (Clerk RS256 Bearer JWT + `INSURER`/`ADMIN` Role Required)
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/simulation/trigger` | Fire an audited IRDAI sandbox trigger and broadcast over SSE |
| `POST` | `/api/v1/oracle/poll` | Trigger an immediate 62-zone Open-Meteo refresh |
| `PATCH` | `/api/v1/zones/{id}/pause` | Pause new corridor issuances (circuit breaker) |
| `PATCH` | `/api/v1/zones/{id}/resume` | Resume corridor issuances |
| `GET` | `/api/v1/fraud/queue` | View flagged claims awaiting insurer review |
| `PATCH` | `/api/v1/fraud/{id}/resolve` | Approve, hold, or reject a flagged claim |
| `POST` | `/api/v1/sandbox/payouts` | Idempotent sandbox payout disbursement (`idempotency_key` required) |
| `GET` | `/api/v1/audit` | Append-only audit trail |

## Local Quickstart

### 1. Run the Rust Oracle
```bash
cd services/oracle-rs
cargo test
PORT=8080 cargo run --release
```
Open-Meteo weather and air-quality polling requires **zero API keys**. Set both `CLERK_JWKS_URL` and `CLERK_ISSUER` to enable authenticated insurer/admin mutations (mutations fail closed with `401 Unauthorized` when either is unset). Accepted application role claims for `INSURER` / `ADMIN` access are `role`, `public_metadata.role`, and `metadata.role`; organization-scoped claims (`org_role` and Clerk v2 `o.rol`) are accepted **only** when the token's organization ID (`org_id` / `o.id`) is listed in `CLERK_ALLOWED_ORG_IDS`.

State durability and proxy settings:
- `STATE_DIR` (default `./data`, `/data` in Docker): atomic fsynced append-only JSONL journal (`journal.jsonl`) committing each protected control mutation (sandbox payout, corridor pause, fraud decision, or manual operator trigger/poll) together with its non-evicting audit entry in a single crash-recoverable record. Automatic 300s background weather polling does not append to `journal.jsonl`, decoupling live Open-Meteo risk-map/trigger feeds from control-journal disk capacity. On startup, the Oracle verifies write+fsync permissions on `STATE_DIR`, durably initializes and directory-syncs `journal.jsonl` on fresh disks, checks append permissions on `journal.jsonl`, streams replay line-by-line (O(1) line buffer RAM; `AuditOnly` history is not retained in RAM), rolls back or fences uncertain commits so live memory never diverges from disk (reporting `status: "degraded_control_ledger"` / `ledger_healthy: false` on `GET /health` while keeping public reads up, and HTTP 503 on `GET /health/control`), and migrates legacy three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`) with durable directory-synced provenance (`.journal-migration-manifest.json`) so interrupted migrations resume automatically while unrelated mixed state fails closed. Audit pagination snapshots the immutable `clean_len` boundary and scans backward lock-free in 8 KiB chunks so large-offset reads never block concurrent commits.
- `TRUST_PROXY=true` + `TRUSTED_PROXY_HOPS=1`: walks `X-Forwarded-For` from the right so spoofed client headers cannot bypass per-IP rate limits.

### 2. Run the Web Portals
Before starting `apps/user-dashboard`, configure its required Clerk and Convex environment variables in `apps/user-dashboard/.env.local`:
```bash
NEXT_PUBLIC_ORACLE_API_URL=http://localhost:8080
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
NEXT_PUBLIC_CONVEX_URL=https://<your-deployment>.convex.cloud
```
For `apps/app-dashboard`, set `NEXT_PUBLIC_ORACLE_API_URL=http://localhost:8080` (optional; keyless Open-Meteo fallback keeps the 62-zone map live without it).

```bash
pnpm install
# B2B Insurer Risk-Map & IRDAI Sandbox Console (http://localhost:3001)
pnpm dev:insurer
# Bilingual EN/TA Worker Companion (http://localhost:3002)
pnpm dev:worker
```

### 3. Verification Commands
```bash
# Rust checks
cd services/oracle-rs && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test

# Web portals (typecheck, lint, unit tests, production build)
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

## Deployment
- **Rust Oracle:** Deploy `services/oracle-rs/Dockerfile` via `render.yaml` on Render **Starter** (`plan: starter`) with the declared 1 GB Render Persistent Disk mounted at `STATE_DIR=/data` so `journal.jsonl` survives restarts and redeploys. Ensure the runtime user (`appuser`) has write permissions on both `/data` and any pre-existing `/data/journal.jsonl` (startup explicitly probes directory write+fsync AND existing-journal append access, failing closed on permission errors). Upgrading from earlier three-file ledgers (`payouts.jsonl`, `ops.jsonl`, `audit.jsonl`) runs a provenance-verified atomic migration into `journal.jsonl` that automatically resumes archival if interrupted; take a backup of `STATE_DIR` before upgrading. Configure `CORS_ORIGINS`, `CLERK_JWKS_URL`, `CLERK_ISSUER`, `CLERK_ALLOWED_ORG_IDS` (if using Clerk org roles), and `TRUSTED_PROXY_HOPS` matching your ingress proxy chain. (For ephemeral stateless demo instances without persistent disk storage, set `STATE_DIR=memory` explicitly.)
- **Journal Capacity, Cold Backup & Retention Procedure:** Scheduled background Open-Meteo polls do not write to `journal.jsonl`, so steady-state disk growth is bounded strictly to authenticated insurer/admin control mutations and unique payout keys, and `GET /api/v1/audit` streams backward lock-free from a verified `clean_len` snapshot in 8 KiB chunks (O(offset + limit)). Monitor `journal_bytes` via `GET /health`, control-ledger fence status via `GET /health/control` (HTTP 200 unfenced, HTTP 503 fenced; `GET /health` stays HTTP 200 so Render never withdraws public weather/SSE reads), and HTTP 5xx rates on protected mutation routes separately to detect transient or rolled-back disk write errors that do not latch the fence.
  - **Cold Backup (Drain-Safe):** Stop the Oracle container completely and wait for the process to exit cleanly (ensuring all in-flight writes drain before touching disk; never copy while the process is still running or merely paused at ingress), copy `/data/journal.jsonl` to cold object storage (S3/R2/GCS), verify `appuser` owns `/data` and `/data/journal.jsonl`, and restart.
  - **Audit & Payout Retention Boundary:** Keep the full non-evicting audit history (including `audit_only` entries) and **every** `sandbox_payout` record (with its `idempotency_key` and full payload, plus all `zone_pause` and `fraud_resolution` transitions) intact in the active `/data/journal.jsonl` so `GET /api/v1/audit` and payout idempotency/conflict checks never lose historical evidence or keys. Do not strip audit-only entries or drop payout keys during maintenance.
  - **Sizing & RAM/Disk Growth Plan:** Startup streams `journal.jsonl` line-by-line with an O(1) line buffer so `AuditOnly` and superseded records do not accumulate in RAM during replay, while every unique `sandbox_payout` record remains resident in `OracleStore` (~400-500 bytes in RAM and on disk per unique key) alongside ~18 MB base service RSS. On Render Starter (512 MB RAM, 1 GB disk), plan for a conservative threshold of **<= 150,000 unique payout keys (~75 MB RAM) and <= 250 MB total journal size** so restart replay and runtime headroom stay comfortably inside 512 MB RAM, and upgrade both compute RAM and disk capacity before approaching either limit. Note: `services/oracle-rs/migrations/0001_initial.sql` is a forward-only SQL reference schema only; `DurableLedger` currently persists exclusively to `STATE_DIR/journal.jsonl`, so moving sustained multi-year high-volume deployments to PostgreSQL requires implementing a PostgreSQL `DurableLedger` backend and a dedicated journal-to-SQL import tool.
- **Convex Deployment & Staged Migration:** Set `CLERK_JWT_ISSUER_DOMAIN` (your clean `https://` Clerk Frontend API issuer URL matching `apps/user-dashboard`) on the target Convex deployment before your first `npx convex deploy` (`npx convex env set CLERK_JWT_ISSUER_DOMAIN "https://<your-instance>.clerk.accounts.dev" --prod`). Fresh deployments can then push `convex/schema.ts` directly. Pre-existing Convex deployments containing legacy onboarding/KYC documents or switching Clerk issuers must follow the cursor-paginated runbook in `docs/CONVEX-STAGED-MIGRATION.md` (`migrations:stripLegacyUserFields`, `migrations:verifyLegacyCleanupComplete`, `migrations:reconcileIssuerIdentities`, and `migrations:verifyIssuerReconciliationComplete`).
- **Web Portals:** Deploy `apps/app-dashboard` and `apps/user-dashboard` independently on Vercel Hobby:
  - `apps/app-dashboard`: set `NEXT_PUBLIC_ORACLE_API_URL` (keyless Open-Meteo fallback also works for standalone map previews).
  - `apps/user-dashboard`: set `NEXT_PUBLIC_ORACLE_API_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and your real `NEXT_PUBLIC_CONVEX_URL` deployment URL. **Browser Ledger Cutover Note:** v1.0 stores local sandbox simulation receipts under worker-scoped keys (`RideSuraksha_filed_claims_<clerkUserId>`) and intentionally does not auto-assign unowned pre-v1.0 origin-wide `RideSuraksha_filed_claims` entries to the next signed-in user on shared browsers; returning workers on browsers with legacy entries see a localized cutover notice in History with a one-click clear option.
