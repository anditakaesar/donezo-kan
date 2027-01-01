# Donezo Kanban

A production-grade, self-hosted, multi-user, offline-first Kanban web application compiled into a single Go binary (embedded Vite/React SPA + REST API + multiplexed WebSocket) backed by PostgreSQL 18.

---

## Features

### Core Kanban & Offline-First Sync
- **Projects & Boards**: Multi-project organization with per-user drag-and-drop project ordering, 1-click project pinning (`Pinned` vs `Other projects`), persisted sort modes (`Custom order`, `Recently updated`, `Name (A–Z)`), per-project canvas backgrounds, 12 curated list colors, drag-and-drop lists and cards (`@dnd-kit`), checklists (`task_lists` & `tasks`), color labels, assignees, and live in-app notifications (assignments, comments, `@mentions`, due-soon reminders, board invites).
- **Seamless Rich Markdown Editor**: Always-editable inline card description powered by `@mdxeditor/editor` + `remark-gfm` with focus-revealed toolbar, live Markdown shortcuts (`#`, `-`, `>`, `` ``` ``), Rich Text / Source toggle, GFM tables/checklists/strikethrough, CodeMirror code blocks, debounced/blur auto-save, and inline paste/drop/upload card images (raw HTML disabled, strict `http:`/`https:`/`mailto:` and same-origin attachment allowlist).
- **Card Quick-Action Menu & 1-Click Duplication**: Hover/focus `...` menu on Kanban cards for instant **Duplicate**, **Archive**, and **Delete** (plus duplication from Card Detail Actions). Duplication runs as an atomic offline-first `CARD_DUPLICATED` sync operation copying description, labels, unchecked checklists, and custom field groups directly below the source card.
- **Done Lists & Atomic Bulk Archive**: Mark one or more lists per board as **Done** lists (header `Done` badge + toned-down/crossed-out card cue), auto-mark `isDueCompleted` when moving cards with due dates into a Done list, and bulk-archive all cards in a Done list atomically (`LIST_CARDS_ARCHIVED`).
- **Themes & Dark Modes**: 6 browser-persisted themes (`Executive Slate`, `Nordic Frost`, `Warm Alabaster`, `Forest Harbor`, plus dark modes `Obsidian Carbon` and `Midnight Indigo`) with zero-flash initialization and cross-tab sync.
- **True Offline-First Sync**: Per-user IndexedDB (`kanban_sync_{userId}`), Web Locks leader election, `BroadcastChannel` multi-tab sync, packed 64-bit Hybrid Logical Clocks (HLC), per-field LWW on scalars, LWW-Element-Set on labels/assignees, delete-wins tombstones, fractional positioning with transparent rebalancing, and `410 Gone` full-snapshot resync preserving queued offline edits.
- **Non-Destructive `401` Re-Authentication**: If a session expires while offline with unsynced changes, sync pauses safely and prompts inline password or SSO re-authentication without losing local edits.

### Extended Workflow Capabilities
- **Archived Cards**: Soft-archive cards off the main board, browse/search them in the Archived Cards drawer with read-only detail previews (including comments, checklists, custom fields, and attachments), and restore them back to their list in one click.
- **Timeline / Gantt View**: Toggle between Kanban Board and Timeline views to visualize cards with `start_date` and `due_date` across Day, Week, and Month zoom levels alongside an unscheduled-cards sidebar.
- **Card Action History**: Append-only audit feed inside each card tracking creations, list movements, comments, title/description/date updates, labels, assignees, checklists, archive/restore, and attachment changes with category filters and pagination.
- **File Attachments (Online-Only REST)**: Upload, preview, and download card attachments backed by either a **Local Volume** or **S3-compatible object storage** (zero-dependency pure Go AWS SigV4 with short-lived presigned GET URLs). Enforces extension + magic-byte allowlisting, safe raster image previews + lightbox (`PNG`/`JPEG`/`WebP`/`GIF`), per-card/size limits, and automatic GC blob cleanup.
- **Custom Field Groups**: Planka-inspired offline-first custom field groups on cards with drag-and-drop group ordering, free-text fields, `Show on front of card` card-face chips, and board-scoped **copy-on-attach Base Group templates** (editing or deleting a template never mutates existing cards).

### Authentication, SSO & Access Control
- **Local Auth & Self-Service Account**: Argon2id password hashing (OWASP baseline, timing-safe verification), opaque 32-byte SHA-256 hashed session cookies (`__Host-kanban_session`), invite-only onboarding (`ALLOW_OPEN_SIGNUP=false` default), single-use invite & password-reset links (no SMTP required), and a self-service Account page (profile, password rotation, active device session revocation, notification preferences).
- **OpenID Connect (OIDC) Single Sign-On**: Pure Go stdlib OIDC Discovery (`/.well-known/openid-configuration`), Authorization Code + PKCE (`S256`), JWKS cryptographic verification (`RS256/384/512`, `PS256/384/512`, `ES256/384/512`, `EdDSA`), `/userinfo` fallback, confidential & public (PKCE-only) clients, JIT provisioning & verified-email linking, optional group allowlist & admin group sync, optional local-login disable, and optional RP-Initiated Logout.
- **Hierarchical RBAC & Live Revocation**: `project_members` (`owner`/`admin` inherit board `owner`; regular members require explicit `board_members` rows). `users.is_admin` manages instance users only and **never** bypasses private project/board RBAC. Role changes, removals, deactivations, and session revocations immediately evict active WebSockets via PostgreSQL `control_events`.

---

## Architecture Highlights

- **Single Go Binary + PostgreSQL 18**: No Redis, NATS, or ORM required. Real-time fan-out uses PostgreSQL transactional wake-up-only `LISTEN/NOTIFY` (`< 100` bytes).
- **Zero-Bloat Backend (`server/`)**: Go 1.27+ stdlib `net/http`, `pgx/v5/pgxpool`, `coder/websocket`, `goose/v3` embedded migrations (`00001`–`00011`), and `golang.org/x/crypto`.
- **Modern SPA (`client/`)**: Vite + React 19 + TypeScript + Tailwind CSS v4, embedded directly into the Go binary via `//go:embed`.
- **Defense-in-Depth**: Layered CSRF (`Sec-Fetch-Site` + strict `Origin` + `X-CSRF-Protection: 1`), strict WS `Origin` check, CSP/HSTS/`Referrer-Policy: no-referrer` on auth paths, route-aware body limits & write deadlines, and composite `(id, board_id)` foreign keys.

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
See [Configuration Reference](#configuration-reference) below or [.env.example](.env.example) for all options.

### 3. Run Backend & Frontend Dev Servers
Terminal 1 (Go backend):
```bash
cd server
APP_ORIGIN=http://localhost:5173 SECURE_COOKIES=false \
  DATABASE_URL=postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable \
  go run ./cmd/server
```
Terminal 2 (Vite dev server with same-origin `/api` and `/ws` proxy):
```bash
cd client
npm install
npm run dev
```
Open `http://localhost:5173` — on first run you will be directed to `/setup` to create the initial admin account (or bootstrap via CLI: `./bin/kanban-server bootstrap-admin --email admin@example.com --name "Admin" --password "..."`).

---

## Configuration Reference

### Core Server & Security
| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | `postgres://kanban:kanban@127.0.0.1:5432/kanban?sslmode=disable` | PostgreSQL 18 connection string |
| `APP_ORIGIN` | `http://localhost:5173` | Exact public origin for CSRF, WebSocket `Origin`, invite links, and default SSO callback |
| `LISTEN_ADDR` | `:8080` | HTTP server bind address |
| `METRICS_ADDR` | `127.0.0.1:9090` | Internal Prometheus `/metrics` bind address (never expose publicly) |
| `ALLOW_OPEN_SIGNUP` | `false` | Invite-only onboarding by default |
| `SECURE_COOKIES` | `true` if `APP_ORIGIN` is `https://` | Enables `__Host-kanban_session` + `Secure` flag |
| `TRUST_PROXY_HEADERS` | `false` | Enable behind Caddy/Nginx to parse `X-Forwarded-For`/`X-Real-IP` from `TRUSTED_PROXY_CIDRS` |
| `TRUSTED_PROXY_CIDRS` | loopback + RFC1918 + ULA | Comma-separated proxy CIDRs trusted for client IP extraction |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` |

### File Attachments (`local` or `s3`)
| Variable | Default | Description |
|---|---|---|
| `STORAGE_BACKEND` | `local` | `local` (filesystem volume) or `s3` (S3-compatible object store) |
| `STORAGE_LOCAL_DIR` | `./data/attachments` | Local directory for attachment blobs when `STORAGE_BACKEND=local` |
| `ATTACHMENT_MAX_BYTES` | `26214400` (25 MiB) | Max single attachment size (`1024`–`262144000`) |
| `ATTACHMENT_MAX_PER_CARD` | `50` | Max attachments per card (`1`–`500`) |
| `S3_ENDPOINT` | *(required for `s3`)* | Server-side S3 endpoint (e.g. `http://minio:9000`) |
| `S3_PUBLIC_ENDPOINT` | `S3_ENDPOINT` | Browser-reachable S3 endpoint for presigned GET URLs (auto-added to CSP `img-src`) |
| `S3_REGION` | `us-east-1` | SigV4 signing region |
| `S3_BUCKET` | *(required for `s3`)* | Target bucket name |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | *(required for `s3`)* | S3 credentials |
| `S3_USE_PATH_STYLE` | `true` | Path-style (`true` for MinIO/Garage/R2) or virtual-hosted-style (`false`) |
| `S3_KEY_PREFIX` | `""` | Optional object key prefix |
| `S3_PRESIGN_TTL` | `5m` | Presigned GET URL lifetime (`30s`–`15m`) |

### Single Sign-On (OpenID Connect / OIDC)
Register `<APP_ORIGIN>/api/auth/sso/callback` (or your `SSO_REDIRECT_URL`) as an allowed redirect URI on your SSO server. If enabling RP-Initiated Logout, also register `<APP_ORIGIN>/login` as a post-logout redirect URI.

| Variable | Default | Description |
|---|---|---|
| `SSO_ENABLED` | `false` | Enable OIDC SSO |
| `SSO_DISPLAY_NAME` | `SSO` | Button label (`Continue with <name>`) |
| `SSO_ISSUER_URL` | *(required when enabled)* | OIDC issuer URL (discovery at `<issuer>/.well-known/openid-configuration`) |
| `SSO_CLIENT_ID` | *(required when enabled)* | OIDC Client ID |
| `SSO_CLIENT_SECRET` | `""` | Optional client secret (leave empty for public PKCE-only clients) |
| `SSO_REDIRECT_URL` | `<APP_ORIGIN>/api/auth/sso/callback` | Optional explicit redirect URI override |
| `SSO_SCOPES` | `openid email profile` | Space- or comma-separated scopes (`openid` always ensured) |
| `SSO_AUTO_REGISTER` | `true` | JIT create new users on first SSO sign-in (when `false`, requires existing user or pending invite) |
| `SSO_AUTO_LINK_BY_EMAIL` | `true` | Automatically link unseen `(issuer, sub)` to existing user with matching email |
| `SSO_REQUIRE_VERIFIED_EMAIL` | `true` | Require `email_verified=true` before email linking or JIT creation |
| `SSO_DISABLE_LOCAL_LOGIN` | `false` | Disable local password login/registration/reset once an admin exists |
| `SSO_GROUPS_CLAIM` | `groups` | OIDC claim containing group names |
| `SSO_ALLOWED_GROUPS` | `""` | Optional comma-separated allowlist gating SSO login |
| `SSO_ADMIN_GROUP` | `""` | Optional group name synced to `users.is_admin` (protects last active admin) |
| `SSO_END_SESSION_REDIRECT` | `false` | Redirect to IdP `end_session_endpoint` after Donezo logout & IndexedDB wipe |
| `SSO_RATE_LIMIT_PER_MIN` | `20` | Dedicated per-IP rate limit (req/min, `1`–`600`) for SSO login/callback routes |

---

## Single-Binary Build & Verification

### Build Single Binary (Embedded SPA + Migrations)
```bash
make build
# Produces ./bin/kanban-server (injects release version from exact git tag or VERSION)
./bin/kanban-server version
```

### Lint & Test Suites
```bash
# Go vet + TypeScript & Vite production check
make lint

# Frontend Vitest unit tests (HLC, positioning, reducer, IndexedDB, SyncEngine, Markdown, Timeline, Attachments, Activity, SSO routing)
make test-client

# Backend unit & real PostgreSQL 18 integration tests (with -race across all packages)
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

### 2. Docker Compose + Traefik + GHCR (Recommended for VM Deployments)
Tagging and pushing a release (`v*`) to GitHub triggers [.github/workflows/release-image.yml](.github/workflows/release-image.yml), which verifies `VERSION` consistency, runs Go/client unit tests, and publishes `ghcr.io/<owner>/<repo>:<tag>` (plus `:latest` for stable releases) with the release version baked into both the Go binary and the `/account` UI.

On your VM (with existing PostgreSQL 18, S3-compatible storage, and Traefik):
```bash
# 1. Copy production compose and environment template to your deployment directory
cp deploy/docker-compose.yml /srv/donezo-kanban/docker-compose.yml
cp deploy/.env.prod.example /srv/donezo-kanban/.env
# Edit .env with TRAEFIK_HOST, APP_ORIGIN, DATABASE_URL, DB_NETWORK, and S3_* credentials

# 2. Authenticate to GHCR if your package is private
# echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-username> --password-stdin

# 3. Pull, run one-shot migrations, and start the app
cd /srv/donezo-kanban
docker compose pull && docker compose up -d
docker compose ps
docker exec donezo_kanban /app/kanban-server version
```
- `deploy/docker-compose.yml` uses a dedicated `migrate` init container (`service_completed_successfully`), a zero-dependency `/app/kanban-server healthcheck` probe against `/readyz`, a 27 MiB Traefik body limit on HTTP routes, and a dedicated `/ws` Traefik router without `buffering` so WebSocket upgrades succeed cleanly.
- To upgrade to a new release, bump `APP_VERSION` in `.env` and run `docker compose pull && docker compose up -d`.

### 3. Alternative: Reverse Proxy with HTTPS (Caddy) or Manual Container Build
Copy [deploy/Caddyfile](deploy/Caddyfile) to `/etc/caddy/Caddyfile`, replace `kanban.example.com`, and run `./bin/kanban-server` on `127.0.0.1:8080`:
```bash
APP_ORIGIN=https://kanban.example.com \
SECURE_COOKIES=true \
TRUST_PROXY_HEADERS=true \
LISTEN_ADDR=127.0.0.1:8080 \
METRICS_ADDR=127.0.0.1:9090 \
DATABASE_URL="postgres://kanban_app:PASSWORD@127.0.0.1:5432/kanban?sslmode=disable" \
STORAGE_BACKEND=local \
STORAGE_LOCAL_DIR=/var/lib/donezo-kanban/attachments \
./bin/kanban-server
```
Manual container builds are supported via [deploy/Dockerfile](deploy/Dockerfile):
```bash
docker build -f deploy/Dockerfile --build-arg VERSION=v0.4.0 -t donezo-kanban:v0.4.0 .
```

### 4. Health Checks & Monitoring
- **Liveness**: `GET /healthz` -> `200 {"status":"ok"}`
- **Readiness**: `GET /readyz` -> verifies PostgreSQL ping + live `LISTEN/NOTIFY` dispatcher connectivity (`200` or `503`)
- **Prometheus Metrics**: `GET http://127.0.0.1:9090/metrics` (keep bound to loopback / private network)

---

## Backup & Restore Runbook

### Automated Daily Backup
Run nightly via `cron` or systemd timer using PostgreSQL custom format (`--format=custom`). When using `STORAGE_BACKEND=local`, back up `STORAGE_LOCAL_DIR` alongside the database dump.

```bash
#!/usr/bin/env bash
set -euo pipefail
BACKUP_DIR="/var/backups/donezo-kanban"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

pg_dump --format=custom --no-owner --no-privileges \
  --dbname="$DATABASE_URL" \
  --file="${BACKUP_DIR}/kanban_${STAMP}.dump"

# If using STORAGE_BACKEND=local, also archive attachment blobs:
# tar -C /var/lib/donezo-kanban -czf "${BACKUP_DIR}/attachments_${STAMP}.tar.gz" attachments

# Retain last 14 daily backups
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

# 3. Swap database or point DATABASE_URL (and restore STORAGE_LOCAL_DIR if local), then start kanban-server
systemctl start donezo-kanban
curl -sf http://127.0.0.1:8080/readyz
```
