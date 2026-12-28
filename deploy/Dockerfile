# syntax=docker/dockerfile:1

# --- Stage 1: Build Vite + React + TypeScript + Tailwind v4 SPA ---
FROM node:22-alpine AS client-builder
WORKDIR /src/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

# --- Stage 2: Build Single Static Go Binary with Embedded SPA & Migrations ---
FROM golang:1.27-alpine AS server-builder
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN rm -rf internal/web/dist && mkdir -p internal/web/dist
COPY --from=client-builder /src/client/dist/ ./internal/web/dist/
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/kanban-server ./cmd/server

# --- Stage 3: Minimal Non-Root Runtime Image ---
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata \
    && addgroup -S kanban && adduser -S -G kanban kanban
USER kanban
WORKDIR /app
COPY --from=server-builder /out/kanban-server /app/kanban-server

EXPOSE 8080
ENV LISTEN_ADDR=0.0.0.0:8080 \
    METRICS_ADDR=127.0.0.1:9090 \
    SECURE_COOKIES=true \
    TRUST_PROXY_HEADERS=true \
    ALLOW_OPEN_SIGNUP=false

ENTRYPOINT ["/app/kanban-server"]
