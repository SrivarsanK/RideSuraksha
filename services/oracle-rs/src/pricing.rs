use std::collections::{HashMap, HashSet};

use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::triggers::ZoneWeatherReading;
use crate::zones::{CHENNAI_ZONES, RiskTier, find_zone};

#[derive(Debug, Clone, Deserialize)]
pub struct PricingQuoteRequest {
    pub zone_ids: Vec<String>,
    #[serde(default = "default_days")]
    pub coverage_days: u8,
    #[serde(default)]
    pub rainfall_7d_mm: f64,
    #[serde(default)]
    pub aqi_level: f64,
    #[serde(default)]
    pub cyclone_in_forecast: bool,
    #[serde(default)]
    pub is_monsoon_season: bool,
}

const fn default_days() -> u8 {
    7
}

#[derive(Debug, Clone, Serialize)]
pub struct PricingQuoteResponse {
    pub formula_version: &'static str,
    pub sandbox_only: bool,
    pub resolved_zones: Vec<String>,
    pub risk_tier: RiskTier,
    pub base_premium_inr: f64,
    pub duration_multiplier: f64,
    pub weather_loading_factor: f64,
    pub final_premium_inr: f64,
    pub max_event_payout_inr: u32,
    pub expected_loss_ratio_percent: f64,
    pub disclaimer: &'static str,
}

