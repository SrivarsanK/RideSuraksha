use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use reqwest::Client;
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};

use crate::error::ApiError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserRole {
    Admin,
    Insurer,
    Worker,
}

impl UserRole {
    pub fn can_manage_insurer_ops(self) -> bool {
        matches!(self, Self::Admin | Self::Insurer)
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "ADMIN",
            Self::Insurer => "INSURER",
            Self::Worker => "WORKER",
        }
    }
}

#[derive(Debug, Clone)]
pub struct AuthenticatedPrincipal {
    pub user_id: String,
    pub role: UserRole,
}

#[derive(Debug, Clone, Deserialize)]
pub struct JwksDocument {
    pub keys: Vec<JwkKey>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct JwkKey {
    pub kid: Option<String>,
    pub kty: String,
    pub n: Option<String>,
    pub e: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ClerkClaims {
    sub: String,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    org_id: Option<String>,
    #[serde(default)]
    org_role: Option<String>,
    /// Clerk session token v2 organization object (`o.id`, `o.rol`).
    #[serde(default)]
    o: Option<Value>,
    #[serde(default)]
    public_metadata: Option<Value>,
    #[serde(default)]
    metadata: Option<Value>,
}

struct CachedJwks {
    keys: HashMap<String, DecodingKey>,
    fetched_at: Instant,
    last_miss_refresh_at: Option<Instant>,
}

#[derive(Clone)]
pub struct ClerkJwtVerifier {
    jwks_url: Option<String>,
    issuer: Option<String>,
    audience: Option<String>,
    allowed_org_ids: Arc<HashSet<String>>,
    http: Client,
    cache: Arc<RwLock<Option<CachedJwks>>>,
    refresh_lock: Arc<Mutex<()>>,
    static_keys: Option<Arc<HashMap<String, DecodingKey>>>,
}

const JWKS_TTL: Duration = Duration::from_secs(300);
const UNKNOWN_KID_REFRESH_COOLDOWN: Duration = Duration::from_secs(30);

impl ClerkJwtVerifier {
    pub fn new(
        jwks_url: Option<String>,
        issuer: Option<String>,
        audience: Option<String>,
        allowed_org_ids: Vec<String>,
    ) -> Result<Self, String> {
        let http = Client::builder()
            .timeout(Duration::from_secs(6))
            .connect_timeout(Duration::from_secs(3))
            .build()
            .map_err(|e| format!("failed to build JWKS client: {e}"))?;

        Ok(Self {
            jwks_url,
            issuer,
            audience,
            allowed_org_ids: Arc::new(allowed_org_ids.into_iter().collect()),
            http,
            cache: Arc::new(RwLock::new(None)),
            refresh_lock: Arc::new(Mutex::new(())),
            static_keys: None,
        })
    }

    pub fn from_static_jwks(
        doc: &JwksDocument,
        issuer: Option<String>,
        audience: Option<String>,
        allowed_org_ids: Vec<String>,
    ) -> Result<Self, String> {
        let parsed = build_decoding_keys(doc)?;
        Ok(Self {
            jwks_url: None,
            issuer,
            audience,
            allowed_org_ids: Arc::new(allowed_org_ids.into_iter().collect()),
            http: Client::new(),
            cache: Arc::new(RwLock::new(None)),
            refresh_lock: Arc::new(Mutex::new(())),
            static_keys: Some(Arc::new(parsed)),
        })
    }

    /// Remote Clerk auth is active only when BOTH JWKS URL and expected issuer are configured,
    /// ensuring `iss` validation is never silently skipped.
    pub fn is_configured(&self) -> bool {
        (self.jwks_url.is_some() && self.issuer.is_some()) || self.static_keys.is_some()
    }

    pub async fn verify_headers(
        &self,
        headers: &HeaderMap,
    ) -> Result<AuthenticatedPrincipal, ApiError> {
        let auth_header = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| {
                ApiError::Unauthorized("missing Authorization Bearer token".to_string())
            })?;

        let token = auth_header
            .strip_prefix("Bearer ")
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| {
                ApiError::Unauthorized(
                    "invalid Authorization scheme; expected Bearer token".to_string(),
                )
            })?;

        self.verify_token(token).await
    }

