use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::zones::ChennaiZone;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TriggerType {
    Rainfall,
    HeatIndex,
    Aqi,
    Flood,
    CivilDisruption,
}

impl TriggerType {
    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Rainfall => "Heavy Rainfall",
            Self::HeatIndex => "Extreme Heat Index",
            Self::Aqi => "Hazardous Air Quality",
            Self::Flood => "Coastal / Urban Flood",
            Self::CivilDisruption => "Civil Disruption",
        }
    }

    pub const fn threshold(self) -> f64 {
        match self {
            Self::Rainfall => 50.0,
            Self::HeatIndex => 45.0,
            Self::Aqi => 300.0,
            Self::Flood => 65.0,
            Self::CivilDisruption => 1.0,
        }
    }

    pub const fn watch_threshold(self) -> f64 {
        match self {
            Self::Rainfall => 35.0,
            Self::HeatIndex => 42.0,
            Self::Aqi => 200.0,
            Self::Flood => 45.0,
            Self::CivilDisruption => 0.5,
        }
    }

    pub const fn threshold_label(self) -> &'static str {
        match self {
            Self::Rainfall => "> 50 mm / 3hr",
            Self::HeatIndex => "> 45 °C feels-like",
            Self::Aqi => "US AQI > 300",
            Self::Flood => "> 65 mm / 24hr",
            Self::CivilDisruption => "Verified Sec 144 / Bandh",
        }
    }

    pub const fn unit(self) -> &'static str {
        match self {
            Self::Rainfall => "mm/3h",
            Self::HeatIndex => "°C",
            Self::Aqi => "AQI",
            Self::Flood => "mm/24h",
            Self::CivilDisruption => "index",
        }
    }

    pub const fn base_payout_inr(self) -> u32 {
        match self {
            Self::Rainfall => 800,
            Self::HeatIndex => 500,
            Self::Aqi => 600,
            Self::Flood => 800,
            Self::CivilDisruption => 700,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TriggerStatus {
    Normal,
    Watch,
    Triggered,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoneWeatherReading {
    pub temperature_c: f64,
    pub apparent_temp_c: f64,
    pub humidity_percent: f64,
    pub rainfall_1h_mm: f64,
    pub rainfall_3h_mm: f64,
    pub rainfall_24h_forecast_mm: f64,
    pub peak_72h_apparent_temp_c: f64,
    pub us_aqi: Option<f64>,
    pub pm2_5: Option<f64>,
    pub aqi_source: String,
    pub aqi_observed_at: Option<DateTime<Utc>>,
    pub weather_code: u16,
    pub data_source: String,
    pub observed_at: DateTime<Utc>,
}

impl ZoneWeatherReading {
    pub fn baseline_offline(now: DateTime<Utc>) -> Self {
        Self {
            temperature_c: 31.5,
            apparent_temp_c: 35.2,
            humidity_percent: 72.0,
            rainfall_1h_mm: 0.0,
            rainfall_3h_mm: 0.0,
            rainfall_24h_forecast_mm: 2.0,
            peak_72h_apparent_temp_c: 37.0,
            us_aqi: Some(78.0),
            pm2_5: Some(24.0),
            aqi_source: "offline-baseline".to_string(),
            aqi_observed_at: None,
            weather_code: 2,
            data_source: "offline-baseline".to_string(),
            observed_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParametricTriggerEvent {
    pub id: String,
    pub trigger_type: TriggerType,
    pub name: String,
    pub zone_id: String,
    pub zone_name: String,
    pub city: String,
    pub status: TriggerStatus,
    pub threshold_label: String,
    pub threshold_value: f64,
    pub actual_value: f64,
    pub unit: String,
    pub progress_percent: f64,
    pub payout_per_worker_inr: u32,
    pub affected_workers: u32,
    pub estimated_payout_lakhs: f64,
    pub data_source: String,
    pub is_simulated: bool,
    pub timestamp: DateTime<Utc>,
}

pub fn evaluate_metric(trigger_type: TriggerType, actual_value: f64) -> (TriggerStatus, f64, u32) {
    let threshold = trigger_type.threshold();
    let watch = trigger_type.watch_threshold();
    let safe_value = if actual_value.is_finite() && actual_value > 0.0 {
        actual_value
    } else {
        0.0
    };

    let progress = ((safe_value / threshold) * 100.0).clamp(0.0, 100.0);
    let rounded_progress = (progress * 10.0).round() / 10.0;

    if safe_value > threshold {
        (
            TriggerStatus::Triggered,
            rounded_progress,
            trigger_type.base_payout_inr(),
        )
    } else if safe_value >= watch {
        (TriggerStatus::Watch, rounded_progress, 0)
    } else {
        (TriggerStatus::Normal, rounded_progress, 0)
    }
}

pub fn evaluate_zone_reading(
    zone: &ChennaiZone,
    reading: &ZoneWeatherReading,
    is_simulated: bool,
) -> Vec<ParametricTriggerEvent> {
    // Require fresh AQI before generating new AQI triggers; stale-retained AQI is kept for display only.
    let fresh_aqi = if reading.aqi_source == "stale-retained" {
        None
    } else {
        reading.us_aqi
    };

    let metrics = [
        (TriggerType::Rainfall, Some(reading.rainfall_3h_mm)),
        (TriggerType::HeatIndex, Some(reading.apparent_temp_c)),
        (TriggerType::Aqi, fresh_aqi),
        (TriggerType::Flood, Some(reading.rainfall_24h_forecast_mm)),
    ];

    metrics
        .into_iter()
        .filter_map(|(trigger_type, actual_opt)| {
            let actual = actual_opt?;
            let (status, progress_percent, payout_per_worker_inr) =
                evaluate_metric(trigger_type, actual);
            if status == TriggerStatus::Normal {
                return None;
            }
            let affected_workers = if status == TriggerStatus::Triggered {
                zone.sandbox_active_policies
            } else {
                zone.sandbox_active_policies / 3
            };
            let estimated_payout_lakhs =
                ((affected_workers as f64 * payout_per_worker_inr as f64) / 100_000.0 * 100.0)
                    .round()
                    / 100.0;
            let data_source = if trigger_type == TriggerType::Aqi {
                reading.aqi_source.clone()
            } else {
                reading.data_source.clone()
            };

            Some(ParametricTriggerEvent {
                id: format!("TRG-{}", Uuid::new_v4().simple()),
                trigger_type,
                name: trigger_type.display_name().to_string(),
                zone_id: zone.id.to_string(),
                zone_name: zone.name.to_string(),
                city: zone.city.to_string(),
                status,
                threshold_label: trigger_type.threshold_label().to_string(),
                threshold_value: trigger_type.threshold(),
                actual_value: (actual * 100.0).round() / 100.0,
                unit: trigger_type.unit().to_string(),
                progress_percent,
                payout_per_worker_inr,
                affected_workers,
                estimated_payout_lakhs,
                data_source,
                is_simulated,
                timestamp: reading.observed_at,
            })
        })
        .collect()
}

pub fn build_simulated_event(
    zone: &ChennaiZone,
    trigger_type: TriggerType,
    magnitude: f64,
    now: DateTime<Utc>,
) -> ParametricTriggerEvent {
    let (status, progress_percent, payout_per_worker_inr) =
        evaluate_metric(trigger_type, magnitude);
    let affected_workers = match status {
        TriggerStatus::Triggered => zone.sandbox_active_policies,
        TriggerStatus::Watch => zone.sandbox_active_policies / 2,
        TriggerStatus::Normal => 0,
    };
    let estimated_payout_lakhs =
        ((affected_workers as f64 * payout_per_worker_inr as f64) / 100_000.0 * 100.0).round()
            / 100.0;

    ParametricTriggerEvent {
        id: format!("SIM-{}", Uuid::new_v4().simple()),
        trigger_type,
        name: trigger_type.display_name().to_string(),
        zone_id: zone.id.to_string(),
        zone_name: zone.name.to_string(),
        city: zone.city.to_string(),
        status,
        threshold_label: trigger_type.threshold_label().to_string(),
        threshold_value: trigger_type.threshold(),
        actual_value: (magnitude * 100.0).round() / 100.0,
        unit: trigger_type.unit().to_string(),
        progress_percent,
        payout_per_worker_inr,
        affected_workers,
        estimated_payout_lakhs,
        data_source: "irdai-sandbox-simulation".to_string(),
        is_simulated: true,
        timestamp: now,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zones::find_zone;

    #[test]
    fn rainfall_threshold_boundaries() {
        assert_eq!(
            evaluate_metric(TriggerType::Rainfall, 34.9),
            (TriggerStatus::Normal, 69.8, 0)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Rainfall, 35.0),
            (TriggerStatus::Watch, 70.0, 0)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Rainfall, 50.0),
            (TriggerStatus::Watch, 100.0, 0)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Rainfall, 50.1),
            (TriggerStatus::Triggered, 100.0, 800)
        );
    }

    #[test]
    fn heat_and_aqi_thresholds() {
        assert_eq!(
            evaluate_metric(TriggerType::HeatIndex, 46.2),
            (TriggerStatus::Triggered, 100.0, 500)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Aqi, 315.0),
            (TriggerStatus::Triggered, 100.0, 600)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Aqi, 210.0),
            (TriggerStatus::Watch, 70.0, 0)
        );
        assert_eq!(
            evaluate_metric(TriggerType::Rainfall, f64::NAN),
            (TriggerStatus::Normal, 0.0, 0)
        );
    }

    #[test]
    fn evaluate_zone_reading_emits_only_watch_and_triggered() {
        let zone = find_zone("CH-RED-01").expect("zone exists");
        let reading = ZoneWeatherReading {
            temperature_c: 39.0,
            apparent_temp_c: 46.5,
            humidity_percent: 82.0,
            rainfall_1h_mm: 22.0,
            rainfall_3h_mm: 58.0,
            rainfall_24h_forecast_mm: 72.0,
            peak_72h_apparent_temp_c: 47.0,
            us_aqi: Some(120.0),
            pm2_5: Some(42.0),
            aqi_source: "open-meteo-live".to_string(),
            aqi_observed_at: Some(Utc::now()),
            weather_code: 95,
            data_source: "open-meteo-live".to_string(),
            observed_at: Utc::now(),
        };

        let events = evaluate_zone_reading(zone, &reading, false);
        assert_eq!(events.len(), 3);
        assert!(events.iter().all(|e| !e.is_simulated));
        assert!(
            events
                .iter()
                .any(|e| e.trigger_type == TriggerType::Rainfall && e.payout_per_worker_inr == 800)
        );
        assert!(events.iter().any(|e| e.trigger_type == TriggerType::HeatIndex && e.payout_per_worker_inr == 500));
        assert!(
            events
                .iter()
                .any(|e| e.trigger_type == TriggerType::Flood && e.payout_per_worker_inr == 800)
        );
    }

    #[test]
    fn stale_retained_aqi_does_not_fire_new_triggers() {
        let zone = find_zone("CH-RED-01").expect("zone exists");
        let reading = ZoneWeatherReading {
            temperature_c: 30.0,
            apparent_temp_c: 33.0,
            humidity_percent: 65.0,
            rainfall_1h_mm: 0.0,
            rainfall_3h_mm: 0.0,
            rainfall_24h_forecast_mm: 0.0,
            peak_72h_apparent_temp_c: 34.0,
            us_aqi: Some(360.0),
            pm2_5: Some(210.0),
            aqi_source: "stale-retained".to_string(),
            aqi_observed_at: Some(Utc::now()),
            weather_code: 1,
            data_source: "open-meteo-live".to_string(),
            observed_at: Utc::now(),
        };

        let events = evaluate_zone_reading(zone, &reading, false);
        assert!(events.is_empty());
    }
}