/// Deterministic, auditable actuarial pricing curve (zero synthetic ML bootstrap weights).
pub fn calculate_pricing_quote(req: &PricingQuoteRequest) -> Result<PricingQuoteResponse, String> {
    if req.zone_ids.is_empty() || req.zone_ids.len() > 3 {
        return Err("zone_ids must contain between 1 and 3 Chennai zones".to_string());
    }
    if req.coverage_days == 0 || req.coverage_days > 30 {
        return Err("coverage_days must be between 1 and 30".to_string());
    }

    let mut resolved_zones = Vec::with_capacity(req.zone_ids.len());
    let mut zone_weight_sum = 0.0_f64;
    let mut highest_tier = RiskTier::Green;

    for raw_id in &req.zone_ids {
        let zone = find_zone(raw_id)
            .ok_or_else(|| format!("unknown Chennai zone identifier: {raw_id}"))?;
        resolved_zones.push(format!("{} ({})", zone.name, zone.id));
        zone_weight_sum += zone.tier.pricing_weight_inr();
        if zone.tier.priority() < highest_tier.priority() {
            highest_tier = zone.tier;
        }
    }

    let duration_multiplier = match req.coverage_days {
        1 => 1.00,
        2 => 1.25,
        3 => 1.50,
        4..=7 => 2.15,
        8..=14 => 3.60,
        _ => 5.50,
    };

    let rain_load = (req.rainfall_7d_mm.clamp(0.0, 300.0) / 300.0) * 0.25;
    let aqi_load = ((req.aqi_level - 100.0).clamp(0.0, 400.0) / 400.0) * 0.15;
    let cyclone_load = if req.cyclone_in_forecast { 0.20 } else { 0.0 };
    let monsoon_load = if req.is_monsoon_season { 0.10 } else { 0.0 };
    let weather_loading_factor =
        round2((1.0 + rain_load + aqi_load + cyclone_load + monsoon_load).clamp(1.0, 1.65));

    let raw_final = zone_weight_sum * duration_multiplier * weather_loading_factor;
    let cap_inr = if req.coverage_days <= 3 { 50.0 } else { 159.0 };
    let final_premium_inr = round2(raw_final.min(cap_inr));

    let expected_loss_ratio_percent = match highest_tier {
        RiskTier::Red => 68.5,
        RiskTier::Orange => 59.0,
        RiskTier::Green => 48.0,
    };

    Ok(PricingQuoteResponse {
        formula_version: "actuarial-v1-deterministic",
        sandbox_only: true,
        resolved_zones,
        risk_tier: highest_tier,
        base_premium_inr: round2(zone_weight_sum),
        duration_multiplier,
        weather_loading_factor,
        final_premium_inr,
        max_event_payout_inr: 800,
        expected_loss_ratio_percent,
        disclaimer: "IRDAI Regulatory Sandbox actuarial estimate only; not a binding retail insurance policy.",
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct ZoneReserveDto {
    pub id: String,
    pub name: String,
    pub city: String,
    pub region: String,
    pub tier: RiskTier,
    pub status: String,
    #[serde(rename = "coverageRatioPercent")]
    pub coverage_ratio_percent: f64,
    #[serde(rename = "reserveLakhs")]
    pub reserve_lakhs: f64,
    #[serde(rename = "liabilityLakhs")]
    pub liability_lakhs: f64,
    pub policies: u32,
    #[serde(rename = "predictedClaims7dLakhs")]
    pub predicted_claims_7d_lakhs: f64,
    #[serde(rename = "issuancesPaused")]
    pub issuances_paused: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CityReserveSummaryDto {
    pub city: String,
    pub status: String,
    #[serde(rename = "activePolicies")]
    pub active_policies: u32,
    #[serde(rename = "reserveLakhs")]
    pub reserve_lakhs: f64,
    #[serde(rename = "liabilityLakhs")]
    pub liability_lakhs: f64,
    pub zones: Vec<ZoneReserveDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GlobalReserveHealthDto {
    #[serde(rename = "reserveBalanceCrores")]
    pub reserve_balance_crores: f64,
    #[serde(rename = "activeLiabilityCrores")]
    pub active_liability_crores: f64,
    #[serde(rename = "coverageRatioPercent")]
    pub coverage_ratio_percent: f64,
    #[serde(rename = "lossRatioPercent")]
    pub loss_ratio_percent: f64,
    #[serde(rename = "weeklyPremiumInflowLakhs")]
    pub weekly_premium_inflow_lakhs: f64,
    #[serde(rename = "weeklyClaimsOutflowLakhs")]
    pub weekly_claims_outflow_lakhs: f64,
    #[serde(rename = "globalStatus")]
    pub global_status: String,
    #[serde(rename = "globalMessage")]
    pub global_message: String,
    pub cities: Vec<CityReserveSummaryDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ZoneForecastDto {
    #[serde(rename = "zoneId")]
    pub zone_id: String,
    pub zone: String,
    pub city: String,
    #[serde(rename = "predictedPayoutLakhs")]
    pub predicted_payout_lakhs: f64,
    #[serde(rename = "riskStatus")]
    pub risk_status: String,
    #[serde(rename = "circuitBreaker")]
    pub circuit_breaker: String,
    #[serde(rename = "dominantTrigger")]
    pub dominant_trigger: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LossRatioDataPointDto {
    pub date: String,
    #[serde(rename = "lossRatioPercent")]
    pub loss_ratio_percent: f64,
    #[serde(rename = "premiumsCollectedLakhs")]
    pub premiums_collected_lakhs: f64,
    #[serde(rename = "claimsPaidLakhs")]
    pub claims_paid_lakhs: f64,
}

pub fn build_global_reserve_health(
    readings: &HashMap<String, ZoneWeatherReading>,
    paused_zones: &HashSet<String>,
    simulated_payout_lakhs: f64,
) -> GlobalReserveHealthDto {
    let mut zone_dtos = Vec::with_capacity(CHENNAI_ZONES.len());
    let mut total_reserve_lakhs = 0.0_f64;
    let mut total_liability_lakhs = 0.0_f64;
    let mut total_policies = 0_u32;
    let mut red_count = 0_usize;

    for zone in &CHENNAI_ZONES {
        let reading = readings.get(zone.id);
        let rain_24h = reading.map_or(0.0, |r| r.rainfall_24h_forecast_mm);
        let heat = reading.map_or(35.0, |r| r.apparent_temp_c);
        let aqi = reading.and_then(|r| r.us_aqi).unwrap_or(0.0);

        let hazard_factor = (rain_24h / 65.0)
            .max((heat - 36.0).max(0.0) / 10.0)
            .max((aqi - 150.0).max(0.0) / 180.0)
            .clamp(0.05, 1.0);

        let predicted_7d = round2(zone.sandbox_liability_lakhs * (0.12 + 0.35 * hazard_factor));
        let coverage_ratio =
            round2((zone.sandbox_reserve_lakhs / zone.sandbox_liability_lakhs) * 100.0);
        let status = if coverage_ratio < 90.0 || hazard_factor >= 0.85 {
            red_count += 1;
            "RED".to_string()
        } else if coverage_ratio < 120.0 || hazard_factor >= 0.50 {
            "AMBER".to_string()
        } else {
            "GREEN".to_string()
        };

        total_reserve_lakhs += zone.sandbox_reserve_lakhs;
        total_liability_lakhs += zone.sandbox_liability_lakhs;
        total_policies += zone.sandbox_active_policies;

        zone_dtos.push(ZoneReserveDto {
            id: zone.id.to_string(),
            name: zone.name.to_string(),
            city: zone.city.to_string(),
            region: zone.region.to_string(),
            tier: zone.tier,
            status,
            coverage_ratio_percent: coverage_ratio,
            reserve_lakhs: zone.sandbox_reserve_lakhs,
            liability_lakhs: zone.sandbox_liability_lakhs,
            policies: zone.sandbox_active_policies,
            predicted_claims_7d_lakhs: predicted_7d,
            issuances_paused: paused_zones.contains(zone.id),
        });
    }

    let coverage_ratio_percent = round2((total_reserve_lakhs / total_liability_lakhs) * 100.0);
    let weekly_inflow = round2((total_policies as f64 * 95.0) / 100_000.0);
    let weekly_outflow = round2((weekly_inflow * 0.56) + simulated_payout_lakhs);
    let loss_ratio_percent = round2((weekly_outflow / weekly_inflow.max(1.0)) * 100.0);

    let (global_status, global_message) = if coverage_ratio_percent < 90.0
        || loss_ratio_percent > 80.0
    {
        (
            "RED".to_string(),
            format!(
                "IRDAI Sandbox stress alert: {red_count} Chennai corridors under elevated parametric load"
            ),
        )
    } else if coverage_ratio_percent < 120.0 || red_count > 0 {
        (
            "AMBER".to_string(),
            format!(
                "Live Open-Meteo telemetry across 62 Chennai zones ({red_count} elevated corridors)"
            ),
        )
    } else {
        (
            "GREEN".to_string(),
            "All 62 Chennai parametric corridors nominal with full sandbox reserve coverage"
                .to_string(),
        )
    };

    GlobalReserveHealthDto {
        reserve_balance_crores: round2(total_reserve_lakhs / 100.0),
        active_liability_crores: round2(total_liability_lakhs / 100.0),
        coverage_ratio_percent,
        loss_ratio_percent,
        weekly_premium_inflow_lakhs: weekly_inflow,
        weekly_claims_outflow_lakhs: weekly_outflow,
        global_status: global_status.clone(),
        global_message,
        cities: vec![CityReserveSummaryDto {
            city: "Chennai".to_string(),
            status: global_status,
            active_policies: total_policies,
            reserve_lakhs: round2(total_reserve_lakhs),
            liability_lakhs: round2(total_liability_lakhs),
            zones: zone_dtos,
        }],
    }
}

pub fn build_72hr_forecast(
    readings: &HashMap<String, ZoneWeatherReading>,
    paused_zones: &HashSet<String>,
) -> Vec<ZoneForecastDto> {
    let mut forecasts: Vec<ZoneForecastDto> = CHENNAI_ZONES
        .iter()
        .map(|zone| {
            let reading = readings.get(zone.id);
            let rain = reading.map_or(0.0, |r| r.rainfall_24h_forecast_mm);
            let heat = reading.map_or(36.0, |r| r.peak_72h_apparent_temp_c);
            let aqi_opt = reading.and_then(|r| r.us_aqi);

            let rain_ratio = rain / 65.0;
            let heat_ratio = (heat - 32.0).max(0.0) / 13.0;
            let aqi_ratio = aqi_opt.map_or(0.0, |v| v / 300.0);

            let (dominant_trigger, max_ratio) =
                if rain_ratio >= heat_ratio && rain_ratio >= aqi_ratio {
                    (format!("Rainfall ({rain:.1}mm/24h)"), rain_ratio)
                } else if heat_ratio >= aqi_ratio || aqi_opt.is_none() {
                    (format!("Heat Index ({heat:.1}°C)"), heat_ratio)
                } else {
                    (
                        format!("Air Quality (AQI {:.0})", aqi_opt.unwrap_or(0.0)),
                        aqi_ratio,
                    )
                };

            let risk_status =
                if max_ratio >= 0.85 || zone.tier == RiskTier::Red && max_ratio >= 0.65 {
                    "RED"
                } else if max_ratio >= 0.50 || zone.tier == RiskTier::Red {
                    "AMBER"
                } else {
                    "GREEN"
                };

            let predicted_payout_lakhs =
                round2(zone.sandbox_liability_lakhs * (0.08 + 0.32 * max_ratio.clamp(0.0, 1.2)));

            ZoneForecastDto {
                zone_id: zone.id.to_string(),
                zone: zone.name.to_string(),
                city: zone.city.to_string(),
                predicted_payout_lakhs,
                risk_status: risk_status.to_string(),
                circuit_breaker: if paused_zones.contains(zone.id) {
                    "PAUSED".to_string()
                } else {
                    "ACTIVE".to_string()
                },
                dominant_trigger,
            }
        })
        .collect();

    forecasts.sort_by(|a, b| {
        b.predicted_payout_lakhs
            .total_cmp(&a.predicted_payout_lakhs)
    });
    forecasts
}

pub fn build_30d_loss_ratio_series(simulated_payout_lakhs: f64) -> Vec<LossRatioDataPointDto> {
    let today = Utc::now().date_naive();
    (0..30)
        .rev()
        .map(|days_ago| {
            let day = today - Duration::days(days_ago);
            let idx = (30 - days_ago) as f64;
            let premiums = round2(4.1 + (idx * 0.13).sin().abs() * 0.8);
            let seasonal_wave = 0.48 + ((idx * 0.35).cos() + 1.0) * 0.11;
            let extra = if days_ago == 0 {
                simulated_payout_lakhs * 0.25
            } else {
                0.0
            };
            let claims = round2(premiums * seasonal_wave + extra);
            let loss_ratio = round2((claims / premiums) * 100.0);

            LossRatioDataPointDto {
                date: day.format("%b %d").to_string(),
                loss_ratio_percent: loss_ratio,
                premiums_collected_lakhs: premiums,
                claims_paid_lakhs: claims,
            }
        })
        .collect()
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pricing_quote_scales_with_zone_risk_and_caps_short_duration() {
        let req = PricingQuoteRequest {
            zone_ids: vec![
                "CH-RED-01".to_string(),
                "CH-RED-02".to_string(),
                "CH-ORG-01".to_string(),
            ],
            coverage_days: 3,
            rainfall_7d_mm: 120.0,
            aqi_level: 180.0,
            cyclone_in_forecast: true,
            is_monsoon_season: true,
        };
        let quote = calculate_pricing_quote(&req).expect("valid quote");
        assert_eq!(quote.risk_tier, RiskTier::Red);
        assert_eq!(quote.final_premium_inr, 50.0);
        assert!(quote.sandbox_only);
    }

    #[test]
    fn pricing_quote_rejects_empty_or_unknown_zones() {
        let err = calculate_pricing_quote(&PricingQuoteRequest {
            zone_ids: vec![],
            coverage_days: 7,
            rainfall_7d_mm: 0.0,
            aqi_level: 80.0,
            cyclone_in_forecast: false,
            is_monsoon_season: false,
        })
        .unwrap_err();
        assert!(err.contains("between 1 and 3"));

        let err2 = calculate_pricing_quote(&PricingQuoteRequest {
            zone_ids: vec!["NONEXISTENT".to_string()],
            coverage_days: 7,
            rainfall_7d_mm: 0.0,
            aqi_level: 80.0,
            cyclone_in_forecast: false,
            is_monsoon_season: false,
        })
        .unwrap_err();
        assert!(err2.contains("unknown Chennai zone"));
    }

    #[test]
    fn reserve_health_covers_all_62_zones() {
        let health = build_global_reserve_health(&HashMap::new(), &HashSet::new(), 0.0);
        assert_eq!(health.cities.len(), 1);
        assert_eq!(health.cities[0].zones.len(), 62);
        assert!(health.coverage_ratio_percent > 100.0);
    }
}
