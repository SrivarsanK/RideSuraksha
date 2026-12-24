#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::time::Duration;

use tokio::net::TcpListener;
use tracing::{error, info, warn};
use tracing_subscriber::{EnvFilter, fmt};

use ridesuraksha_oracle::{
    auth::ClerkJwtVerifier, config::AppConfig, routes::build_router, state::AppState,
};

const SHUTDOWN_DRAIN_DEADLINE: Duration = Duration::from_secs(10);

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("ridesuraksha_oracle=info,tower_http=info")),
        )
        .json()
        .init();

    let config = AppConfig::from_env().map_err(|e| format!("configuration error: {e}"))?;
    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .map_err(|e| format!("invalid bind address: {e}"))?;

    let verifier = ClerkJwtVerifier::new(
        config.clerk_jwks_url.clone(),
        config.clerk_issuer.clone(),
        config.clerk_audience.clone(),
        config.clerk_allowed_org_ids.clone(),
    )?;

    if !verifier.is_configured() {
        warn!(
            "CLERK_JWKS_URL and/or CLERK_ISSUER is unset; public live risk-map endpoints stay open while protected insurer/sandbox mutations fail closed with 401"
        );
    }

    let state = AppState::new(config.clone(), verifier)?;

    if config.enable_background_poll {
        let poller_state = state.clone();
        let interval_secs = config.poll_interval_secs;
        let mut poller_shutdown_rx = state.subscribe_shutdown();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(interval_secs));
            loop {
                tokio::select! {
                    () = wait_until_shutdown(&mut poller_shutdown_rx) => {
                        info!("Background Open-Meteo poller exiting on shutdown");
                        break;
                    }
                    _ = ticker.tick() => {
                        match poller_state.run_live_poll("scheduler").await {
                            Ok((zones, triggers)) => {
                                info!(zones, triggers, "Background Open-Meteo poll succeeded");
                            }
                            Err(err) => {
                                warn!(error = %err, "Background Open-Meteo poll failed; retaining previous telemetry");
                            }
                        }
                    }
                }
            }
        });
    }

    let (signal_done_tx, signal_done_rx) = tokio::sync::oneshot::channel::<()>();
    let signal_shutdown_tx = state.shutdown_tx.clone();
    tokio::spawn(async move {
        wait_for_shutdown_signal().await;
        let _ = signal_shutdown_tx.send(true);
        let _ = signal_done_tx.send(());
    });

    let mut server_shutdown_rx = state.subscribe_shutdown();
    let app = build_router(state).into_make_service_with_connect_info::<SocketAddr>();
    let listener = TcpListener::bind(bind_addr).await?;
    info!(address = %bind_addr, "RideSuraksha Rust Oracle listening");

    let server_handle = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                wait_until_shutdown(&mut server_shutdown_rx).await;
            })
            .await
    });
    tokio::pin!(server_handle);

    tokio::select! {
        res = &mut server_handle => {
            res?.map_err(|e| {
                error!(error = %e, "HTTP server terminated with error");
                e
            })?;
        }
        _ = signal_done_rx => {
            info!(
                drain_secs = SHUTDOWN_DRAIN_DEADLINE.as_secs(),
                "Shutdown signal received; cancelling SSE streams and draining connections"
            );
            match tokio::time::timeout(SHUTDOWN_DRAIN_DEADLINE, &mut server_handle).await {
                Ok(join_res) => {
                    join_res?.map_err(|e| {
                        error!(error = %e, "HTTP server terminated with error during drain");
                        e
                    })?;
                }
                Err(_) => {
                    warn!(
                        drain_secs = SHUTDOWN_DRAIN_DEADLINE.as_secs(),
                        "Graceful drain deadline elapsed; terminating remaining connections"
                    );
                }
            }
        }
    }

    Ok(())
}

async fn wait_until_shutdown(rx: &mut tokio::sync::watch::Receiver<bool>) {
    let _ = rx.wait_for(|&stopped| stopped).await;
}

async fn wait_for_shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            error!(error = %err, "failed to listen for Ctrl+C");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut sigterm) = signal(SignalKind::terminate()) {
            sigterm.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}
