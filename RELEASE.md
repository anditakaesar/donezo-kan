# Release Notes

## v0.4.0 (2027-01-01)

Card quick-action pop-up menu, Done lists with automatic due-date completion and atomic bulk archiving, and repository documentation cleanup.

### New Features & UX Improvements
- **Card Quick-Action Pop-up Menu (`KanbanCard`)**: Replaced the hover/focus `Duplicate` icon button on Kanban cards with a `...` menu button opening a portal-rendered blocky pop-up menu with **Duplicate**, **Archive**, and **Delete** (with confirmation). Automatically flips near the bottom of the viewport and closes cleanly on outside click, `Escape`, scroll, resize, or drag start.
- **Done Lists & Visual Completion Cue (`KanbanColumn`, `KanbanCard`)**: Any list (multiple per board supported) can now be marked as a **Done** list via the list `...` menu (`Mark as Done list` / `Unmark as Done list`), displaying a blocky `Done` badge in the column header. Cards inside a Done list render with a toned-down surface and crossed-out title derived purely from the list's `isDone` state.
- **Auto-Complete Due Dates on Move into Done Lists**: Moving a card with an incomplete due date across lists into a Done list automatically sets `isDueCompleted = true` (with LWW timestamp updates and a `DUE_COMPLETED_CHANGED` card activity entry) on both the optimistic client reducer and the server sync engine, while leaving `isDueCompleted` untouched when moving out.
- **Atomic Bulk Archive for Done Lists (`LIST_CARDS_ARCHIVED`)**: Done lists with active cards expose **Archive all cards (N)** in the list `...` menu (with confirmation). Backed by a single atomic `LIST_CARDS_ARCHIVED` sync operation accepting explicit `{ listId, cardIds }` (deduplicated, max 500) so concurrently moved cards are never archived by mistake, recording `CARD_ARCHIVED` activity entries in one transaction.

### Maintenance & Housekeeping
- **Removed Outdated v1 UI Design Artifacts (`docs/ui/`)**: Removed 51 stale FigCraft v1 design files, generated previews, and handoff docs that had diverged from the current feature set. Authoritative UI design rules remain documented in `AGENTS.md`.
- **Funding Configuration**: Added `.github/FUNDING.yml` for Ko-fi sponsorship support.

### Database Migrations Added
- `00011_list_done_and_bulk_archive.sql` — Adds `'LIST_CARDS_ARCHIVED'` to the `board_event_type` enum and adds per-field LWW columns (`is_done`, `is_done_hlc`, `is_done_actor_id`) to `lists` with baseline backfill (fully reversible).

---

## v0.3.0 (2026-12-29)

Seamless rich Markdown card descriptions, 1-click offline-first card duplication, per-user project arrangement & pinning, and Kanban drag-and-drop fixes.

