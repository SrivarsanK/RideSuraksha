use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use tokio::sync::Mutex;

use crate::error::ApiError;

const WINDOW: Duration = Duration::from_secs(60);
const MAX_TRACKED_IPS: usize = 4096;

#[derive(Clone)]
pub struct IpRateLimiter {
    max_requests_per_min: u32,
    trust_proxy: bool,
    trusted_proxy_hops: usize,
    buckets: Arc<Mutex<HashMap<IpAddr, VecDeque<Instant>>>>,
}

impl IpRateLimiter {
    pub fn new(max_requests_per_min: u32, trust_proxy: bool, trusted_proxy_hops: usize) -> Self {
        Self {
            max_requests_per_min: max_requests_per_min.max(1),
            trust_proxy,
            trusted_proxy_hops: trusted_proxy_hops.max(1),
            buckets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn check(
        &self,
        headers: &HeaderMap,
        peer: Option<SocketAddr>,
    ) -> Result<(), ApiError> {
        let ip = self.extract_ip(headers, peer);
        let now = Instant::now();
        let cutoff = now.checked_sub(WINDOW).unwrap_or(now);

        let mut map = self.buckets.lock().await;
        if map.len() >= MAX_TRACKED_IPS && !map.contains_key(&ip) {
            map.retain(|_, queue| {
                while queue.front().is_some_and(|&ts| ts <= cutoff) {
                    queue.pop_front();
                }
                !queue.is_empty()
            });
            if map.len() >= MAX_TRACKED_IPS
                && let Some(oldest_key) = map.keys().next().copied()
            {
                map.remove(&oldest_key);
            }
        }

        let queue = map.entry(ip).or_default();
        while queue.front().is_some_and(|&ts| ts <= cutoff) {
            queue.pop_front();
        }

        if queue.len() >= self.max_requests_per_min as usize {
            let retry_after_secs = queue
                .front()
                .map(|oldest| {
                    WINDOW
                        .saturating_sub(now.saturating_duration_since(*oldest))
                        .as_secs()
                        .max(1)
                })
                .unwrap_or(60);
            return Err(ApiError::TooManyRequests { retry_after_secs });
        }

        queue.push_back(now);
        Ok(())
    }

    /// Extracts client IP safely. When `trust_proxy` is true, walks `trusted_proxy_hops`
    /// from the right of `X-Forwarded-For` (the proxy-controlled entry) so client-supplied
    /// leftmost entries cannot spoof fresh rate-limit buckets.
    fn extract_ip(&self, headers: &HeaderMap, peer: Option<SocketAddr>) -> IpAddr {
        if self.trust_proxy
            && let Some(forwarded) = headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|raw| raw.rsplit(',').nth(self.trusted_proxy_hops - 1))
                .and_then(|entry| entry.trim().parse::<IpAddr>().ok())
        {
            return forwarded;
        }
        peer.map_or(IpAddr::from([127, 0, 0, 1]), |addr| addr.ip())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[tokio::test]
    async fn enforces_per_ip_rate_limit() {
        let limiter = IpRateLimiter::new(2, false, 1);
        let headers = HeaderMap::new();
        let peer: SocketAddr = "10.0.0.7:5000".parse().expect("valid addr");

        assert!(limiter.check(&headers, Some(peer)).await.is_ok());
        assert!(limiter.check(&headers, Some(peer)).await.is_ok());
        let blocked = limiter.check(&headers, Some(peer)).await;
        assert!(matches!(blocked, Err(ApiError::TooManyRequests { .. })));

        let other_peer: SocketAddr = "10.0.0.8:5000".parse().expect("valid addr");
        assert!(limiter.check(&headers, Some(other_peer)).await.is_ok());
    }

    #[tokio::test]
    async fn resists_spoofed_leftmost_x_forwarded_for_headers() {
        let limiter = IpRateLimiter::new(2, true, 1);
        let peer: SocketAddr = "10.0.0.1:443".parse().expect("valid addr");

        let mut h1 = HeaderMap::new();
        h1.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.1.1.1, 203.0.113.42"),
        );
        let mut h2 = HeaderMap::new();
        h2.insert(
            "x-forwarded-for",
            HeaderValue::from_static("2.2.2.2, 203.0.113.42"),
        );
        let mut h3 = HeaderMap::new();
        h3.insert(
            "x-forwarded-for",
            HeaderValue::from_static("3.3.3.3, 203.0.113.42"),
        );

        assert!(limiter.check(&h1, Some(peer)).await.is_ok());
        assert!(limiter.check(&h2, Some(peer)).await.is_ok());
        // Rotating leftmost spoofed entry still hits the same proxy-appended bucket 203.0.113.42
        let blocked = limiter.check(&h3, Some(peer)).await;
        assert!(matches!(blocked, Err(ApiError::TooManyRequests { .. })));
    }
}
