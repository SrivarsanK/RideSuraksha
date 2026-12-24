use std::convert::Infallible;
use std::net::SocketAddr;
use std::time::Duration;

use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Query, State},
    http::{Extensions, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use futures_util::stream::{self, Stream};
use serde::{Deserialize, Serialize};
use tokio_stream::StreamExt as _;
use tokio_stream::wrappers::BroadcastStream;
use tower_http::{
    compression::CompressionLayer, cors::CorsLayer, set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use uuid::Uuid;

use crate::error::ApiError;
use crate::fraud::{FraudTelemetryInput, evaluate_fraud};
use crate::pricing::{
    PricingQuoteRequest, build_30d_loss_ratio_series, build_72hr_forecast,
    build_global_reserve_health, calculate_pricing_quote,
};
use crate::state::{AppState, SandboxPayoutRecord, StreamMessage};
use crate::triggers::{TriggerStatus, TriggerType, ZoneWeatherReading, build_simulated_event};
use crate::zones::{CHENNAI_ZONES, RiskTier, find_zone};

const MAX_BODY_BYTES: usize = 64 * 1024;

pub fn build_router(state: AppState) -> Router {
    let cors_origins: Vec<HeaderValue> = state
        .config
        .cors_origins
        .iter()
        .filter_map(|origin| origin.parse::<HeaderValue>().ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(cors_origins)
        .allow_methods([Method::GET, Method::POST, Method::PATCH, Method::OPTIONS])
        .allow_headers([
            axum::http::header::AUTHORIZATION,
            axum::http::header::CONTENT_TYPE,
            HeaderName::from_static("x-idempotency-key"),
        ])
        .allow_credentials(true);

    Router::new()
        // Public read-only endpoints (rate limited, keyless Open-Meteo telemetry)
        .route("/health", get(health_handler))
        .route("/api/v1/zones", get(list_zones_handler))
        .route("/api/v1/zones/{id}", get(get_zone_handler))
        .route("/api/v1/triggers", get(list_triggers_handler))
        .route("/api/v1/reserves/global", get(global_reserves_handler))
        .route("/api/v1/forecast/72hr", get(forecast_72hr_handler))
        .route("/api/v1/analytics/loss-ratio", get(loss_ratio_handler))
        .route("/api/v1/pricing/quote", post(pricing_quote_handler))
        .route("/api/v1/fraud/evaluate", post(evaluate_fraud_handler))
        .route("/api/v1/stream", get(sse_stream_handler))
        // Protected insurer/admin mutations (strict Clerk RS256 JWKS + RBAC)
        .route("/api/v1/simulation/trigger", post(simulate_trigger_handler))
        .route("/api/v1/oracle/poll", post(manual_poll_handler))
        .route("/api/v1/zones/{id}/pause", patch(pause_zone_handler))
        .route("/api/v1/zones/{id}/resume", patch(resume_zone_handler))
        .route("/api/v1/fraud/queue", get(fraud_queue_handler))
        .route("/api/v1/fraud/{id}/resolve", patch(resolve_fraud_handler))
        .route(
            "/api/v1/sandbox/payouts",
            post(create_sandbox_payout_handler),
        )
        .route("/api/v1/audit", get(list_audit_handler))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-frame-options"),
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("permissions-policy"),
            HeaderValue::from_static("geolocation=(), microphone=(), camera=()"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            axum::http::header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

fn peer_from_ext(ext: &Extensions) -> Option<SocketAddr> {
    ext.get::<ConnectInfo<SocketAddr>>().map(|ci| ci.0)
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    service: &'static str,
    version: &'static str,
    uptime_secs: u64,
    zones_loaded: usize,
    oracle_source: String,
    last_poll_at: Option<DateTime<Utc>>,
    sandbox_mode: bool,
    auth_configured: bool,
    disclaimer: &'static str,
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    let store = state.store.read().await;
    Json(HealthResponse {
        status: "ok",
        service: "ridesuraksha-oracle",
        version: env!("CARGO_PKG_VERSION"),
        uptime_secs: state.started_at.elapsed().as_secs(),
        zones_loaded: CHENNAI_ZONES.len(),
        oracle_source: store.oracle_source.clone(),
        last_poll_at: store.last_poll_at,
        sandbox_mode: state.config.sandbox_mode,
        auth_configured: state.verifier.is_configured(),
        disclaimer: "B2B Parametric Risk-Map & IRDAI Regulatory Sandbox Simulator. Not an IRDAI-licensed retail insurer.",
    })
}

#[derive(Deserialize)]
struct ZoneFilterQuery {
    tier: Option<String>,
}

#[derive(Serialize)]
struct ZoneSnapshotDto {
    id: &'static str,
    name: &'static str,
    region: &'static str,
    city: &'static str,
    tier: RiskTier,
    priority: u8,
    lat: f64,
    lng: f64,
    radius_meters: u32,
    risk_multiplier: f64,
    base_risk_score: u8,
    issuances_paused: bool,
    sandbox_active_policies: u32,
    sandbox_reserve_lakhs: f64,
    sandbox_liability_lakhs: f64,
    weather: ZoneWeatherReading,
}

#[derive(Serialize)]
struct ZonesListResponse {
    total: usize,
    tier_counts: TierCounts,
    oracle_source: String,
    last_poll_at: Option<DateTime<Utc>>,
    sandbox_mode: bool,
    zones: Vec<ZoneSnapshotDto>,
}

#[derive(Serialize)]
struct TierCounts {
    red: usize,
    orange: usize,
    green: usize,
}

async fn list_zones_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Query(filter): Query<ZoneFilterQuery>,
) -> Result<Json<ZonesListResponse>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;

    let tier_filter = match filter
        .tier
        .as_deref()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("red") => Some(RiskTier::Red),
        Some("orange") => Some(RiskTier::Orange),
        Some("green") => Some(RiskTier::Green),
        Some(_) => {
            return Err(ApiError::BadRequest(
                "tier must be one of red, orange, green".to_string(),
            ));
        }
        None => None,
    };

    let store = state.store.read().await;
    let now = Utc::now();
    let zones: Vec<ZoneSnapshotDto> = CHENNAI_ZONES
        .iter()
        .filter(|z| tier_filter.is_none_or(|t| z.tier == t))
        .map(|z| {
            let weather = store
                .readings
                .get(z.id)
                .cloned()
                .unwrap_or_else(|| ZoneWeatherReading::baseline_offline(now));
            ZoneSnapshotDto {
                id: z.id,
                name: z.name,
                region: z.region,
                city: z.city,
                tier: z.tier,
                priority: z.tier.priority(),
                lat: z.lat,
                lng: z.lng,
                radius_meters: z.radius_meters,
                risk_multiplier: z.tier.risk_multiplier(),
                base_risk_score: z.tier.base_risk_score(),
                issuances_paused: store.paused_zones.contains(z.id),
                sandbox_active_policies: z.sandbox_active_policies,
                sandbox_reserve_lakhs: z.sandbox_reserve_lakhs,
                sandbox_liability_lakhs: z.sandbox_liability_lakhs,
                weather,
            }
        })
        .collect();

    Ok(Json(ZonesListResponse {
        total: zones.len(),
        tier_counts: TierCounts {
            red: CHENNAI_ZONES
                .iter()
                .filter(|z| z.tier == RiskTier::Red)
                .count(),
            orange: CHENNAI_ZONES
                .iter()
                .filter(|z| z.tier == RiskTier::Orange)
                .count(),
            green: CHENNAI_ZONES
                .iter()
                .filter(|z| z.tier == RiskTier::Green)
                .count(),
        },
        oracle_source: store.oracle_source.clone(),
        last_poll_at: store.last_poll_at,
        sandbox_mode: state.config.sandbox_mode,
        zones,
    }))
}

async fn get_zone_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Path(id): Path<String>,
) -> Result<Json<ZoneSnapshotDto>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let zone = find_zone(&id).ok_or_else(|| ApiError::NotFound(format!("unknown zone: {id}")))?;
    let store = state.store.read().await;
    let weather = store
        .readings
        .get(zone.id)
        .cloned()
        .unwrap_or_else(|| ZoneWeatherReading::baseline_offline(Utc::now()));

    Ok(Json(ZoneSnapshotDto {
        id: zone.id,
        name: zone.name,
        region: zone.region,
        city: zone.city,
        tier: zone.tier,
        priority: zone.tier.priority(),
        lat: zone.lat,
        lng: zone.lng,
        radius_meters: zone.radius_meters,
        risk_multiplier: zone.tier.risk_multiplier(),
        base_risk_score: zone.tier.base_risk_score(),
        issuances_paused: store.paused_zones.contains(zone.id),
        sandbox_active_policies: zone.sandbox_active_policies,
        sandbox_reserve_lakhs: zone.sandbox_reserve_lakhs,
        sandbox_liability_lakhs: zone.sandbox_liability_lakhs,
        weather,
    }))
}

