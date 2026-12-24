use std::collections::HashMap;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::Deserialize;
use tracing::{info, warn};

use crate::triggers::ZoneWeatherReading;
use crate::zones::{CHENNAI_ZONES, ChennaiZone};

#[derive(Debug, Clone)]
pub struct OpenMeteoClient {
    http: Client,
    weather_url: String,
    aqi_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum OneOrMany<T> {
    Many(Vec<T>),
    One(T),
}

impl<T> OneOrMany<T> {
    fn into_vec(self) -> Vec<T> {
        match self {
            Self::Many(v) => v,
            Self::One(item) => vec![item],
        }
    }
}

#[derive(Debug, Deserialize)]
struct WeatherLocationResponse {
    current: Option<WeatherCurrent>,
    hourly: Option<WeatherHourly>,
}

#[derive(Debug, Deserialize)]
struct WeatherCurrent {
    temperature_2m: Option<f64>,
    apparent_temperature: Option<f64>,
    relative_humidity_2m: Option<f64>,
    precipitation: Option<f64>,
    rain: Option<f64>,
    weather_code: Option<u16>,
}

#[derive(Debug, Deserialize)]
struct WeatherHourly {
    #[serde(default)]
    precipitation: Vec<Option<f64>>,
    #[serde(default)]
    apparent_temperature: Vec<Option<f64>>,
}

#[derive(Debug, Deserialize)]
struct AqiLocationResponse {
    current: Option<AqiCurrent>,
}

#[derive(Debug, Deserialize)]
struct AqiCurrent {
    us_aqi: Option<f64>,
    european_aqi: Option<f64>,
    pm2_5: Option<f64>,
}

impl OpenMeteoClient {
    pub fn new(weather_url: String, aqi_url: String) -> Result<Self, String> {
        let http = Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(5))
            .user_agent("RideSuraksha-Oracle/1.0 (https://github.com/SrivarsanK/RideSuraksha)")
            .build()
            .map_err(|e| format!("failed to build reqwest client: {e}"))?;
        Ok(Self {
            http,
            weather_url,
            aqi_url,
        })
    }

    /// Fetches live keyless weather + air-quality telemetry across all 62 Chennai zones
    /// using 2 batch requests per API (31 zones per batch to keep URLs compact).
    pub async fn fetch_all_chennai_zones(
        &self,
    ) -> Result<HashMap<String, ZoneWeatherReading>, String> {
        let mut combined = HashMap::with_capacity(CHENNAI_ZONES.len());
        let observed_at = Utc::now();

        for chunk in CHENNAI_ZONES.chunks(31) {
            let weather_batch = self.fetch_weather_batch(chunk).await?;
            let aqi_batch = match self.fetch_aqi_batch(chunk).await {
                Ok(batch) => Some(batch),
                Err(err) => {
                    warn!(error = %err, "Open-Meteo AQI batch unavailable; keeping weather telemetry");
                    None
                }
            };

            for (idx, zone) in chunk.iter().enumerate() {
                if let Some(w) = weather_batch.get(idx) {
                    let aqi = aqi_batch.as_ref().and_then(|list| list.get(idx));
                    let reading = combine_reading(w, aqi, observed_at);
                    combined.insert(zone.id.to_string(), reading);
                }
            }
        }

        if combined.is_empty() {
            return Err("Open-Meteo returned zero zone readings".to_string());
        }

        info!(
            zones = combined.len(),
            "Fetched live Open-Meteo telemetry across Chennai"
        );
        Ok(combined)
    }

