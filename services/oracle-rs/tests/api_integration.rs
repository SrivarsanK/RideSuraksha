#![forbid(unsafe_code)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use axum::routing::get;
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
use tokio::net::TcpListener;
use tower::ServiceExt as _;
use uuid::Uuid;

use ridesuraksha_oracle::auth::{ClerkJwtVerifier, JwkKey, JwksDocument};
use ridesuraksha_oracle::config::AppConfig;
use ridesuraksha_oracle::routes::build_router;
use ridesuraksha_oracle::state::AppState;
use ridesuraksha_oracle::triggers::ZoneWeatherReading;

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

    fn sign_v2_org_role(&self, sub: &str, org_id: &str, org_rol: &str) -> String {
        #[derive(Serialize)]
        struct ClaimsV2<'a> {
            sub: &'a str,
            iss: &'a str,
            exp: usize,
            nbf: usize,
            o: Value,
        }

        let now = Utc::now().timestamp();
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(self.kid.clone());

        let claims = ClaimsV2 {
            sub,
            iss: "https://clerk.ridesuraksha.test",
            exp: (now + 600) as usize,
            nbf: (now - 10) as usize,
            o: json!({ "id": org_id, "rol": org_rol }),
        };

        encode(&header, &claims, &self.encoding_key).expect("sign v2 test RS256 token")
    }

    fn sign_with_kid(&self, sub: &str, kid: &str) -> String {
        #[derive(Serialize)]
        struct Claims<'a> {
            sub: &'a str,
            iss: &'a str,
            exp: usize,
            nbf: usize,
            role: &'a str,
        }

        let now = Utc::now().timestamp();
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some(kid.to_string());

        let claims = Claims {
            sub,
            iss: "https://clerk.ridesuraksha.test",
            exp: (now + 600) as usize,
            nbf: (now - 10) as usize,
            role: "INSURER",
        };

        encode(&header, &claims, &self.encoding_key).expect("sign custom kid token")
    }
}

fn build_test_state(
    signer: Option<&TestRsaSigner>,
    rate_limit_read_rpm: u32,
    state_dir: Option<PathBuf>,
) -> AppState {
    let mut cfg = AppConfig::for_testing();
    cfg.rate_limit_read_rpm = rate_limit_read_rpm;
    cfg.state_dir = state_dir;
    let verifier = match signer {
        Some(s) => ClerkJwtVerifier::from_static_jwks(
            &s.jwks,
            Some("https://clerk.ridesuraksha.test".to_string()),
            None,
            vec!["org_approved".to_string()],
        )
        .expect("static jwks"),
        None => ClerkJwtVerifier::new(None, None, None, Vec::new()).expect("empty verifier"),
    };
    AppState::new(cfg, verifier).expect("state")
}

