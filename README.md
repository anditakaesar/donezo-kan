# Donezo Kanban

A production-grade, self-hosted, multi-user, offline-first Kanban web application compiled into a single Go binary (embedded Vite SPA + REST API + multiplexed WebSocket) backed by PostgreSQL 18.

## Architecture Highlights

- **Single Go Binary + PostgreSQL 18**: No Redis, NATS, or ORM required in v1. Real-time fan-out uses PostgreSQL transactional wake-up-only `LISTEN/NOTIFY` (`< 100` bytes).
- **Security & Access Control**:
  - Email/password authentication with Argon2id (OWASP baseline, timing-safe dummy verification on unknown email) and SHA-256 hashed 32-byte opaque session cookies (`__Host-kanban_session` + `Secure` over HTTPS).
  - Admin-bootstrapped, invite-only onboarding (`ALLOW_OPEN_SIGNUP=false` default) using single-use SHA-256 hashed invite and password reset links (no SMTP required).
  - Layered CSRF protection (`Sec-Fetch-Site` + strict `Origin` + `X-CSRF-Protection` header) and strict WebSocket `Origin` validation.
  - Hierarchical RBAC (`project_members` `owner`/`admin` inherit board `owner`; regular members require explicit `board_members`; `users.is_admin` does **not** bypass private board RBAC) with live WebSocket revocation and composite board-scoped foreign keys.
  - Sanitized Markdown rendering in descriptions & comments (raw HTML disabled; strict `http:`/`https:`/`mailto:` URL allowlist).
- **Offline-First Sync Engine**:
  - Per-user IndexedDB (`kanban_sync_{userId}`) with Web Locks leader election and `BroadcastChannel` multi-tab coordination.
  - Packed 64-bit Hybrid Logical Clocks (`BigInt` on client, `int64` on server, `"<wallMs>:<counter>"` on the wire) with server future-skew clamping (`<= serverNow + 5s`).
  - Per-field LWW on scalar fields, LWW-Element-Set on `card_labels` and `card_assignees`, delete-wins tombstones, fractional positioning (`GAP = 65536`, transparent rebalance at `< 0.0001`), and board-scoped `processed_ops` idempotency.
  - Atomic flicker-free outbox commit (catches up gaps before removing outbox ops), `410 Gone` full snapshot resync preserving pending outbox ops, explicit logout IndexedDB wipe, and safe `401` pause-and-reauth when unsynced edits exist.

---

## Local Development

### Prerequisites
- Go 1.27+
- Node.js 22+ & npm
- Docker or Podman (for PostgreSQL 18)

### 1. Start PostgreSQL 18
```bash
make dev-db
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Key environment variables:
- `DATABASE_URL`: PostgreSQL connection string (e.g. `postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable`)
- `APP_ORIGIN`: Exact public origin for CSRF & WebSocket checks (e.g. `http://127.0.0.1:5173` in Vite dev, or `https://kanban.example.com` in production)
- `LISTEN_ADDR`: HTTP listen address (default `127.0.0.1:8080`)
- `METRICS_ADDR`: Internal Prometheus metrics listen address (default `127.0.0.1:9090`)
- `SECURE_COOKIES`: `true` in production HTTPS (enables `__Host-kanban_session` + `Secure`), `false` for local HTTP dev
- `TRUST_PROXY_HEADERS`: `true` when deployed behind Caddy/Nginx
- `ALLOW_OPEN_SIGNUP`: `false` (default, invite-only)

### 3. Run Backend & Frontend Dev Servers
Terminal 1 (Go backend):
```bash
cd server
APP_ORIGIN=http://127.0.0.1:5173 SECURE_COOKIES=false \
  DATABASE_URL=postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable \
  go run ./cmd/server
```
Terminal 2 (Vite dev server with same-origin `/api` and `/ws` proxy):
```bash
cd client
npm install
npm run dev
```
Open `http://127.0.0.1:5173` — on first run you will be directed to `/setup` to create the initial admin account (or run `./bin/kanban-server bootstrap-admin --email admin@example.com --name "Admin" --password "..."`).

