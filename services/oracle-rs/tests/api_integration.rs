#![forbid(unsafe_code)]

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use http_body_util::BodyExt as _;
use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
use rsa::pkcs8::EncodePrivateKey as _;
use rsa::traits::PublicKeyParts as _;
use rsa::{RsaPrivateKey, RsaPublicKey};
use serde::Serialize;
use serde_json::{Value, json};
use tower::ServiceExt as _;

use ridesuraksha_oracle::auth::{ClerkJwtVerifier, JwkKey, JwksDocument};
use ridesuraksha_oracle::config::AppConfig;
use ridesuraksha_oracle::routes::build_router;
use ridesuraksha_oracle::state::AppState;

struct TestRsaSigner {
    kid: String,
    encoding_key: EncodingKey,
    jwks: JwksDocument,
}

impl TestRsaSigner {
    fn generate() -> Self {
        let mut rng = rsa::rand_core::OsRng;
        let private = RsaPrivateKey::new(&mut rng, 2048).expect("generate 2048-bit test RSA key");
        let public = RsaPublicKey::from(&private);
        let pem = private
            .to_pkcs8_pem(rsa::pkcs8::LineEnding::LF)
            .expect("encode pkcs8 pem");
        let encoding_key = EncodingKey::from_rsa_pem(pem.as_bytes()).expect("valid encoding key");

        let n = URL_SAFE_NO_PAD.encode(public.n().to_bytes_be());
        let e = URL_SAFE_NO_PAD.encode(public.e().to_bytes_be());
        let kid = "test-clerk-kid-1".to_string();

        let jwks = JwksDocument {
            keys: vec![JwkKey {
                kid: Some(kid.clone()),
                kty: "RSA".to_string(),
                n: Some(n),
                e: Some(e),
            }],
        };

        Self {
            kid,
            encoding_key,
            jwks,
        }
    }

    fn sign(&self, sub: &str, role: Option<&str>, exp_offset_secs: i64) -> String {
        #[derive(Serialize)]
        struct Claims<'a> {
            sub: &'a str,
            iss: &'a str,
            exp: usize,
            nbf: usize,
            public_metadata: Value,
        }

        let now = Utc::now().timestamp();
        let exp = (now + exp_offset_secs).max(0) as usize;
        let nbf = (now - 10).max(0) as usize;
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.kid.clone());

        let claims = Claims {
            sub,
            iss: "https://clerk.ridesuraksha.test",
            exp,
            nbf,
            public_metadata: match role {
                Some(r) => json!({ "role": r }),
                None => json!({}),
            },
        };

        encode(&header, &claims, &self.encoding_key).expect("sign test RS256 token")
    }
}

fn build_test_app(signer: Option<&TestRsaSigner>, rate_limit_read_rpm: u32) -> axum::Router {
    let mut cfg = AppConfig::for_testing();
    cfg.rate_limit_read_rpm = rate_limit_read_rpm;
    let verifier = match signer {
        Some(s) => ClerkJwtVerifier::from_static_jwks(
            &s.jwks,
            Some("https://clerk.ridesuraksha.test".to_string()),
            None,
        )
        .expect("static jwks"),
        None => ClerkJwtVerifier::new(None, None, None).expect("empty verifier"),
    };
    let state = AppState::new(cfg, verifier).expect("state");
    build_router(state)
}

async fn response_json(resp: axum::response::Response) -> Value {
    let bytes = resp
        .into_body()
        .collect()
        .await
        .expect("collect body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("valid json body")
}

#[tokio::test]
async fn public_endpoints_serve_62_zones_and_security_headers() {
    let app = build_test_app(None, 120);

    let health_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");

    assert_eq!(health_resp.status(), StatusCode::OK);
    assert_eq!(
        health_resp
            .headers()
            .get("x-content-type-options")
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(
        health_resp
            .headers()
            .get("x-frame-options")
            .and_then(|v| v.to_str().ok()),
        Some("DENY")
    );
    let health = response_json(health_resp).await;
    assert_eq!(health["zones_loaded"], 62);
    assert_eq!(health["sandbox_mode"], true);

    let zones_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/zones")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(zones_resp.status(), StatusCode::OK);
    let zones = response_json(zones_resp).await;
    assert_eq!(zones["total"], 62);
    assert_eq!(zones["tier_counts"]["red"], 18);
    assert_eq!(zones["tier_counts"]["orange"], 28);
    assert_eq!(zones["tier_counts"]["green"], 16);

    let red_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/zones?tier=red")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(red_resp.status(), StatusCode::OK);
    let red = response_json(red_resp).await;
    assert_eq!(red["total"], 18);

    let quote_resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/pricing/quote")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "zone_ids": ["CH-RED-01", "CH-ORG-01"],
                        "coverage_days": 7,
                        "rainfall_7d_mm": 60.0,
                        "aqi_level": 140.0
                    })
                    .to_string(),
                ))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(quote_resp.status(), StatusCode::OK);
    let quote = response_json(quote_resp).await;
    assert_eq!(quote["sandbox_only"], true);
    assert_eq!(quote["risk_tier"], "RED");
}