fn build_test_app(signer: Option<&TestRsaSigner>, rate_limit_read_rpm: u32) -> axum::Router {
    build_router(build_test_state(signer, rate_limit_read_rpm, None))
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

#[tokio::test]
async fn durable_ledger_persists_payouts_audit_and_ops_across_restarts_with_full_idempotency() {
    let signer = TestRsaSigner::generate();
    let admin_jwt = signer.sign("user_admin_durable", Some("ADMIN"), 600);
    let temp_dir = std::env::temp_dir().join(format!("ridesuraksha-test-{}", Uuid::new_v4()));

    let payout_payload = json!({
        "idempotency_key": "SBX-DURABLE-2026-0001",
        "worker_token": "wkr_sha256_durable_01",
        "zone_id": "CH-RED-01",
        "trigger_type": "RAINFALL",
        "amount_inr": 800
    });

    let original_id: String;
    {
        let state1 = build_test_state(Some(&signer), 200, Some(temp_dir.clone()));
        let app1 = build_router(state1.clone());

        // Commit sandbox payout
        let r_pay = app1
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
        assert_eq!(r_pay.status(), StatusCode::CREATED);
        let b_pay = response_json(r_pay).await;
        original_id = b_pay["record"]["id"].as_str().expect("id").to_string();

        // Pause CH-RED-01 and resolve SANDBOX-FRD-001
        let r_pause = app1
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

        let r_fraud = app1
            .oneshot(
                Request::builder()
                    .method(Method::PATCH)
                    .uri("/api/v1/fraud/SANDBOX-FRD-001/resolve")
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {admin_jwt}"))
                    .body(Body::from(json!({ "decision": "APPROVED" }).to_string()))
                    .expect("req"),
            )
            .await
            .expect("resp");
        assert_eq!(r_fraud.status(), StatusCode::OK);

        // Append >500 audit entries to confirm zero eviction on disk
        for idx in 0..510 {
            state1
                .record_audit(
                    "BULK_AUDIT_TEST",
                    "user_admin_durable",
                    None,
                    format!("entry {idx}"),
                )
                .expect("persist audit");
        }
    }

    // Restart with a brand-new AppState pointing at the same durable state directory
    let state2 = build_test_state(Some(&signer), 200, Some(temp_dir.clone()));
    let app2 = build_router(state2);

    // 1. Replay identical payout after restart recovers original receipt ID
    let r_replay = app2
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
    assert_eq!(r_replay.status(), StatusCode::OK);
    let b_replay = response_json(r_replay).await;
    assert_eq!(b_replay["idempotent_replay"], true);
    assert_eq!(b_replay["record"]["id"], original_id);

    // 2. Same worker + amount but different zone_id -> 409 Conflict
    let mut diff_zone = payout_payload.clone();
    diff_zone["zone_id"] = json!("CH-ORG-01");
    let r_diff_zone = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/sandbox/payouts")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::from(diff_zone.to_string()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_diff_zone.status(), StatusCode::CONFLICT);

    // 3. Same worker + amount + zone_id but different trigger_type -> 409 Conflict
    let mut diff_trigger = payout_payload;
    diff_trigger["trigger_type"] = json!("FLOOD");
    let r_diff_trigger = app2
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/sandbox/payouts")
                .header("content-type", "application/json")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::from(diff_trigger.to_string()))
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_diff_trigger.status(), StatusCode::CONFLICT);

    // 4. Paused zone persisted across restart
    let r_zone = app2
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/zones/CH-RED-01")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(response_json(r_zone).await["issuances_paused"], true);

    // 5. Fraud resolution persisted across restart
    let r_queue = app2
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/fraud/queue")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    let queue_json = response_json(r_queue).await;
    let first_item = queue_json
        .as_array()
        .expect("array")
        .iter()
        .find(|item| item["id"] == "SANDBOX-FRD-001")
        .expect("item");
    assert_eq!(first_item["status"], "APPROVED");

    // 6. Audit trail retained >500 entries with zero eviction across restart
    let r_audit = app2
        .oneshot(
            Request::builder()
                .uri("/api/v1/audit?limit=600")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    let audit_arr = response_json(r_audit).await;
    let entries = audit_arr.as_array().expect("audit array");
    assert!(entries.len() >= 513);
    assert!(
        entries
            .iter()
            .any(|e| e["action"] == "SANDBOX_PAYOUT_CREATED")
    );

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[tokio::test]
async fn remote_auth_requires_issuer_supports_v2_org_role_and_throttles_unknown_kid() {
    // 1. Remote verifier without CLERK_ISSUER must fail closed (is_configured == false)
    let missing_issuer = ClerkJwtVerifier::new(
        Some("https://example.invalid/.well-known/jwks.json".to_string()),
        None,
        None,
        Vec::new(),
    )
    .expect("construct verifier");
    assert!(!missing_issuer.is_configured());
    assert!(missing_issuer.verify_token("not-even-used").await.is_err());

    // 2. Clerk v2 `o.rol` claim authorizes ONLY when `o.id` is in CLERK_ALLOWED_ORG_IDS
    let signer = TestRsaSigner::generate();
    let app = build_test_app(Some(&signer), 120);

    let untrusted_org_token =
        signer.sign_v2_org_role("user_other_org", "org_untrusted", "org:admin");
    let r_untrusted = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/audit")
                .header("authorization", format!("Bearer {untrusted_org_token}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_untrusted.status(), StatusCode::FORBIDDEN);

    let approved_org_token =
        signer.sign_v2_org_role("user_v2_org_admin", "org_approved", "org:insurer");
    let r_v2 = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/audit")
                .header("authorization", format!("Bearer {approved_org_token}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_v2.status(), StatusCode::OK);

    // 3. Unknown kid triggers at most ONE remote JWKS refresh within cooldown window
    let hits = Arc::new(AtomicUsize::new(0));
    let jwks_payload = serde_json::to_string(&json!({
        "keys": signer.jwks.keys.iter().map(|k| json!({
            "kid": k.kid, "kty": k.kty, "n": k.n, "e": k.e
        })).collect::<Vec<_>>()
    }))
    .expect("serialize jwks");

    let hits_clone = hits.clone();
    let jwks_app = axum::Router::new().route(
        "/jwks.json",
        get(move || {
            let hits = hits_clone.clone();
            let body = jwks_payload.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                (
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    body,
                )
            }
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let jwks_server = tokio::spawn(async move {
        let _ = axum::serve(listener, jwks_app).await;
    });

    let remote_verifier = ClerkJwtVerifier::new(
        Some(format!("http://{addr}/jwks.json")),
        Some("https://clerk.ridesuraksha.test".to_string()),
        None,
        Vec::new(),
    )
    .expect("remote verifier");
    assert!(remote_verifier.is_configured());

    let forged_unknown_kid = signer.sign_with_kid("user_1", "unknown-kid-999");
    for _ in 0..5 {
        let res = remote_verifier.verify_token(&forged_unknown_kid).await;
        assert!(res.is_err());
    }
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    // Valid kid already in cache still verifies with zero extra JWKS hits
    let valid_token = signer.sign("user_insurer_ok", Some("INSURER"), 600);
    let verified = remote_verifier
        .verify_token(&valid_token)
        .await
        .expect("cached valid key verifies");
    assert_eq!(verified.user_id, "user_insurer_ok");
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    jwks_server.abort();
}

#[tokio::test]
async fn forecasts_cover_all_62_zones_and_trigger_gauges_reflect_current_readings_only() {
    let signer = TestRsaSigner::generate();
    let admin_jwt = signer.sign("user_admin_gauge", Some("ADMIN"), 600);
    let state = build_test_state(Some(&signer), 120, None);

    // Inject ONE breached rainfall zone and clear AQI across all zones to test unavailable AQI
    {
        let mut store = state.store.write().await;
        let now = Utc::now();
        for reading in store.readings.values_mut() {
            reading.us_aqi = None;
            reading.pm2_5 = None;
            reading.aqi_source = "unavailable".to_string();
        }
        let mut heavy = ZoneWeatherReading::baseline_offline(now);
        heavy.rainfall_3h_mm = 62.0;
        heavy.us_aqi = None;
        heavy.pm2_5 = None;
        heavy.aqi_source = "unavailable".to_string();
        heavy.data_source = "open-meteo-live".to_string();
        store.readings.insert("CH-RED-01".to_string(), heavy);
        store.oracle_source = "open-meteo-live".to_string();
    }

    let app = build_router(state);

    // Fire 2 sandbox simulations — these must NOT inflate current-reading gauges
    for _ in 0..2 {
        let _ = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/v1/simulation/trigger")
                    .header("content-type", "application/json")
                    .header("authorization", format!("Bearer {admin_jwt}"))
                    .body(Body::from(
                        json!({
                            "zone_id": "CH-RED-02",
                            "trigger_type": "RAINFALL",
                            "magnitude": 80.0
                        })
                        .to_string(),
                    ))
                    .expect("req"),
            )
            .await
            .expect("resp");
    }

    let trig_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/triggers")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    let trig = response_json(trig_resp).await;
    let gauges = trig["summary_gauges"].as_array().expect("gauges");
    let rain_gauge = gauges
        .iter()
        .find(|g| g["id"] == "TRIGGER_RAINFALL")
        .expect("rain gauge");
    // Only CH-RED-01 is actually breached in current readings (simulations on CH-RED-02 excluded)
    let expected_policies = ridesuraksha_oracle::zones::find_zone("CH-RED-01")
        .expect("zone")
        .sandbox_active_policies;
    assert_eq!(rain_gauge["affectedWorkers"], expected_policies);

    let aqi_gauge = gauges
        .iter()
        .find(|g| g["id"] == "TRIGGER_AQI")
        .expect("aqi gauge");
    assert_eq!(aqi_gauge["currentValue"], "Unavailable");
    assert_eq!(aqi_gauge["dataSource"], "unavailable");

    // Forecast returns all 62 Chennai zones (display slicing stays in frontend)
    let fc_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/forecast/72hr")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    let forecasts = response_json(fc_resp).await;
    assert_eq!(forecasts.as_array().expect("forecasts").len(), 62);
}

#[tokio::test]
async fn health_separates_public_liveness_from_fenced_control_ledger() {
    use std::io::Write as _;

    let signer = TestRsaSigner::generate();
    let admin_jwt = signer.sign("user_admin_health", Some("ADMIN"), 600);
    let temp_dir = std::env::temp_dir().join(format!("ridesuraksha-health-{}", Uuid::new_v4()));

    let state = build_test_state(Some(&signer), 120, Some(temp_dir.clone()));
    let app = build_router(state.clone());

    // Initially both /health and /health/control return 200 OK
    let r_ctrl_ok = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health/control")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_ctrl_ok.status(), StatusCode::OK);
    assert_eq!(response_json(r_ctrl_ok).await["ledger_healthy"], true);

    // Commit one valid record so journal.jsonl exists, then inject an unapplied complete record
    let r_pause1 = app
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
    assert_eq!(r_pause1.status(), StatusCode::OK);

    {
        let mut f = std::fs::OpenOptions::new()
            .append(true)
            .open(temp_dir.join("journal.jsonl"))
            .expect("open journal");
        let stray = json!({
            "kind": "zone_pause",
            "zone_id": "CH-GRN-01",
            "paused": true
        });
        writeln!(f, "{stray}").expect("write stray");
        f.sync_all().expect("sync");
    }

    // Next control write detects unapplied complete record -> latches write fence and returns 503
    let r_pause2 = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::PATCH)
                .uri("/api/v1/zones/CH-ORG-01/pause")
                .header("authorization", format!("Bearer {admin_jwt}"))
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_pause2.status(), StatusCode::SERVICE_UNAVAILABLE);

    // /health MUST stay HTTP 200 (public reads unaffected) while exposing ledger_healthy=false
    let r_pub_health = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_pub_health.status(), StatusCode::OK);
    let pub_json = response_json(r_pub_health).await;
    assert_eq!(pub_json["status"], "degraded_control_ledger");
    assert_eq!(pub_json["ledger_healthy"], false);

    // /health/control MUST report HTTP 503 fenced for control-plane alerting
    let r_ctrl_fenced = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health/control")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_ctrl_fenced.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(response_json(r_ctrl_fenced).await["status"], "fenced");

    // Public read endpoints remain available (HTTP 200)
    let r_zones = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/zones")
                .body(Body::empty())
                .expect("req"),
        )
        .await
        .expect("resp");
    assert_eq!(r_zones.status(), StatusCode::OK);

    let _ = std::fs::remove_dir_all(&temp_dir);
}
