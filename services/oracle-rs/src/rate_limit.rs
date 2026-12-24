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
    buckets: Arc<Mutex<HashMap<IpAddr, VecDeque<Instant>>>>,
}

impl IpRateLimiter {
    pub fn new(max_requests_per_min: u32, trust_proxy: bool) -> Self {
        Self {
            max_requests_per_min: max_requests_per_min.max(1),
            trust_proxy,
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

    fn extract_ip(&self, headers: &HeaderMap, peer: Option<SocketAddr>) -> IpAddr {
        if self.trust_proxy
            && let Some(forwarded) = headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|raw| raw.split(',').next())
                .and_then(|first| first.trim().parse::<IpAddr>().ok())
        {
            return forwarded;
        }
        peer.map_or(IpAddr::from([127, 0, 0, 1]), |addr| addr.ip())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn enforces_per_ip_rate_limit() {
        let limiter = IpRateLimiter::new(2, false);
        let headers = HeaderMap::new();
        let peer: SocketAddr = "10.0.0.7:5000".parse().expect("valid addr");

        assert!(limiter.check(&headers, Some(peer)).await.is_ok());
        assert!(limiter.check(&headers, Some(peer)).await.is_ok());
        let blocked = limiter.check(&headers, Some(peer)).await;
        assert!(matches!(blocked, Err(ApiError::TooManyRequests { .. })));

        let other_peer: SocketAddr = "10.0.0.8:5000".parse().expect("valid addr");
        assert!(limiter.check(&headers, Some(other_peer)).await.is_ok());
    }
}