#[tokio::test]
async fn protected_mutations_reject_unauthenticated_mock_expired_and_worker_tokens() {
    let signer = TestRsaSigner::generate();
    let app = build_test_app(Some(&signer), 120);

    let sim_body = json!({
        "zone_id": "CH-RED-01",
        "trigger_type": "RAINFALL",
        "magnitude": 62.5
    })
    .to_string();

    // 1. Missing Authorization -> 401
    let r_missing = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/simulation/trigger")
                .header("content-type", "application/json")
                .body(Body::from(sim_body.clone()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_missing.status(), StatusCode::UNAUTHORIZED);

    // 2. Legacy mock token -> 401
    let r_mock = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/simulation/trigger")
                .header("content-type", "application/json")
                .header("authorization", "Bearer mock-insurer-token-12345")
                .body(Body::from(sim_body.clone()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_mock.status(), StatusCode::UNAUTHORIZED);

    // 3. Expired RS256 token -> 401
    let expired_jwt = signer.sign("user_insurer_1", Some("INSURER"), -300);
    let r_expired = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/simulation/trigger")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {expired_jwt}"))
                .body(Body::from(sim_body.clone()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_expired.status(), StatusCode::UNAUTHORIZED);

    // 4. Valid RS256 token with WORKER role -> 403 Forbidden
    let worker_jwt = signer.sign("user_worker_9", Some("WORKER"), 600);
    let r_worker = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/simulation/trigger")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {worker_jwt}"))
                .body(Body::from(sim_body.clone()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_worker.status(), StatusCode::FORBIDDEN);

    // 5. Valid RS256 token with INSURER role -> 201 Created
    let insurer_jwt = signer.sign("user_insurer_1", Some("INSURER"), 600);
    let r_insurer = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/simulation/trigger")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {insurer_jwt}"))
                .body(Body::from(sim_body))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_insurer.status(), StatusCode::CREATED);
    let sim = response_json(r_insurer).await;
    assert_eq!(sim["event"]["is_simulated"], true);
    assert_eq!(sim["event"]["status"], "TRIGGERED");
    assert_eq!(sim["event"]["payout_per_worker_inr"], 800);

    // 6. Verify audit log records insurer action
    let r_audit = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/audit")
                .header("authorization", format!("Bearer {insurer_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_audit.status(), StatusCode::OK);
    let audit = response_json(r_audit).await;
    assert!(audit.as_array().is_some_and(|arr| !arr.is_empty()));
}

#[tokio::test]
async fn idempotent_sandbox_payouts_and_zone_circuit_breakers() {
    let signer = TestRsaSigner::generate();
    let app = build_test_app(Some(&signer), 120);
    let admin_jwt = signer.sign("user_admin_1", Some("ADMIN"), 600);

    let payout_payload = json!({
        "idempotency_key": "SBX-KEY-2026-0001",
        "worker_token": "wkr_sha256_anon_991",
        "zone_id": "CH-RED-01",
        "trigger_type": "RAINFALL",
        "amount_inr": 800
    });

    // First call -> 201 Created
    let r1 = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/sandbox/payouts")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::from(payout_payload.to_string()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r1.status(), StatusCode::CREATED);
    let b1 = response_json(r1).await;
    assert_eq!(b1["idempotent_replay"], false);

    // Replay with identical key + payload -> 200 OK, idempotent_replay: true
    let r2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/sandbox/payouts")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::from(payout_payload.to_string()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r2.status(), StatusCode::OK);
    let b2 = response_json(r2).await;
    assert_eq!(b2["idempotent_replay"], true);
    assert_eq!(b2["record"]["id"], b1["record"]["id"]);

    // Conflicting payload with same key -> 409 Conflict
    let mut bad_payload = payout_payload;
    bad_payload["amount_inr"] = json!(500);
    let r3 = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/sandbox/payouts")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::from(bad_payload.to_string()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r3.status(), StatusCode::CONFLICT);

    // Zone pause & resume
    let r_pause = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/zones/CH-RED-01/pause")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_pause.status(), StatusCode::OK);
    assert_eq!(response_json(r_pause).await["issuances_paused"], true);

    let r_resume = app
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/zones/CH-RED-01/resume")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_resume.status(), StatusCode::OK);
    assert_eq!(response_json(r_resume).await["issuances_paused"], false);
}

#[tokio::test]
async fn rate_limiting_returns_429_with_retry_after() {
    let app = build_test_app(None, 2);

    for _ in 0..2 {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/zones")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(resp.status(), StatusCode::OK);
    }

    let blocked = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/zones")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(blocked.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(blocked.headers().contains_key("retry-after"));
}