    pub async fn verify_insurer_headers(
        &self,
        headers: &HeaderMap,
    ) -> Result<AuthenticatedPrincipal, ApiError> {
        let principal = self.verify_headers(headers).await?;
        if !principal.role.can_manage_insurer_ops() {
            return Err(ApiError::Forbidden(format!(
                "role {} cannot execute insurer/sandbox mutations; INSURER or ADMIN required",
                principal.role.as_str()
            )));
        }
        Ok(principal)
    }

    pub async fn verify_token(&self, token: &str) -> Result<AuthenticatedPrincipal, ApiError> {
        if !self.is_configured() {
            return Err(ApiError::Unauthorized(
                "Clerk JWKS verifier is not configured; protected mutations are fail-closed"
                    .to_string(),
            ));
        }

        let header = decode_header(token)
            .map_err(|_| ApiError::Unauthorized("malformed JWT header".to_string()))?;

        if header.alg != Algorithm::RS256 {
            return Err(ApiError::Unauthorized(
                "unsupported JWT algorithm; Clerk RS256 required".to_string(),
            ));
        }

        let kid = header.kid.ok_or_else(|| {
            ApiError::Unauthorized("JWT missing key identifier (kid)".to_string())
        })?;

        let key = self.resolve_key(&kid).await?;

        let mut validation = Validation::new(Algorithm::RS256);
        validation.validate_exp = true;
        validation.validate_nbf = true;
        validation.leeway = 30;
        if let Some(iss) = &self.issuer {
            validation.set_issuer(&[iss]);
        } else if self.static_keys.is_none() {
            return Err(ApiError::Unauthorized(
                "CLERK_ISSUER is required for remote Clerk JWT verification".to_string(),
            ));
        }
        if let Some(aud) = &self.audience {
            validation.set_audience(&[aud]);
        } else {
            validation.validate_aud = false;
        }

        let token_data = decode::<ClerkClaims>(token, &key, &validation)
            .map_err(|e| ApiError::Unauthorized(format!("JWT verification failed: {e}")))?;

        let claims = token_data.claims;
        let role = extract_role(&claims, &self.allowed_org_ids);

        Ok(AuthenticatedPrincipal {
            user_id: claims.sub,
            role,
        })
    }

    async fn resolve_key(&self, kid: &str) -> Result<DecodingKey, ApiError> {
        if let Some(static_keys) = &self.static_keys {
            return static_keys
                .get(kid)
                .cloned()
                .ok_or_else(|| ApiError::Unauthorized("unknown JWT signing key".to_string()));
        }

        {
            let guard = self.cache.read().await;
            if let Some(cached) = guard.as_ref()
                && cached.fetched_at.elapsed() < JWKS_TTL
            {
                if let Some(key) = cached.keys.get(kid) {
                    return Ok(key.clone());
                }
                if cached
                    .last_miss_refresh_at
                    .is_some_and(|ts| ts.elapsed() < UNKNOWN_KID_REFRESH_COOLDOWN)
                {
                    return Err(ApiError::Unauthorized(
                        "JWT signing key not present in JWKS".to_string(),
                    ));
                }
            }
        }

        // Coalesce concurrent JWKS refreshes and apply bounded cooldown on unknown kid misses.
        let _refresh_guard = self.refresh_lock.lock().await;
        {
            let guard = self.cache.read().await;
            if let Some(cached) = guard.as_ref()
                && cached.fetched_at.elapsed() < JWKS_TTL
            {
                if let Some(key) = cached.keys.get(kid) {
                    return Ok(key.clone());
                }
                if cached
                    .last_miss_refresh_at
                    .is_some_and(|ts| ts.elapsed() < UNKNOWN_KID_REFRESH_COOLDOWN)
                {
                    return Err(ApiError::Unauthorized(
                        "JWT signing key not present in JWKS".to_string(),
                    ));
                }
            }
        }

        let fresh = self.fetch_remote_jwks().await?;
        let now = Instant::now();
        let resolved = fresh.get(kid).cloned().ok_or_else(|| {
            ApiError::Unauthorized("JWT signing key not present in JWKS".to_string())
        });
        let last_miss_refresh_at = if resolved.is_err() { Some(now) } else { None };

        let mut guard = self.cache.write().await;
        *guard = Some(CachedJwks {
            keys: fresh,
            fetched_at: now,
            last_miss_refresh_at,
        });

        resolved
    }

