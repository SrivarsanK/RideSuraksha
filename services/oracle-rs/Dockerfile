# Multi-stage lean Rust 1.97 production build (~15-20 MB runtime RAM, Render 512 MB free tier ready)
FROM rust:1.97-slim-bookworm AS builder

WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
COPY migrations ./migrations

RUN cargo build --release --locked 2>/dev/null || cargo build --release

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /usr/sbin/nologin appuser \
    && mkdir -p /data \
    && chown appuser:appuser /data

WORKDIR /app
COPY --from=builder /app/target/release/ridesuraksha-oracle /usr/local/bin/ridesuraksha-oracle
COPY --from=builder /app/migrations /app/migrations

USER appuser

VOLUME ["/data"]

ENV HOST=0.0.0.0
ENV PORT=8080
ENV STATE_DIR=/data
ENV SANDBOX_MODE=true
ENV RUST_LOG=ridesuraksha_oracle=info,tower_http=info

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/health" || exit 1

ENTRYPOINT ["/usr/local/bin/ridesuraksha-oracle"]