### New Features & UX Improvements
- **Seamless Rich Markdown Description Editor (`@mdxeditor/editor` + `remark-gfm`)**: Replaced the split Write/Preview description textarea with a lazy-loaded, always-editable inline MDXEditor canvas that blends directly into the card detail body (zero outer box, `Edit`, or `Save`/`Cancel` clutter). Includes a focus-revealed formatting toolbar, live Markdown shortcuts (`#`, `-`, `>`, `` ``` ``), Rich Text / Source toggle, GFM tables/strikethrough/checklists, CodeMirror fenced code blocks, debounced + blur/close/`Ctrl+Enter` auto-save, live remote sync, and paste/drop/toolbar image uploads while keeping raw HTML disabled and URLs/images strictly allowlisted.
- **1-Click Offline-First Card Duplication**: Added instant card duplication from both the `KanbanCard` hover/focus action and the `CardDetailModal` Actions sidebar (opening the new copy automatically from the modal). Backed by a single atomic `CARD_DUPLICATED` sync operation (`OpsMaxBodyBytes` raised to `512 KiB`) that places a minimal copy (`"{title} (Copy)"` truncated safely to `<= 200` runes, description, active labels, unchecked checklists/tasks, and custom field groups/fields; omitting dates, assignees, comments, attachments, and history) directly below the source card with a single activity log entry.
- **Per-User Project Arrangement, Pinning & Persisted Sort Mode**: Added `PUT /api/projects/order` and `PUT /api/projects/{projectId}/pin` plus persisted `projectsSortMode` (`custom` | `updated` | `name`) on `/api/auth/me/preferences`. On `ProjectsPage`, every accessible project (including for board-only members) features a 1-click Pin/Unpin toggle (rendering a **Pinned** section above **Other projects** when any project is pinned) and dedicated `@dnd-kit` drag handles for within-section custom reordering (disabled during active search; dragging from `updated`/`name` auto-switches to `custom`).

### Bug Fixes
- **Fixed First-List Card Drag Visual Jump (`BoardWorkspacePage`)**: Conditionally mounted only the active mobile (`< md`) or desktop (`>= md`) Kanban layout inside `<DndContext>` using `window.matchMedia('(min-width: 48rem)')`, preventing hidden mobile columns from registering duplicate `display: none` `(0, 0)` `useSortable` refs for the first list. Also fixed same-list bottom-drop insertion indexing when dropping a card over a list container.

### Database Migrations Added
- `00009_card_duplicated_event.sql` — Adds `'CARD_DUPLICATED'` to the `board_event_type` enum.
- `00010_user_project_preferences.sql` — Creates `user_project_preferences(user_id, project_id, position, is_pinned, pinned_at, updated_at)` and adds `user_preferences.projects_sort_mode` (`DEFAULT 'custom'`, fully reversible).

---

## v0.2.0 (2026-12-28)

Theme selection with dark modes, per-project backgrounds, inline paste-to-attach images, mobile navigation & canvas UX upgrades, and full-stack Audit Round 2 security and sync hardening.

### New Features & UX Improvements
- **Professional Theme Palette + 2 Dark Modes**: Added 6 browser-persisted themes (`Executive Slate` default, `Nordic Frost`, `Warm Alabaster`, `Forest Harbor`, plus dark modes `Obsidian Carbon` and `Midnight Indigo`) accessible from both the TopBar quick palette menu and `/account` → Preferences (`Appearance & Theme`), synced across tabs with zero-flash CSP-safe initialization.
- **Per-Project Background Color**: Added reversible migration `00008_project_background.sql` (`projects.background_color`) with strict `#RRGGBB` backend validation, a `ProjectBackgroundPicker` (Theme Default + 10 curated swatches + custom color picker), blocky mini-Kanban cover artwork on project list cards, automatic light/dark toolbar contrast on the board canvas, and a quick **Project Background** action in the board `...` menu.
- **Expanded 12 List Color Presets**: Expanded Kanban list column color options from 6 to 12 curated tones (`Neutral`, `Warm Stone`, `Soft Rose`, `Soft Coral`, `Soft Amber`, `Soft Sage`, `Soft Mint`, `Soft Teal`, `Soft Sky`, `Soft Periwinkle`, `Soft Lavender`, `Soft Slate`) with matching light/dark-mode CSS variables and a 6×2 swatch grid.
- **Inline First-Party Images & Paste-to-Attach**: Paste (`Ctrl+V` / `Cmd+V`), drag-and-drop, or pick PNG/JPG/WebP/GIF images directly inside **Card Descriptions** and **Comments** (new & edit) when online, auto-uploading as regular card attachments and rendering strictly allowlisted first-party `/api/boards/<uuid>/cards/<uuid>/attachments/<uuid>/download?inline=1` URLs with click-to-lightbox and an **Insert** button on existing image attachments.
- **Click-and-Drag Horizontal Board Canvas Scrolling**: Left-click and drag empty space around/below columns on the desktop board canvas to pan horizontally without interfering with `@dnd-kit` card/list dragging.
- **Fixed "Boards" Header Navigation & Mobile UI Polish**: Replaced the single-board short-circuit with a grouped **Jump to Board** switcher (jumping directly only when 1 project has 1 board), added a blocky `< md` mobile navigation menu, collapsed mobile board filters into a toggleable drawer, and refined mobile Timeline and Account layouts.

### Security, Sync & Reliability Fixes (Audit Round 2 — [`docs/security-audit.md`](docs/security-audit.md))
- **Slow-POST DoS & Keep-Alive Deadline Hardening (`S1`)**: Set both `SetReadDeadline` and `SetWriteDeadline` on `/api/*` routes (`30s` standard, `2m` attachments), cleared both on return for keep-alive sockets, and cleared residual deadlines prior to `GET /ws` upgrade.
- **URL Sanitizer Hardening (`S2`)**: Blocked WHATWG backslash and ASCII control-character normalization bypasses (`/\evil.com`, `/\t/evil.com`) in `sanitizeMarkdownUrl` and `sanitizeNextPath`.
- **Quota & RBAC Concurrency Hardening (`S3`, `S4`, `B3`, `B6`, `B8`)**: Upgraded parent locks to `FOR NO KEY UPDATE` to enforce `ATTACHMENT_MAX_PER_CARD` and `MaxCustomFieldsPerGroup` under contention; enforced `users.is_deactivated = false` inside `ResolveBoardAccess` and `ResolveProjectRole`; enforced canonical parent-to-child row-lock ordering (`cards -> custom_field_groups -> custom_fields`) to eliminate deadlocks; validated `startDate <= dueDate` after per-field LWW merge; and wrapped `UpdateProject` in `db.WithTx` with `FOR UPDATE`.
- **Offline-First Sync Engine Reliability (`B1`, `B2`, `B4`, `B5`)**: Guarded outbox flush gap catch-up against skipping remote events or resurrecting revoked boards; added cross-tab `AUTH_RESUMED` broadcast to fix multi-tab re-auth deadlocks; observed incoming remote & cross-tab HLCs for LWW causality; prevented stale `refreshBoardSnapshot` calls from regressing `lastSeq`; and guarded `runFlushLoop` against post-`stop()` IndexedDB writes.
- **`CardDetailModal` Editor Fixes (`B7`)**: Prevented remote WebSocket updates from clobbering active description/title drafts, prevented cross-card upload leaks on linked-card navigation, fixed JS `$`-pattern expansion on filenames containing `$`, and prevented non-image drops from navigating the browser tab away.
- **CI Release Pipeline Hardening (`S5`)**: Added top-level `permissions: { contents: read }`, pinned all 7 GitHub Actions in `.github/workflows/release-image.yml` to verified 40-char commit SHAs, and added a `postgres:18-alpine` service container with `TEST_DATABASE_URL` so all Go integration tests run before publishing GHCR images.

### Database Migrations Added
- `00008_project_background.sql` — Adds nullable `projects.background_color text` (fully reversible).

---

## v0.1.1 (2026-12-28)

Production container deployment, automated GHCR image releases, and runtime healthcheck hardening.

### Changes
- **Tag-Triggered GHCR Container Workflow (`.github/workflows/release-image.yml`)**: Pushing a `v*` tag (or running `workflow_dispatch`) validates `VERSION` and `client/package.json` consistency, runs Go `vet`/unit tests and client Vitest/build checks, and builds & pushes `linux/amd64` images to `ghcr.io/<owner>/<repo>:<tag>` (plus `:latest` for stable releases) with the release version baked into both the Go binary and the `/account` UI.
- **Zero-Dependency `kanban-server healthcheck` Subcommand**: Added a lightweight `healthcheck` CLI probe (`--path` default `/readyz`, `--timeout` default `3s`) so container healthchecks work without `curl`, `wget`, or a shell in the runtime image.
- **Production Docker Compose & Traefik Setup (`deploy/docker-compose.yml`, `deploy/.env.prod.example`)**:
  - Dedicated `migrate` init container (`depends_on: condition: service_completed_successfully`).
  - Hardened runtime (`user: 1000:1000`, `cap_drop: [ALL]`, `no-new-privileges:true`, `/app/kanban-server healthcheck`).
  - External `proxy` + DB/S3 networks with explicit `traefik.docker.network=proxy`, `crowdsec@file`, `cloudflare` TLS certresolver, HSTS, `27 MiB` upload cap (`28311552` bytes) on HTTP routes, and a dedicated `/ws` Traefik router without `buffering` so WebSocket upgrades succeed cleanly.
- **Docker Build Hardening (`.dockerignore`, `deploy/Dockerfile`)**: Excluded local dev artifacts and `.env*` files from build contexts, added OCI image labels, `0755` binary/app permissions, and built-in `HEALTHCHECK`.

---

## v0.1.0 (2026-12-28)

Initial release of **Donezo Kanban** — a self-hosted, multi-user, offline-first Kanban web application compiled into a single Go binary (embedded Vite/React SPA + REST API + multiplexed WebSockets) backed by PostgreSQL 18.

---

### Highlights

#### Core Kanban & Offline-First Sync Engine
- **Projects & Boards**: Multi-project organization with drag-and-drop lists and cards (`@dnd-kit`), Markdown descriptions and comments (sanitized, raw HTML disabled), checklists (`task_lists` and `tasks`), color labels, assignees, search/filtering, and live in-app notifications (assignments, comments, `@mentions`, due-soon reminders, and board invites).
- **Offline-First Sync Architecture**:
  - Client-generated UUID primary keys for all offline-creatable entities.
  - Packed 64-bit Hybrid Logical Clocks (HLC) with server-side future-skew clamping (`<= serverNow + 5s`), per-field LWW on scalars, LWW-Element-Set on `card_labels`/`card_assignees`, and delete-wins tombstones.
  - Fractional positioning (`DefaultGap = 65536`) with transparent rebalancing without bumping `placement_hlc`.
  - Per-user IndexedDB (`kanban_sync_{userId}`), Web Locks leader election, `BroadcastChannel` multi-tab coordination, atomic flicker-free outbox commits, and `410 Gone` snapshot resync preserving queued offline edits.
  - Non-destructive `401` handling: pauses sync and prompts inline password or SSO re-authentication when unsynced local ops exist.
- **Multiplexed Real-Time Sync**: Single `GET /ws` WebSocket per leader tab backed by PostgreSQL wake-up-only `LISTEN/NOTIFY` (`board_events`, `control_events`, `notification_events`) — no Redis or NATS required.

#### Extended Workflow Features
- **Archived Cards**: Soft-archive cards off the main board, browse/search them in the Archived Cards drawer with read-only detail views, and restore them in one click.
- **Timeline / Gantt View**: Toggle between Kanban Board and Timeline views to visualize cards with `start_date` and `due_date` across Day, Week, and Month zoom levels alongside an unscheduled-cards sidebar.
- **Card Action History**: Append-only per-card audit trail tracking creations, list moves, comments, field/date edits, labels, assignees, checklists, archive/restore events, and attachment changes with category filters and pagination.
- **File Attachments (Online-Only REST)**:
  - Pluggable **Local Volume** (`STORAGE_BACKEND=local`) and **S3-compatible object storage** (`STORAGE_BACKEND=s3`, pure Go stdlib AWS SigV4 with short-lived presigned GET URLs).
  - Enforces extension + magic-byte allowlisting, safe raster previews + lightbox (`PNG`, `JPEG`, `WebP`, `GIF`), configurable size and per-card caps, streaming SHA-256 verification, and GC blob cleanup.
- **Custom Field Groups**: Offline-first custom field groups on cards with drag-and-drop group ordering, free-text fields, `Show on front of card` card-face badges, and board-scoped **copy-on-attach Base Group templates**.

#### Authentication, OIDC SSO & Access Control
- **Local Auth & Account Management**: Argon2id password hashing (OWASP baseline, timing-safe dummy verification), 32-byte CSPRNG opaque SHA-256 hashed session cookies (`__Host-kanban_session`), invite-only onboarding (`ALLOW_OPEN_SIGNUP=false` default), single-use invite and password-reset tokens (no mandatory SMTP), and a self-service Account page (profile, password rotation, active device session management, notification preferences).
- **OpenID Connect (OIDC) SSO**: Pure Go stdlib OIDC Discovery, Authorization Code + PKCE (`S256`), JWKS cryptographic verification (`RS256/384/512`, `PS256/384/512`, `ES256/384/512`, `EdDSA`), `/userinfo` fallback, confidential and public PKCE-only clients, JIT provisioning & verified-email linking, group allowlist & admin group sync, optional local-login disable, and optional RP-Initiated Logout.
- **Hierarchical RBAC & Live Revocation**: `project_members` (`owner`/`admin` inherit board `owner`; regular members require explicit `board_members` rows). `users.is_admin` manages instance users only and never bypasses private project/board RBAC. Role changes, membership removals, deactivations, and session revocations immediately push `control_events` to evict active WebSockets.

#### Security & Hardening
- Layered CSRF protection (`Sec-Fetch-Site` + strict `Origin` match + `X-CSRF-Protection: 1`) and strict `GET /ws` `Origin` verification.
- Strict security headers (CSP including `object-src 'none'` and dynamic `S3_PUBLIC_ENDPOINT` `img-src`, HSTS, `Referrer-Policy: no-referrer` on auth paths) and composite `(id, board_id)` database foreign keys.
- Full-stack defensive security audit completed ([`docs/security-audit.md`](docs/security-audit.md)) with all findings remediated prior to release:
  - O(1) memory streaming RFC 8259 JSON attachment validator with nesting depth cap.
  - Canonical parent-to-child share-lock guards preventing mutations to comments, task lists, and tasks on archived cards.
  - Strict OIDC `/userinfo` `sub` validation (OIDC Core §5.3.4) and fail-closed group resolution.
  - Non-redirecting `S3Store` HTTP client and upload-route-aware `deploy/Caddyfile` body limits.
  - RFC 5987 `Content-Disposition` encoding, dedicated per-IP SSO rate limiter (`SSO_RATE_LIMIT_PER_MIN`), and local `.tmp` upload staging with startup stale-file cleanup.

---

### Database Migrations Included

Embedded via `goose` (applied automatically on server startup or via `./bin/kanban-server migrate`):

1. `00001_initial_schema.sql` — Core users, sessions, tokens, projects, boards, sync entities, events, and notifications.
2. `00002_due_soon_and_gc_indexes.sql` — Due-soon reminder deduplication and GC retention indexes.
3. `00003_archived_cards_and_start_date.sql` — Card soft-archiving (`archived_at`) and `start_date` for Timeline view.
4. `00004_card_activities.sql` — Append-only card action history (`card_activities`).
5. `00005_card_attachments.sql` — Card attachments metadata and deferred blob deletion queue (`pending_blob_deletions`).
6. `00006_custom_field_groups.sql` — Base custom field group templates, card custom field groups, and custom fields.
7. `00007_sso_identities.sql` — OIDC `user_identities` and single-use `sso_auth_states`.

---

### Deployment & Quick Start

- **Prerequisites**: PostgreSQL 18 (`postgres:18-alpine`), Go 1.27+, and Node.js 22+ (for building from source).
- **Single-Binary Build**:
  ```bash
  make build
  # Produces ./bin/kanban-server with embedded SPA and SQL migrations
  ```
- **Container Build**:
  ```bash
  docker build -f deploy/Dockerfile -t donezo-kanban:v0.1.0 .
  ```
- **Health & Observability**: `GET /healthz`, `GET /readyz`, and loopback Prometheus `GET /metrics` (`METRICS_ADDR`, default `127.0.0.1:9090`).
- See [`README.md`](README.md) and [`.env.example`](.env.example) for the complete configuration reference, Caddy reverse proxy setup, and backup/restore runbook.
