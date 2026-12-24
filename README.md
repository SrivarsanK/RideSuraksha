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
| `GET` | `/health` | Health status, uptime, 62-zone load status, oracle source, auth status |
| `GET` | `/api/v1/zones` | All 62 Chennai zones with live Open-Meteo weather + US AQI (`?tier=red\|orange\|green`) |
| `GET` | `/api/v1/zones/{id}` | Single zone snapshot by ID or locality name |
| `GET` | `/api/v1/triggers` | Trigger gauges and recent live/sandbox parametric events |
| `GET` | `/api/v1/reserves/global` | Global & Chennai corridor sandbox solvency and reserve health |
| `GET` | `/api/v1/forecast/72hr` | Top 12 elevated corridors over next 72 hours from Open-Meteo forecast |
| `GET` | `/api/v1/analytics/loss-ratio` | 30-day deterministic loss-ratio telemetry |
| `POST` | `/api/v1/pricing/quote` | Deterministic actuarial premium quote (sandbox estimate) |
| `POST` | `/api/v1/fraud/evaluate` | Anti-spoofing rule evaluator (`ERR_01`..`ERR_04` + Haversine distance) |
| `GET` | `/api/v1/stream` | One-way Server-Sent Events stream (`oracle:connected`, `oracle:poll`, `trigger:fired`, `zone:status`) |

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
Open-Meteo weather and air-quality polling requires **zero API keys**. Set `CLERK_JWKS_URL` and `CLERK_ISSUER` to enable authenticated insurer/admin mutations (mutations fail closed with `401 Unauthorized` when unset).

### 2. Run the Web Portals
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
- **Rust Oracle:** Deploy `services/oracle-rs/Dockerfile` via `render.yaml` on Render Free Tier (512 MB RAM) or Fly.io with `CORS_ORIGINS`, `CLERK_JWKS_URL`, and `CLERK_ISSUER`.
- **Web Portals:** Deploy `apps/app-dashboard` and `apps/user-dashboard` independently on Vercel Hobby with `NEXT_PUBLIC_ORACLE_API_URL` pointing to the deployed Rust oracle. Both portals also support keyless direct Open-Meteo fallback for immediate sandbox demos.
