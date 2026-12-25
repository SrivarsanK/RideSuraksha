use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::Instant;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::{RwLock, broadcast, watch};
use uuid::Uuid;

use crate::auth::ClerkJwtVerifier;
use crate::config::AppConfig;
use crate::error::ApiError;
use crate::fraud::{FlaggedClaimItem, initial_sandbox_fraud_queue};
use crate::open_meteo::OpenMeteoClient;
use crate::rate_limit::IpRateLimiter;
use crate::storage::{DurableLedger, LoadedLedgerState, apply_fraud_resolutions};
use crate::triggers::{
    ParametricTriggerEvent, TriggerStatus, TriggerType, ZoneWeatherReading, evaluate_zone_reading,
};
use crate::zones::CHENNAI_ZONES;

const MAX_EVENTS_HISTORY: usize = 300;
const TRIGGER_COOLDOWN_MINUTES: i64 = 30;

/// Public SSE telemetry stream messages (never expose operator identities or internal fraud dispositions).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum StreamMessage {
    #[serde(rename = "oracle:poll")]
    OraclePoll {
        zones_updated: usize,
        active_triggers: usize,
        source: String,
        timestamp: DateTime<Utc>,
    },
    #[serde(rename = "trigger:fired")]
    TriggerFired(ParametricTriggerEvent),
    #[serde(rename = "zone:status")]
    ZoneStatusChanged {
        zone_id: String,
        issuances_paused: bool,
        timestamp: DateTime<Utc>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogEntry {
    pub id: String,
    pub action: String,
    pub actor_id: String,
    pub zone_id: Option<String>,
    pub detail: String,
    pub timestamp: DateTime<Utc>,
}

impl AuditLogEntry {
    pub fn new(
        action: impl Into<String>,
        actor_id: impl Into<String>,
        zone_id: Option<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            id: format!("AUD-{}", Uuid::new_v4().simple()),
            action: action.into(),
            actor_id: actor_id.into(),
            zone_id,
            detail: detail.into(),
            timestamp: Utc::now(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxPayoutRecord {
    pub id: String,
    pub idempotency_key: String,
    pub worker_token: String,
    pub zone_id: String,
    pub trigger_type: TriggerType,
    pub amount_inr: u32,
    pub status: String,
    pub sandbox_only: bool,
    pub created_at: DateTime<Utc>,
}

pub struct OracleStore {
    pub readings: HashMap<String, ZoneWeatherReading>,
    pub events: VecDeque<ParametricTriggerEvent>,
    pub cooldowns: HashMap<(TriggerType, String), DateTime<Utc>>,
    pub paused_zones: HashSet<String>,
    pub fraud_queue: Vec<FlaggedClaimItem>,
    pub sandbox_payouts: HashMap<String, SandboxPayoutRecord>,
    pub last_poll_at: Option<DateTime<Utc>>,
    pub oracle_source: String,
    pub simulated_payout_lakhs: f64,
}

impl OracleStore {
    pub fn from_loaded(loaded: LoadedLedgerState) -> Self {
        let now = Utc::now();
        let mut readings = HashMap::with_capacity(CHENNAI_ZONES.len());
        for zone in &CHENNAI_ZONES {
            readings.insert(
                zone.id.to_string(),
                ZoneWeatherReading::baseline_offline(now),
            );
        }

        let mut fraud_queue = initial_sandbox_fraud_queue();
        apply_fraud_resolutions(&mut fraud_queue, &loaded.fraud_resolutions);

        Self {
            readings,
            events: VecDeque::with_capacity(MAX_EVENTS_HISTORY),
            cooldowns: HashMap::new(),
            paused_zones: loaded.paused_zones,
            fraud_queue,
            sandbox_payouts: loaded.sandbox_payouts,
            last_poll_at: None,
            oracle_source: "initializing".to_string(),
            simulated_payout_lakhs: 0.0,
        }
    }

    pub fn push_event(&mut self, event: ParametricTriggerEvent) {
        if self.events.len() >= MAX_EVENTS_HISTORY {
            self.events.pop_back();
        }
        self.events.push_front(event);
    }
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub started_at: Instant,
    pub store: Arc<RwLock<OracleStore>>,
    pub ledger: Arc<DurableLedger>,
    pub verifier: ClerkJwtVerifier,
    pub open_meteo: OpenMeteoClient,
    pub read_limiter: IpRateLimiter,
    pub write_limiter: IpRateLimiter,
    pub stream_tx: broadcast::Sender<StreamMessage>,
    pub shutdown_tx: watch::Sender<bool>,
}

impl AppState {
    pub fn new(config: AppConfig, verifier: ClerkJwtVerifier) -> Result<Self, String> {
        let open_meteo = OpenMeteoClient::new(
            config.open_meteo_weather_url.clone(),
            config.open_meteo_aqi_url.clone(),
        )?;
        let (ledger, loaded) = DurableLedger::open(config.state_dir.clone())?;
        let read_limiter = IpRateLimiter::new(
            config.rate_limit_read_rpm,
            config.trust_proxy,
            config.trusted_proxy_hops,
        );
        let write_limiter = IpRateLimiter::new(
            config.rate_limit_write_rpm,
            config.trust_proxy,
            config.trusted_proxy_hops,
        );
        let (stream_tx, _) = broadcast::channel(128);
        let (shutdown_tx, _) = watch::channel(false);

        Ok(Self {
            config: Arc::new(config),
            started_at: Instant::now(),
            store: Arc::new(RwLock::new(OracleStore::from_loaded(loaded))),
            ledger: Arc::new(ledger),
            verifier,
            open_meteo,
            read_limiter,
            write_limiter,
            stream_tx,
            shutdown_tx,
        })
    }

    pub fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub fn record_audit(
        &self,
        action: impl Into<String>,
        actor_id: impl Into<String>,
        zone_id: Option<String>,
        detail: impl Into<String>,
    ) -> Result<AuditLogEntry, ApiError> {
        let entry = AuditLogEntry::new(action, actor_id, zone_id, detail);
        self.ledger.commit_audit(entry.clone()).map_err(|e| {
            ApiError::ServiceUnavailable(format!("failed to persist audit log: {e}"))
        })?;
        Ok(entry)
    }

    pub async fn run_live_poll(&self, actor_id: &str) -> Result<(usize, usize), String> {
        let fresh_readings = self.open_meteo.fetch_all_chennai_zones().await?;
        let now = Utc::now();

        let (updated_count, fired_events) = {
            let mut store = self.store.write().await;

            // Stage all telemetry, event, and cooldown updates BEFORE committing the audit record
            // so a persistence failure never mutates cooldowns or suppresses SSE trigger alerts.
            let mut staged_readings: Vec<(String, ZoneWeatherReading)> =
                Vec::with_capacity(fresh_readings.len());
            let mut staged_events: Vec<ParametricTriggerEvent> = Vec::new();
            let mut staged_fired: Vec<ParametricTriggerEvent> = Vec::new();
            let mut staged_cooldowns: Vec<(TriggerType, String)> = Vec::new();

            for zone in &CHENNAI_ZONES {
                let Some(incoming) = fresh_readings.get(zone.id) else {
                    continue;
                };

                // Guard against overlapping polls overwriting newer telemetry with older readings.
                if let Some(existing) = store.readings.get(zone.id)
                    && existing.data_source != "offline-baseline"
                    && existing.observed_at > incoming.observed_at
                {
                    continue;
                }

                let mut merged = incoming.clone();
                if merged.us_aqi.is_none()
                    && let Some(existing) = store.readings.get(zone.id)
                    && existing.us_aqi.is_some()
                    && existing.aqi_source != "offline-baseline"
                {
                    merged.us_aqi = existing.us_aqi;
                    merged.pm2_5 = existing.pm2_5;
                    merged.aqi_observed_at = existing.aqi_observed_at;
                    merged.aqi_source = "stale-retained".to_string();
                }

                let evaluated = evaluate_zone_reading(zone, &merged, false);
                for event in evaluated {
                    if event.status == TriggerStatus::Triggered {
                        let key = (event.trigger_type, event.zone_id.clone());
                        let in_cooldown = store.cooldowns.get(&key).is_some_and(|last| {
                            now.signed_duration_since(*last)
                                < Duration::minutes(TRIGGER_COOLDOWN_MINUTES)
                        });
                        if !in_cooldown {
                            staged_cooldowns.push(key);
                            staged_events.push(event.clone());
                            staged_fired.push(event);
                        }
                    } else {
                        staged_events.push(event);
                    }
                }
                staged_readings.push((zone.id.to_string(), merged));
            }

            let updated_count = staged_readings.len();
            // Decouple automatic background Open-Meteo polling from the protected control journal
            // so finite disk capacity or journal fencing never interrupts live weather/trigger feeds.
            // Explicit authenticated operator polls (`actor_id != "scheduler"`) remain durably audited.
            if actor_id != "scheduler" {
                let audit = AuditLogEntry::new(
                    "ORACLE_POLL",
                    actor_id,
                    None,
                    format!(
                        "Ingested Open-Meteo telemetry for {updated_count} zones; {} triggered events",
                        staged_fired.len()
                    ),
                );
                self.ledger
                    .commit_audit(audit)
                    .map_err(|e| format!("failed to persist poll audit entry: {e}"))?;
            }

            for (zone_id, reading) in staged_readings {
                store.readings.insert(zone_id, reading);
            }
            for key in staged_cooldowns {
                store.cooldowns.insert(key, now);
            }
            for event in staged_events {
                store.push_event(event);
            }
            if updated_count > 0 {
                if store.last_poll_at.is_none_or(|prev| prev <= now) {
                    store.last_poll_at = Some(now);
                }
                store.oracle_source = "open-meteo-live".to_string();
            }

            (updated_count, staged_fired)
        };

        for event in &fired_events {
            let _ = self
                .stream_tx
                .send(StreamMessage::TriggerFired(event.clone()));
        }

        let _ = self.stream_tx.send(StreamMessage::OraclePoll {
            zones_updated: updated_count,
            active_triggers: fired_events.len(),
            source: "open-meteo-live".to_string(),
            timestamp: now,
        });

        Ok((updated_count, fired_events.len()))
    }
}
