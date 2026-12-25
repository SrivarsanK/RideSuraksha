use serde::{Deserialize, Serialize};

use crate::zones::haversine_km;

#[derive(Debug, Clone, Deserialize)]
pub struct FraudTelemetryInput {
    #[serde(default)]
    pub gyroscope_variance: f64,
    #[serde(default)]
    pub ip_to_gps_distance_km: Option<f64>,
    #[serde(default)]
    pub gps_lat: Option<f64>,
    #[serde(default)]
    pub gps_lng: Option<f64>,
    #[serde(default)]
    pub ip_lat: Option<f64>,
    #[serde(default)]
    pub ip_lng: Option<f64>,
    #[serde(default)]
    pub html5_accuracy_meters: f64,
    #[serde(default)]
    pub device_claim_count_24h: u32,
    /// Only honored when the caller is authenticated as INSURER/ADMIN in sandbox tests.
    #[serde(default)]
    pub desktop_test: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum FraudOutcome {
    Approved,
    ManualAudit,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FraudEvaluation {
    pub http_status: u16,
    pub outcome: FraudOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_code: Option<&'static str>,
    pub reason: &'static str,
    pub fraud_score: f64,
    pub computed_ip_gps_distance_km: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlaggedClaimItem {
    pub id: String,
    #[serde(rename = "type")]
    pub alert_type: String,
    pub description: String,
    pub city: String,
    pub zone: String,
    #[serde(rename = "fraudScore")]
    pub fraud_score: f64,
    #[serde(rename = "claimAmountInr")]
    pub claim_amount_inr: u32,
    pub status: String,
    #[serde(rename = "autoAction")]
    pub auto_action: String,
}

/// Deterministic anti-spoofing rule evaluator with exact parity to legacy `fraud_rules.py`:
/// - `ERR_01`: `gyroscope_variance == 0.0` -> 403 REJECTED ("Emulator detected")
/// - `ERR_02`: `ip_to_gps_distance_km > 100.0` -> 403 REJECTED ("VPN or proxy detected")
/// - `ERR_03`: `device_claim_count_24h > 2` -> 403 REJECTED ("Device farm detected")
/// - `ERR_04`: `html5_accuracy_meters > 1500.0` -> 202 MANUAL_AUDIT
/// - Otherwise -> 200 APPROVED
pub fn evaluate_fraud(input: &FraudTelemetryInput, allow_desktop_bypass: bool) -> FraudEvaluation {
    let distance_km = match (
        input.ip_to_gps_distance_km,
        input.gps_lat,
        input.gps_lng,
        input.ip_lat,
        input.ip_lng,
    ) {
        (Some(d), _, _, _, _) if d.is_finite() && d >= 0.0 => d,
        (_, Some(glat), Some(glng), Some(ilat), Some(ilng)) => haversine_km(glat, glng, ilat, ilng),
        _ => 0.0,
    };

    let is_desktop_test = allow_desktop_bypass && input.desktop_test;

    if !is_desktop_test && input.gyroscope_variance == 0.0 {
        return FraudEvaluation {
            http_status: 403,
            outcome: FraudOutcome::Rejected,
            rule_code: Some("ERR_01"),
            reason: "Emulator detected",
            fraud_score: 0.95,
            computed_ip_gps_distance_km: round2(distance_km),
        };
    }

    if !is_desktop_test && distance_km > 100.0 {
        return FraudEvaluation {
            http_status: 403,
            outcome: FraudOutcome::Rejected,
            rule_code: Some("ERR_02"),
            reason: "VPN or proxy detected",
            fraud_score: 0.90,
            computed_ip_gps_distance_km: round2(distance_km),
        };
    }

    if !is_desktop_test && input.device_claim_count_24h > 2 {
        return FraudEvaluation {
            http_status: 403,
            outcome: FraudOutcome::Rejected,
            rule_code: Some("ERR_03"),
            reason: "Device farm detected",
            fraud_score: 0.92,
            computed_ip_gps_distance_km: round2(distance_km),
        };
    }

    if !is_desktop_test && input.html5_accuracy_meters > 1500.0 {
        return FraudEvaluation {
            http_status: 202,
            outcome: FraudOutcome::ManualAudit,
            rule_code: Some("ERR_04"),
            reason: "Location unverified. Submit photo proof.",
            fraud_score: 0.62,
            computed_ip_gps_distance_km: round2(distance_km),
        };
    }

    let low_risk_score = ((distance_km / 100.0) * 0.15
        + (input.html5_accuracy_meters.clamp(0.0, 1500.0) / 1500.0) * 0.12)
        .clamp(0.04, 0.28);

    FraudEvaluation {
        http_status: 200,
        outcome: FraudOutcome::Approved,
        rule_code: None,
        reason: "Payout initiated.",
        fraud_score: round2(low_risk_score),
        computed_ip_gps_distance_km: round2(distance_km),
    }
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

pub fn initial_sandbox_fraud_queue() -> Vec<FlaggedClaimItem> {
    vec![
        FlaggedClaimItem {
            id: "SANDBOX-FRD-001".to_string(),
            alert_type: "GPS_SPOOF".to_string(),
            description: "ERR_02: IP geolocation delta 142.4 km from Velachery GPS coordinates during rainfall simulation.".to_string(),
            city: "Chennai".to_string(),
            zone: "Velachery".to_string(),
            fraud_score: 0.90,
            claim_amount_inr: 800,
            status: "PENDING_REVIEW".to_string(),
            auto_action: "Auto-rejected by ERR_02; awaiting insurer sandbox audit".to_string(),
        },
        FlaggedClaimItem {
            id: "SANDBOX-FRD-002".to_string(),
            alert_type: "CLUSTER".to_string(),
            description: "ERR_03: 4 claims from single device fingerprint within 24h in Sholinganallur corridor.".to_string(),
            city: "Chennai".to_string(),
            zone: "Sholinganallur".to_string(),
            fraud_score: 0.92,
            claim_amount_inr: 800,
            status: "PENDING_REVIEW".to_string(),
            auto_action: "Flagged as device cluster; payout frozen".to_string(),
        },
        FlaggedClaimItem {
            id: "SANDBOX-FRD-003".to_string(),
            alert_type: "ANOMALY".to_string(),
            description: "ERR_04: HTML5 GPS accuracy radius 2150m exceeds 1500m threshold in Guindy.".to_string(),
            city: "Chennai".to_string(),
            zone: "Guindy".to_string(),
            fraud_score: 0.62,
            claim_amount_inr: 500,
            status: "PENDING_REVIEW".to_string(),
            auto_action: "Routed to MANUAL_AUDIT queue".to_string(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_parity_with_python_fraud_rules() {
        // CASE 0: ERR_01 Emulator detected
        let c0 = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.0,
                ip_to_gps_distance_km: Some(10.0),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 20.0,
                device_claim_count_24h: 1,
                desktop_test: false,
            },
            true,
        );
        assert_eq!(c0.http_status, 403);
        assert_eq!(c0.rule_code, Some("ERR_01"));
        assert_eq!(c0.reason, "Emulator detected");
        assert_eq!(c0.outcome, FraudOutcome::Rejected);

        // CASE 1: ERR_02 VPN or proxy detected
        let c1 = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.5,
                ip_to_gps_distance_km: Some(150.5),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 20.0,
                device_claim_count_24h: 1,
                desktop_test: false,
            },
            true,
        );
        assert_eq!(c1.http_status, 403);
        assert_eq!(c1.rule_code, Some("ERR_02"));
        assert_eq!(c1.reason, "VPN or proxy detected");

        // CASE 2: ERR_03 Device farm detected
        let c2 = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.5,
                ip_to_gps_distance_km: Some(10.0),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 20.0,
                device_claim_count_24h: 3,
                desktop_test: false,
            },
            true,
        );
        assert_eq!(c2.http_status, 403);
        assert_eq!(c2.rule_code, Some("ERR_03"));
        assert_eq!(c2.reason, "Device farm detected");

        // CASE 3: ERR_04 Manual audit
        let c3 = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.5,
                ip_to_gps_distance_km: Some(10.0),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 1600.0,
                device_claim_count_24h: 2,
                desktop_test: false,
            },
            true,
        );
        assert_eq!(c3.http_status, 202);
        assert_eq!(c3.rule_code, Some("ERR_04"));
        assert_eq!(c3.outcome, FraudOutcome::ManualAudit);