#[derive(Deserialize)]
struct TriggerQuery {
    limit: Option<usize>,
}

#[derive(Serialize)]
struct TriggersResponse {
    oracle_source: String,
    last_poll_at: Option<DateTime<Utc>>,
    sandbox_mode: bool,
    events: Vec<crate::triggers::ParametricTriggerEvent>,
    summary_gauges: Vec<TriggerGaugeDto>,
}

#[derive(Serialize)]
struct TriggerGaugeDto {
    id: String,
    name: String,
    #[serde(rename = "thresholdLabel")]
    threshold_label: String,
    #[serde(rename = "currentValue")]
    current_value: String,
    #[serde(rename = "progressPercent")]
    progress_percent: f64,
    status: TriggerStatus,
    cities: Vec<&'static str>,
    #[serde(rename = "affectedWorkers")]
    affected_workers: u32,
    #[serde(rename = "estimatedPayoutLakhs")]
    estimated_payout_lakhs: f64,
    #[serde(rename = "dataSource")]
    data_source: String,
}

async fn list_triggers_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Query(query): Query<TriggerQuery>,
) -> Result<Json<TriggersResponse>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let store = state.store.read().await;

    let max_rain = store
        .readings
        .values()
        .map(|r| r.rainfall_3h_mm)
        .fold(0.0_f64, f64::max);
    let max_heat = store
        .readings
        .values()
        .map(|r| r.apparent_temp_c)
        .fold(0.0_f64, f64::max);
    let max_aqi = store
        .readings
        .values()
        .map(|r| r.us_aqi)
        .fold(0.0_f64, f64::max);
    let max_flood = store
        .readings
        .values()
        .map(|r| r.rainfall_24h_forecast_mm)
        .fold(0.0_f64, f64::max);

    let gauge_specs = [
        ("TRIGGER_RAINFALL", TriggerType::Rainfall, max_rain),
        ("TRIGGER_HEAT", TriggerType::HeatIndex, max_heat),
        ("TRIGGER_AQI", TriggerType::Aqi, max_aqi),
        ("TRIGGER_FLOOD", TriggerType::Flood, max_flood),
    ];

    let summary_gauges = gauge_specs
        .into_iter()
        .map(|(id, ttype, peak)| {
            let (status, progress_percent, payout) = crate::triggers::evaluate_metric(ttype, peak);
            let affected: u32 = if status == TriggerStatus::Normal {
                0
            } else {
                store
                    .events
                    .iter()
                    .filter(|e| e.trigger_type == ttype && e.status != TriggerStatus::Normal)
                    .map(|e| e.affected_workers)
                    .sum::<u32>()
                    .max(620)
            };
            let est_lakhs = ((affected as f64 * payout as f64) / 100_000.0 * 100.0).round() / 100.0;
            TriggerGaugeDto {
                id: id.to_string(),
                name: ttype.display_name().to_string(),
                threshold_label: ttype.threshold_label().to_string(),
                current_value: format!("{peak:.1} {}", ttype.unit()),
                progress_percent,
                status,
                cities: vec!["Chennai"],
                affected_workers: affected,
                estimated_payout_lakhs: est_lakhs,
                data_source: store.oracle_source.clone(),
            }
        })
        .collect();

    Ok(Json(TriggersResponse {
        oracle_source: store.oracle_source.clone(),
        last_poll_at: store.last_poll_at,
        sandbox_mode: state.config.sandbox_mode,
        events: store.events.iter().take(limit).cloned().collect(),
        summary_gauges,
    }))
}