    async fn fetch_weather_batch(
        &self,
        zones: &[ChennaiZone],
    ) -> Result<Vec<WeatherLocationResponse>, String> {
        let lats = join_coords(zones.iter().map(|z| z.lat));
        let lngs = join_coords(zones.iter().map(|z| z.lng));
        let url = format!(
            "{}?latitude={lats}&longitude={lngs}&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,rain,weather_code&hourly=precipitation,apparent_temperature&forecast_days=3&timezone=Asia%2FKolkata",
            self.weather_url
        );

        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("weather request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("weather API returned HTTP {}", resp.status()));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| format!("weather body read failed: {e}"))?;
        parse_weather_payload(&body)
    }

    async fn fetch_aqi_batch(
        &self,
        zones: &[ChennaiZone],
    ) -> Result<Vec<AqiLocationResponse>, String> {
        let lats = join_coords(zones.iter().map(|z| z.lat));
        let lngs = join_coords(zones.iter().map(|z| z.lng));
        let url = format!(
            "{}?latitude={lats}&longitude={lngs}&current=us_aqi,european_aqi,pm2_5&timezone=Asia%2FKolkata",
            self.aqi_url
        );

        let resp = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("AQI request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("AQI API returned HTTP {}", resp.status()));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| format!("AQI body read failed: {e}"))?;
        parse_aqi_payload(&body)
    }
}

fn join_coords<I: Iterator<Item = f64>>(iter: I) -> String {
    iter.map(|v| format!("{v:.4}"))
        .collect::<Vec<_>>()
        .join(",")
}

fn parse_weather_payload(raw: &str) -> Result<Vec<WeatherLocationResponse>, String> {
    serde_json::from_str::<OneOrMany<WeatherLocationResponse>>(raw)
        .map(OneOrMany::into_vec)
        .map_err(|e| format!("failed to parse Open-Meteo weather JSON: {e}"))
}

fn parse_aqi_payload(raw: &str) -> Result<Vec<AqiLocationResponse>, String> {
    serde_json::from_str::<OneOrMany<AqiLocationResponse>>(raw)
        .map(OneOrMany::into_vec)
        .map_err(|e| format!("failed to parse Open-Meteo AQI JSON: {e}"))
}

fn combine_reading(
    weather: &WeatherLocationResponse,
    aqi: Option<&AqiLocationResponse>,
    observed_at: chrono::DateTime<Utc>,
) -> ZoneWeatherReading {
    let cur = weather.current.as_ref();
    let temp = cur.and_then(|c| c.temperature_2m).unwrap_or(31.0);
    let apparent = cur
        .and_then(|c| c.apparent_temperature)
        .unwrap_or(temp + 3.0);
    let humidity = cur.and_then(|c| c.relative_humidity_2m).unwrap_or(70.0);
    let rain_now = cur
        .and_then(|c| c.rain.or(c.precipitation))
        .unwrap_or(0.0)
        .max(0.0);
    let weather_code = cur.and_then(|c| c.weather_code).unwrap_or(0);

    let (rain_3h, rain_24h, peak_72h_heat) = if let Some(hourly) = weather.hourly.as_ref() {
        let sum_3h: f64 = hourly
            .precipitation
            .iter()
            .take(3)
            .filter_map(|v| *v)
            .filter(|v| v.is_finite() && *v > 0.0)
            .sum();
        let sum_24h: f64 = hourly
            .precipitation
            .iter()
            .take(24)
            .filter_map(|v| *v)
            .filter(|v| v.is_finite() && *v > 0.0)
            .sum();
        let max_heat = hourly
            .apparent_temperature
            .iter()
            .take(72)
            .filter_map(|v| *v)
            .filter(|v| v.is_finite())
            .fold(apparent, f64::max);
        (sum_3h.max(rain_now), sum_24h.max(sum_3h), max_heat)
    } else {
        (rain_now, rain_now, apparent)
    };

    let aqi_cur = aqi.and_then(|a| a.current.as_ref());
    let us_aqi = aqi_cur
        .and_then(|a| a.us_aqi.or(a.european_aqi))
        .unwrap_or(0.0)
        .max(0.0);
    let pm2_5 = aqi_cur.and_then(|a| a.pm2_5).unwrap_or(0.0).max(0.0);

    ZoneWeatherReading {
        temperature_c: round2(temp),
        apparent_temp_c: round2(apparent),
        humidity_percent: round2(humidity),
        rainfall_1h_mm: round2(rain_now),
        rainfall_3h_mm: round2(rain_3h),
        rainfall_24h_forecast_mm: round2(rain_24h),
        peak_72h_apparent_temp_c: round2(peak_72h_heat),
        us_aqi: round2(us_aqi),
        pm2_5: round2(pm2_5),
        weather_code,
        data_source: "open-meteo-live".to_string(),
        observed_at,
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_meteo_batch_and_single_payloads() {
        let single_weather = r#"{
            "current": {
                "temperature_2m": 34.2,
                "apparent_temperature": 41.8,
                "relative_humidity_2m": 78.0,
                "precipitation": 12.5,
                "rain": 12.5,
                "weather_code": 65
            },
            "hourly": {
                "precipitation": [12.5, 21.0, 19.5, 5.0, null],
                "apparent_temperature": [41.8, 43.2, 46.1]
            }
        }"#;
        let single_aqi = r#"{
            "current": {
                "us_aqi": 148.0,
                "pm2_5": 54.3
            }
        }"#;

        let weather_vec = parse_weather_payload(single_weather).expect("parse weather");
        let aqi_vec = parse_aqi_payload(single_aqi).expect("parse aqi");
        assert_eq!(weather_vec.len(), 1);
        assert_eq!(aqi_vec.len(), 1);

        let combined = combine_reading(&weather_vec[0], aqi_vec.first(), Utc::now());
        assert_eq!(combined.temperature_c, 34.2);
        assert_eq!(combined.apparent_temp_c, 41.8);
        assert_eq!(combined.rainfall_3h_mm, 53.0);
        assert_eq!(combined.rainfall_24h_forecast_mm, 58.0);
        assert_eq!(combined.peak_72h_apparent_temp_c, 46.1);
        assert_eq!(combined.us_aqi, 148.0);
        assert_eq!(combined.data_source, "open-meteo-live");

        let batch_weather = format!("[{single_weather}, {single_weather}]");
        let parsed_batch = parse_weather_payload(&batch_weather).expect("parse batch");
        assert_eq!(parsed_batch.len(), 2);
    }
}
