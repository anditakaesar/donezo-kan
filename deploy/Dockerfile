# syntax=docker/dockerfile:1

# --- Stage 1: Build Vite + React + TypeScript + Tailwind v4 SPA ---
FROM node:22-alpine AS client-builder
ARG VERSION=
WORKDIR /src/client
COPY VERSION /src/VERSION
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN APP_VERSION="${VERSION:-$(tr -d '[:space:]' < /src/VERSION)}" \
    && VITE_APP_VERSION="${APP_VERSION}" npm run build

# --- Stage 2: Build Single Static Go Binary with Embedded SPA & Migrations ---
FROM golang:1.27-alpine AS server-builder
ARG VERSION=
WORKDIR /src/server
COPY VERSION /src/VERSION
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN rm -rf internal/web/dist && mkdir -p internal/web/dist
COPY --from=client-builder /src/client/dist/ ./internal/web/dist/
RUN APP_VERSION="${VERSION:-$(tr -d '[:space:]' < /src/VERSION)}" \
    && CGO_ENABLED=0 GOOS=linux go build -trimpath \
       -ldflags="-s -w -X donezo-kanban/server/internal/version.Version=${APP_VERSION}" \
       -o /out/kanban-server ./cmd/server \
    && chmod 0755 /out/kanban-server

# --- Stage 3: Minimal Non-Root Runtime Image ---
FROM alpine:3.21
ARG VERSION=dev
LABEL org.opencontainers.image.title="Donezo Kanban" \
      org.opencontainers.image.description="Self-hosted, multi-user, offline-first Kanban web application" \
      org.opencontainers.image.version="${VERSION}"

RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S kanban && adduser -S -G kanban kanban \
    && mkdir -p /app && chmod 0755 /app
USER kanban
WORKDIR /app
COPY --from=server-builder /out/kanban-server /app/kanban-server

EXPOSE 8080
ENV LISTEN_ADDR=0.0.0.0:8080 \
    METRICS_ADDR=127.0.0.1:9090 \
    SECURE_COOKIES=true \
    TRUST_PROXY_HEADERS=true \
    ALLOW_OPEN_SIGNUP=false

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["/app/kanban-server", "healthcheck"]

ENTRYPOINT ["/app/kanban-server"]