async fn global_reserves_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<crate::pricing::GlobalReserveHealthDto>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let store = state.store.read().await;
    Ok(Json(build_global_reserve_health(
        &store.readings,
        &store.paused_zones,
        store.simulated_payout_lakhs,
    )))
}

async fn forecast_72hr_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<Vec<crate::pricing::ZoneForecastDto>>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let store = state.store.read().await;
    Ok(Json(build_72hr_forecast(
        &store.readings,
        &store.paused_zones,
    )))
}

async fn loss_ratio_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<Vec<crate::pricing::LossRatioDataPointDto>>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let store = state.store.read().await;
    Ok(Json(build_30d_loss_ratio_series(
        store.simulated_payout_lakhs,
    )))
}

async fn pricing_quote_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Json(payload): Json<PricingQuoteRequest>,
) -> Result<Json<crate::pricing::PricingQuoteResponse>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let quote = calculate_pricing_quote(&payload).map_err(ApiError::BadRequest)?;
    Ok(Json(quote))
}

async fn evaluate_fraud_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Json(payload): Json<FraudTelemetryInput>,
) -> Result<(StatusCode, Json<crate::fraud::FraudEvaluation>), ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    // Never allow unauthenticated callers to use desktop_test bypass.
    let allow_desktop = state
        .verifier
        .verify_insurer_headers(&headers)
        .await
        .is_ok();
    let eval = evaluate_fraud(&payload, allow_desktop);
    let status = StatusCode::from_u16(eval.http_status).unwrap_or(StatusCode::OK);
    Ok((status, Json(eval)))
}

