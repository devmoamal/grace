# syntax=docker/dockerfile:1
#
# Grace — self-contained production image.
# Builds the React UI with Bun and the Blood server from source, then copies only
# the native server binary and static UI into a minimal non-root runtime.
#
#   docker build -t grace .
#   docker run --rm -p 8790:8080 -v grace-data:/data grace
#
# Building the Blood compiler stage needs an x86-64-v3 capable host/runner (AVX2).

FROM oven/bun:1 AS ui-build
WORKDIR /src/ui
COPY ui/package.json ui/bun.lock ./
RUN bun install --frozen-lockfile
COPY ui/ ./
RUN bun run build

FROM ubuntu:24.04 AS server-build
ARG BLOOD_VERSION=0.0.28
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl clang lld \
    && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/blood \
    && curl -fsSL "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
       | tar -xz -C /opt/blood
ENV PATH="/opt/blood:${PATH}" \
    BLOOD_CPU=generic
WORKDIR /src/server
COPY server/ ./
RUN blood build server.main --release -o /out/grace-server

FROM ubuntu:24.04 AS runtime
LABEL org.opencontainers.image.title="Grace" \
      org.opencontainers.image.description="Private remote desktop — Blood server, React UI, native desktop agents" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/devmoamal/grace"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && (getent group 1000 >/dev/null || groupadd --gid 1000 grace) \
    && (getent passwd 1000 >/dev/null || useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin grace)

WORKDIR /app
COPY --from=server-build --chown=1000:1000 /out/grace-server /app/grace-server
COPY --from=ui-build --chown=1000:1000 /src/ui/dist /app/ui/dist
RUN chmod 755 /app/grace-server && chmod -R a+rX /app/ui \
    && mkdir -p /data && chown -R 1000:1000 /data && chmod 700 /data

USER 1000:1000
ENV GRACE_DATA_DIR=/data \
    GRACE_UI_DIR=/app/ui/dist \
    PORT=8080
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health >/dev/null || exit 1

ENTRYPOINT ["/app/grace-server"]