        // CASE 4: Exact boundary APPROVED (distance=100, accuracy=1500, claims=2)
        let c4 = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.5,
                ip_to_gps_distance_km: Some(100.0),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 1500.0,
                device_claim_count_24h: 2,
                desktop_test: false,
            },
            true,
        );
        assert_eq!(c4.http_status, 200);
        assert_eq!(c4.outcome, FraudOutcome::Approved);

        // CASE 5: desktop_test bypass rejected when caller is unauthenticated
        let c5_public = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.0,
                ip_to_gps_distance_km: Some(999.0),
                gps_lat: None,
                gps_lng: None,
                ip_lat: None,
                ip_lng: None,
                html5_accuracy_meters: 5000.0,
                device_claim_count_24h: 10,
                desktop_test: true,
            },
            false,
        );
        assert_eq!(c5_public.http_status, 403);
        assert_eq!(c5_public.rule_code, Some("ERR_01"));
    }

    #[test]
    fn computes_haversine_when_coordinates_supplied() {
        let eval = evaluate_fraud(
            &FraudTelemetryInput {
                gyroscope_variance: 0.4,
                ip_to_gps_distance_km: None,
                gps_lat: Some(13.0827),
                gps_lng: Some(80.2115),
                ip_lat: Some(19.0760),
                ip_lng: Some(72.8777),
                html5_accuracy_meters: 25.0,
                device_claim_count_24h: 1,
                desktop_test: false,
            },
            false,
        );
        assert_eq!(eval.http_status, 403);
        assert_eq!(eval.rule_code, Some("ERR_02"));
        assert!(eval.computed_ip_gps_distance_km > 1000.0);
    }
}