async fn sse_stream_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;

    let rx = state.stream_tx.subscribe();
    let initial_payload = serde_json::json!({
        "status": "connected",
        "sandbox_mode": state.config.sandbox_mode,
        "zones": CHENNAI_ZONES.len(),
        "timestamp": Utc::now()
    });
    let initial = stream::once(async move {
        Ok::<Event, Infallible>(
            Event::default()
                .event("oracle:connected")
                .data(initial_payload.to_string()),
        )
    });

    let live = BroadcastStream::new(rx).filter_map(|item| match item {
        Ok(msg) => {
            let event_name = match &msg {
                StreamMessage::OraclePoll { .. } => "oracle:poll",
                StreamMessage::TriggerFired(_) => "trigger:fired",
                StreamMessage::ZoneStatusChanged { .. } => "zone:status",
                StreamMessage::FraudResolved { .. } => "fraud:resolved",
            };
            serde_json::to_string(&msg)
                .ok()
                .map(|json| Ok(Event::default().event(event_name).data(json)))
        }
        Err(_) => None,
    });

    Ok(Sse::new(initial.chain(live)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("heartbeat"),
    ))
}

#[derive(Deserialize)]
struct SimulateTriggerRequest {
    zone_id: String,
    trigger_type: TriggerType,
    magnitude: f64,
}

#[derive(Serialize)]
struct SimulateTriggerResponse {
    sandbox_mode: bool,
    actor_id: String,
    event: crate::triggers::ParametricTriggerEvent,
}

async fn simulate_trigger_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Json(payload): Json<SimulateTriggerRequest>,
) -> Result<(StatusCode, Json<SimulateTriggerResponse>), ApiError> {
    state
        .write_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let principal = state.verifier.verify_insurer_headers(&headers).await?;

    if !payload.magnitude.is_finite() || payload.magnitude < 0.0 || payload.magnitude > 10_000.0 {
        return Err(ApiError::BadRequest(
            "magnitude must be a finite number between 0 and 10000".to_string(),
        ));
    }

    let zone = find_zone(&payload.zone_id)
        .ok_or_else(|| ApiError::NotFound(format!("unknown Chennai zone: {}", payload.zone_id)))?;
    let event = build_simulated_event(zone, payload.trigger_type, payload.magnitude, Utc::now());

    {
        let mut store = state.store.write().await;
        store.simulated_payout_lakhs += event.estimated_payout_lakhs;
        store.push_event(event.clone());
        store.push_audit(
            "SANDBOX_SIMULATION_TRIGGER",
            &principal.user_id,
            Some(zone.id.to_string()),
            format!(
                "Simulated {:?} at {} {} -> {:?} (est ₹{}L)",
                event.trigger_type,
                event.actual_value,
                event.unit,
                event.status,
                event.estimated_payout_lakhs
            ),
        );
    }

    let _ = state
        .stream_tx
        .send(StreamMessage::TriggerFired(event.clone()));

    Ok((
        StatusCode::CREATED,
        Json(SimulateTriggerResponse {
            sandbox_mode: true,
            actor_id: principal.user_id,
            event,
        }),
    ))
}

