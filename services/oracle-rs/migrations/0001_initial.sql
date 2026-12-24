-- RideSuraksha Forward-Only Initial Schema (PostgreSQL / Neon)
-- UIDAI-compliant: stores only anonymized worker_token (zero raw Aadhaar/PAN/biometrics)

CREATE TABLE IF NOT EXISTS monitored_zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    region TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT 'Chennai',
    tier TEXT NOT NULL CHECK (tier IN ('RED', 'ORANGE', 'GREEN')),
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    issuances_paused BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trigger_events (
    id TEXT PRIMARY KEY,
    trigger_type TEXT NOT NULL CHECK (trigger_type IN ('RAINFALL', 'HEAT_INDEX', 'AQI', 'FLOOD', 'CIVIL_DISRUPTION')),
    zone_id TEXT NOT NULL REFERENCES monitored_zones(id),
    status TEXT NOT NULL CHECK (status IN ('NORMAL', 'WATCH', 'TRIGGERED')),
    threshold_value DOUBLE PRECISION NOT NULL,
    actual_value DOUBLE PRECISION NOT NULL,
    affected_workers INTEGER NOT NULL DEFAULT 0,
    estimated_payout_lakhs DOUBLE PRECISION NOT NULL DEFAULT 0,
    data_source TEXT NOT NULL,
    is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trigger_events_zone_time
    ON trigger_events (zone_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS sandbox_payouts (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    worker_token TEXT NOT NULL,
    zone_id TEXT NOT NULL REFERENCES monitored_zones(id),
    trigger_type TEXT NOT NULL,
    amount_inr INTEGER NOT NULL CHECK (amount_inr > 0 AND amount_inr <= 2500),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'SIMULATED_CREDITED', 'REJECTED')),
    sandbox_only BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    zone_id TEXT,
    detail TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created_at
    ON audit_log (created_at DESC);