    async fn fetch_remote_jwks(&self) -> Result<HashMap<String, DecodingKey>, ApiError> {
        let url = self.jwks_url.as_deref().ok_or_else(|| {
            ApiError::Unauthorized("CLERK_JWKS_URL is not configured".to_string())
        })?;

        let resp = self.http.get(url).send().await.map_err(|_| {
            ApiError::ServiceUnavailable("unable to reach Clerk JWKS endpoint".to_string())
        })?;

        if !resp.status().is_success() {
            return Err(ApiError::ServiceUnavailable(format!(
                "Clerk JWKS endpoint returned HTTP {}",
                resp.status()
            )));
        }

        let doc: JwksDocument = resp.json().await.map_err(|_| {
            ApiError::ServiceUnavailable("invalid JSON from Clerk JWKS endpoint".to_string())
        })?;

        build_decoding_keys(&doc)
            .map_err(|e| ApiError::ServiceUnavailable(format!("invalid Clerk JWKS payload: {e}")))
    }
}

fn build_decoding_keys(doc: &JwksDocument) -> Result<HashMap<String, DecodingKey>, String> {
    let mut keys = HashMap::new();
    for key in &doc.keys {
        if key.kty != "RSA" {
            continue;
        }
        let (Some(kid), Some(n), Some(e)) = (&key.kid, &key.n, &key.e) else {
            continue;
        };
        let decoding = DecodingKey::from_rsa_components(n, e)
            .map_err(|err| format!("invalid RSA JWK {kid}: {err}"))?;
        keys.insert(kid.clone(), decoding);
    }
    if keys.is_empty() {
        return Err("JWKS document contained zero usable RSA keys".to_string());
    }
    Ok(keys)
}

fn extract_role(claims: &ClerkClaims, allowed_org_ids: &HashSet<String>) -> UserRole {
    // Organization-scoped role claims (`org_role`, Clerk v2 `o.rol`) are trusted ONLY when
    // the token's organization identifier belongs to `CLERK_ALLOWED_ORG_IDS`.
    let v2_org_role = claims.o.as_ref().and_then(|org_obj| {
        let org_id = org_obj.get("id").and_then(Value::as_str)?;
        if allowed_org_ids.contains(org_id) {
            org_obj.get("rol").and_then(Value::as_str)
        } else {
            None
        }
    });
    let v1_org_role = claims.org_id.as_deref().and_then(|org_id| {
        if allowed_org_ids.contains(org_id) {
            claims.org_role.as_deref()
        } else {
            None
        }
    });

    let candidates = [
        claims.role.as_deref(),
        v1_org_role,
        v2_org_role,
        claims
            .public_metadata
            .as_ref()
            .and_then(|v| v.get("role"))
            .and_then(Value::as_str),
        claims
            .metadata
            .as_ref()
            .and_then(|v| v.get("role"))
            .and_then(Value::as_str),
    ];

    for raw in candidates.into_iter().flatten() {
        let normalized = raw.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "admin" | "org:admin" | "super_admin" => return UserRole::Admin,
            "insurer" | "org:insurer" | "underwriter" => return UserRole::Insurer,
            _ => {}
        }
    }

    UserRole::Worker
}