---

## Single-Binary Build & Verification

### Build Single Binary (Embedded SPA + Migrations)
```bash
make build
# Produces ./bin/kanban-server
```

### Run Full Test Suite
```bash
# Frontend unit tests (HLC, fractional positioning, reducer, IndexedDB, SyncEngine, Markdown XSS)
make test-client

# Backend unit & PostgreSQL 18 integration tests (with race detector)
TEST_DATABASE_URL="postgres://kanban:kanban@127.0.0.1:5432/kanban_test?sslmode=disable" \
  make test-server
```

---

## Production Single-Node Deployment

### 1. Least-Privilege Non-Superuser PostgreSQL Role
Never run the application as the PostgreSQL `postgres` superuser. Provision a dedicated database and application role:

```sql
-- Connect as postgres superuser:
CREATE ROLE kanban_app WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_PASSWORD' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE kanban OWNER kanban_app;
REVOKE ALL ON DATABASE kanban FROM PUBLIC;
GRANT CONNECT ON DATABASE kanban TO kanban_app;
```
Embedded `goose` migrations run automatically on startup (or explicitly via `./bin/kanban-server migrate`).

### 2. Reverse Proxy with HTTPS (Caddy)
Copy [deploy/Caddyfile](deploy/Caddyfile) to `/etc/caddy/Caddyfile`, replace `kanban.example.com`, and run `./bin/kanban-server` on `127.0.0.1:8080` with:
```bash
APP_ORIGIN=https://kanban.example.com \
SECURE_COOKIES=true \
TRUST_PROXY_HEADERS=true \
LISTEN_ADDR=127.0.0.1:8080 \
METRICS_ADDR=127.0.0.1:9090 \
DATABASE_URL="postgres://kanban_app:PASSWORD@127.0.0.1:5432/kanban?sslmode=disable" \
./bin/kanban-server
```
Containerized builds are also supported via [deploy/Dockerfile](deploy/Dockerfile):
```bash
docker build -f deploy/Dockerfile -t donezo-kanban:latest .
```

### 3. Health Checks & Monitoring
- **Liveness**: `GET /healthz` -> `200 {"status":"ok"}`
- **Readiness**: `GET /readyz` -> checks PostgreSQL ping + live `LISTEN/NOTIFY` dispatcher connectivity (`200` or `503`)
- **Prometheus Metrics**: `GET http://127.0.0.1:9090/metrics` (never exposed publicly)

---

## Backup & Restore Runbook (`pg_dump`)

### Automated Daily Backup
Run nightly via `cron` or systemd timer using PostgreSQL custom format (`--format=custom`) for compressed, parallel-restorable backups:

```bash
#!/usr/bin/env bash
set -euo pipefail
BACKUP_DIR="/var/backups/donezo-kanban"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/kanban_${STAMP}.dump"

pg_dump --format=custom --no-owner --no-privileges \
  --dbname="$DATABASE_URL" \
  --file="$OUT_FILE"

# Retain last 14 daily dumps
find "$BACKUP_DIR" -name 'kanban_*.dump' -mtime +14 -delete
```

### Verified Restore Procedure
Always test restores periodically into a staging database:

```bash
# 1. Stop the kanban-server process before restoring production
systemctl stop donezo-kanban

# 2. Restore into a fresh database
createdb -O kanban_app kanban_restore
pg_restore --clean --if-exists --no-owner --no-privileges \
  --dbname="postgres://kanban_app:PASSWORD@127.0.0.1:5432/kanban_restore?sslmode=disable" \
  /var/backups/donezo-kanban/kanban_YYYYMMDDTHHMMSSZ.dump

# 3. Swap database or point DATABASE_URL, then start kanban-server
systemctl start donezo-kanban
curl -sf http://127.0.0.1:8080/readyz
```
