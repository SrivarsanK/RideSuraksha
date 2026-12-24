use std::env;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub cors_origins: Vec<String>,
    pub clerk_jwks_url: Option<String>,
    pub clerk_issuer: Option<String>,
    pub clerk_audience: Option<String>,
    pub clerk_allowed_org_ids: Vec<String>,
    pub poll_interval_secs: u64,
    pub enable_background_poll: bool,
    pub open_meteo_weather_url: String,
    pub open_meteo_aqi_url: String,
    pub rate_limit_read_rpm: u32,
    pub rate_limit_write_rpm: u32,
    pub trust_proxy: bool,
    pub trusted_proxy_hops: usize,
    pub state_dir: Option<PathBuf>,
    pub sandbox_mode: bool,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port = match env::var("PORT") {
            Ok(raw) => raw
                .parse::<u16>()
                .map_err(|_| format!("invalid PORT value: {raw}"))?,
            Err(_) => 8080,
        };

        let cors_origins = match env::var("CORS_ORIGINS") {
            Ok(raw) if !raw.trim().is_empty() => {
                let parsed: Vec<String> = raw
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                if parsed.iter().any(|o| o == "*") {
                    return Err(
                        "CORS_ORIGINS must list explicit origins; wildcard '*' is rejected"
                            .to_string(),
                    );
                }
                parsed
            }
            _ => vec![
                "http://localhost:3001".to_string(),
                "http://localhost:3002".to_string(),
            ],
        };

        let clerk_jwks_url = non_empty_env("CLERK_JWKS_URL");
        let clerk_issuer = non_empty_env("CLERK_ISSUER");
        let clerk_audience = non_empty_env("CLERK_AUDIENCE");
        let clerk_allowed_org_ids = match env::var("CLERK_ALLOWED_ORG_IDS") {
            Ok(raw) if !raw.trim().is_empty() => raw
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            _ => Vec::new(),
        };

        let poll_interval_secs = parse_u64_env("POLL_INTERVAL_SECS", 300)?.max(30);
        let enable_background_poll = parse_bool_env("ENABLE_BACKGROUND_POLL", true);
        let open_meteo_weather_url = non_empty_env("OPEN_METEO_WEATHER_URL")
            .unwrap_or_else(|| "https://api.open-meteo.com/v1/forecast".to_string());
        let open_meteo_aqi_url = non_empty_env("OPEN_METEO_AQI_URL")
            .unwrap_or_else(|| "https://air-quality-api.open-meteo.com/v1/air-quality".to_string());

        let rate_limit_read_rpm = parse_u32_env("RATE_LIMIT_READ_RPM", 120)?.max(1);
        let rate_limit_write_rpm = parse_u32_env("RATE_LIMIT_WRITE_RPM", 30)?.max(1);
        let trust_proxy = parse_bool_env("TRUST_PROXY", false);
        let trusted_proxy_hops = parse_usize_env("TRUSTED_PROXY_HOPS", 1)?.max(1);
        let state_dir = match non_empty_env("STATE_DIR") {
            Some(raw) if raw.eq_ignore_ascii_case("memory") => None,
            Some(raw) => Some(PathBuf::from(raw)),
            None => Some(PathBuf::from("./data")),
        };
        let sandbox_mode = parse_bool_env("SANDBOX_MODE", true);

        Ok(Self {
            host,
            port,
            cors_origins,
            clerk_jwks_url,
            clerk_issuer,
            clerk_audience,
            clerk_allowed_org_ids,
            poll_interval_secs,
            enable_background_poll,
            open_meteo_weather_url,
            open_meteo_aqi_url,
            rate_limit_read_rpm,
            rate_limit_write_rpm,
            trust_proxy,
            trusted_proxy_hops,
            state_dir,
            sandbox_mode,
        })
    }

    pub fn for_testing() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 0,
            cors_origins: vec!["http://localhost:3001".to_string()],
            clerk_jwks_url: None,
            clerk_issuer: None,
            clerk_audience: None,
            clerk_allowed_org_ids: Vec::new(),
            poll_interval_secs: 300,
            enable_background_poll: false,
            open_meteo_weather_url: "https://api.open-meteo.com/v1/forecast".to_string(),
            open_meteo_aqi_url: "https://air-quality-api.open-meteo.com/v1/air-quality".to_string(),
            rate_limit_read_rpm: 120,
            rate_limit_write_rpm: 30,
            trust_proxy: false,
            trusted_proxy_hops: 1,
            state_dir: None,
            sandbox_mode: true,
        }
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn parse_u64_env(name: &str, default: u64) -> Result<u64, String> {
    match env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("invalid {name} value: {raw}")),
        _ => Ok(default),
    }
}

fn parse_u32_env(name: &str, default: u32) -> Result<u32, String> {
    match env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<u32>()
            .map_err(|_| format!("invalid {name} value: {raw}")),
        _ => Ok(default),
    }
}

fn parse_usize_env(name: &str, default: usize) -> Result<usize, String> {
    match env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("invalid {name} value: {raw}")),
        _ => Ok(default),
    }
}

fn parse_bool_env(name: &str, default: bool) -> bool {
    match env::var(name) {
        Ok(raw) => matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ),
        Err(_) => default,
    }
}