#[derive(Serialize)]
struct ManualPollResponse {
    zones_updated: usize,
    triggered_events: usize,
    actor_id: String,
    timestamp: DateTime<Utc>,
}

async fn manual_poll_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<ManualPollResponse>, ApiError> {
    state
        .write_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let principal = state.verifier.verify_insurer_headers(&headers).await?;

    let (zones_updated, triggered_events) = state
        .run_live_poll(&principal.user_id)
        .await
        .map_err(ApiError::ServiceUnavailable)?;

    Ok(Json(ManualPollResponse {
        zones_updated,
        triggered_events,
        actor_id: principal.user_id,
        timestamp: Utc::now(),
    }))
}

#[derive(Serialize)]
struct ZoneToggleResponse {
    zone_id: String,
    issuances_paused: bool,
    actor_id: String,
}

async fn pause_zone_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Path(id): Path<String>,
) -> Result<Json<ZoneToggleResponse>, ApiError> {
    toggle_zone_state(state, headers, ext, id, true).await
}

async fn resume_zone_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Path(id): Path<String>,
) -> Result<Json<ZoneToggleResponse>, ApiError> {
    toggle_zone_state(state, headers, ext, id, false).await
}

async fn toggle_zone_state(
    state: AppState,
    headers: HeaderMap,
    ext: Extensions,
    id: String,
    pause: bool,
) -> Result<Json<ZoneToggleResponse>, ApiError> {
    state
        .write_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let principal = state.verifier.verify_insurer_headers(&headers).await?;
    let zone = find_zone(&id).ok_or_else(|| ApiError::NotFound(format!("unknown zone: {id}")))?;

    {
        let mut store = state.store.write().await;
        if pause {
            store.paused_zones.insert(zone.id.to_string());
        } else {
            store.paused_zones.remove(zone.id);
        }
        store.push_audit(
            if pause { "ZONE_PAUSED" } else { "ZONE_RESUMED" },
            &principal.user_id,
            Some(zone.id.to_string()),
            format!("Circuit breaker set to paused={pause} for {}", zone.name),
        );
    }

    let _ = state.stream_tx.send(StreamMessage::ZoneStatusChanged {
        zone_id: zone.id.to_string(),
        issuances_paused: pause,
        actor_id: principal.user_id.clone(),
        timestamp: Utc::now(),
    });

    Ok(Json(ZoneToggleResponse {
        zone_id: zone.id.to_string(),
        issuances_paused: pause,
        actor_id: principal.user_id,
    }))
}

async fn fraud_queue_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<Vec<crate::fraud::FlaggedClaimItem>>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let _principal = state.verifier.verify_insurer_headers(&headers).await?;
    let store = state.store.read().await;
    Ok(Json(store.fraud_queue.clone()))
}

#[derive(Deserialize)]
struct FraudResolveRequest {
    decision: String,
}

#[derive(Serialize)]
struct FraudResolveResponse {
    claim_id: String,
    status: String,
    actor_id: String,
}

async fn resolve_fraud_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Path(id): Path<String>,
    Json(payload): Json<FraudResolveRequest>,
) -> Result<Json<FraudResolveResponse>, ApiError> {
    state
        .write_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let principal = state.verifier.verify_insurer_headers(&headers).await?;

    let normalized = payload.decision.trim().to_ascii_uppercase();
    if !matches!(
        normalized.as_str(),
        "APPROVED" | "REJECTED" | "INVESTIGATING"
    ) {
        return Err(ApiError::BadRequest(
            "decision must be APPROVED, REJECTED, or INVESTIGATING".to_string(),
        ));
    }

    {
        let mut store = state.store.write().await;
        let item = store
            .fraud_queue
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or_else(|| ApiError::NotFound(format!("fraud claim not found: {id}")))?;
        item.status = normalized.clone();
        store.push_audit(
            "FRAUD_DECISION",
            &principal.user_id,
            None,
            format!("Resolved {id} as {normalized}"),
        );
    }

    let _ = state.stream_tx.send(StreamMessage::FraudResolved {
        claim_id: id.clone(),
        decision: normalized.clone(),
        actor_id: principal.user_id.clone(),
        timestamp: Utc::now(),
    });

    Ok(Json(FraudResolveResponse {
        claim_id: id,
        status: normalized,
        actor_id: principal.user_id,
    }))
}

#[derive(Deserialize)]
struct CreateSandboxPayoutRequest {
    idempotency_key: String,
    worker_token: String,
    zone_id: String,
    trigger_type: TriggerType,
    amount_inr: u32,
}

#[derive(Serialize)]
struct CreateSandboxPayoutResponse {
    idempotent_replay: bool,
    record: SandboxPayoutRecord,
}

async fn create_sandbox_payout_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
    Json(payload): Json<CreateSandboxPayoutRequest>,
) -> Result<(StatusCode, Json<CreateSandboxPayoutResponse>), ApiError> {
    state
        .write_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let principal = state.verifier.verify_insurer_headers(&headers).await?;

    if !state.config.sandbox_mode {
        return Err(ApiError::Forbidden(
            "Live payout disbursement disabled; IRDAI insurer license integration required"
                .to_string(),
        ));
    }

    let key = payload.idempotency_key.trim();
    if key.len() < 8 || key.len() > 128 {
        return Err(ApiError::BadRequest(
            "idempotency_key must be between 8 and 128 characters".to_string(),
        ));
    }
    let worker_token = payload.worker_token.trim();
    if worker_token.len() < 6 || worker_token.len() > 128 {
        return Err(ApiError::BadRequest(
            "worker_token must be an anonymized token (6-128 chars; never raw Aadhaar)".to_string(),
        ));
    }
    if payload.amount_inr == 0 || payload.amount_inr > 2500 {
        return Err(ApiError::BadRequest(
            "amount_inr must be between 1 and 2500".to_string(),
        ));
    }
    let zone = find_zone(&payload.zone_id)
        .ok_or_else(|| ApiError::NotFound(format!("unknown zone: {}", payload.zone_id)))?;

    let mut store = state.store.write().await;
    if let Some(existing) = store.sandbox_payouts.get(key) {
        if existing.worker_token != worker_token || existing.amount_inr != payload.amount_inr {
            return Err(ApiError::Conflict(
                "idempotency_key already bound to a different payout payload".to_string(),
            ));
        }
        return Ok((
            StatusCode::OK,
            Json(CreateSandboxPayoutResponse {
                idempotent_replay: true,
                record: existing.clone(),
            }),
        ));
    }

    let record = SandboxPayoutRecord {
        id: format!("SBX-PAY-{}", Uuid::new_v4().simple()),
        idempotency_key: key.to_string(),
        worker_token: worker_token.to_string(),
        zone_id: zone.id.to_string(),
        trigger_type: payload.trigger_type,
        amount_inr: payload.amount_inr,
        status: "SIMULATED_CREDITED".to_string(),
        sandbox_only: true,
        created_at: Utc::now(),
    };
    store
        .sandbox_payouts
        .insert(key.to_string(), record.clone());
    store.push_audit(
        "SANDBOX_PAYOUT_CREATED",
        &principal.user_id,
        Some(zone.id.to_string()),
        format!("Simulated payout {} for ₹{}", record.id, record.amount_inr),
    );

    Ok((
        StatusCode::CREATED,
        Json(CreateSandboxPayoutResponse {
            idempotent_replay: false,
            record,
        }),
    ))
}

async fn list_audit_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    ext: Extensions,
) -> Result<Json<Vec<crate::state::AuditLogEntry>>, ApiError> {
    state
        .read_limiter
        .check(&headers, peer_from_ext(&ext))
        .await?;
    let _principal = state.verifier.verify_insurer_headers(&headers).await?;
    let store = state.store.read().await;
    Ok(Json(store.audit_log.iter().take(100).cloned().collect()))
}
