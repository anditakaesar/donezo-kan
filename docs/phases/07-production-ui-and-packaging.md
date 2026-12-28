# Phase 7: Production UI & Single-Node Packaging

## Goal

Build the polished, responsive, accessible Kanban web application on top of the Phase 6 sync engine, package the compiled Vite SPA directly into the single Go binary via `//go:embed`, provide production reverse-proxy configuration (`Caddyfile`), and write the complete self-hosting operations & backup runbook.

## Deliverables & Files to Create

### 1. Frontend Application (`client/src/`)
- **Auth & Onboarding Views**:
  - `FirstRunSetupPage` (`/setup` when `GET /api/auth/status` reports `initialized: false`)
  - `LoginPage` (`/login`)
  - `RegisterPage` (`/register?token=...` invite redemption, or open signup when enabled)
  - `PasswordResetPage` (`/reset-password?token=...`)
  - `ReauthModal` — Non-destructive inline modal triggered when `401` hits with pending offline outbox ops (`"Re-authenticate to Sync (N pending changes)"` + `"Discard unsynced changes & sign out"`).
- **Admin Console** (visible only when `currentUser.isAdmin`):
  - Generate single-use invite links (copy-to-clipboard).
  - Manage users: generate single-use password reset links, deactivate/reactivate accounts.
- **Workspace Shell**:
  - Sidebar / topbar with Project & Board switcher, project/board creation & settings modals, and Project/Board Member RBAC management modals (role picker `owner`/`editor`/`viewer` + `can_comment` toggle).
  - Live **Sync & Connection Status Pill** (Online/Offline, Leader/Follower indicator, pending outbox count, live WS status) + non-blocking conflict/revocation toasts (`"Updated from newer change"`, `"Board access revoked"`).
  - **Notification Bell & Inbox Drawer**: live unread badge updated over WS `NOTIFICATION` frames, paginated inbox, mark-one / mark-all read, click-through to card.
- **Kanban Board (`@dnd-kit`)**:
  - Horizontal columns (`lists`) with drag-to-reorder columns and cards (`@dnd-kit/core` + `@dnd-kit/sortable`).
  - **Insertion drop indicator bar** rendered during `onDragOver` so intra-column and cross-column drop targets are unmistakable, while emitting the `CARD_MOVED` / `LIST_MOVED` op strictly on `onDragEnd` (preventing outbox spam, per `docs/mvp/retrospective.md`).
  - Read-only mode automatically enforced in UI when `effectiveRole === 'viewer'` (drag disabled, write controls hidden; comments still enabled if `canComment === true`).
  - Quick-add list & quick-add card (works seamlessly offline with client UUIDs).
  - Board search / filter bar (by title, label, assignee, due date).
- **Card Detail Modal**:
  - Inline title editing, due date picker + completion toggle.
  - **Sanitized Markdown description** editor & preview (`react-markdown` with raw HTML disabled and strict URL scheme allowlist `http:`, `https:`, `mailto:` — never `javascript:`).
  - Board **Labels** manager (create/edit/delete colored hex labels) & card label attach/detach toggles.
  - **Assignees** picker (scoped to effective board members).
  - **Checklists (`task_lists` & `tasks`)**: add/rename/delete/reorder checklists and items, toggle completion, assign checklist items, optional linked same-board card badge.
  - **Comments**: append offline comments, sanitized Markdown rendering, author-only edit, author-or-owner delete.

### 2. Single-Binary Packaging & Operations
- `server/internal/web/embed.go` — `//go:embed` of compiled `client/dist` (with build tag or placeholder fallback for dev mode) serving static assets with immutable cache headers for hashed assets and `index.html` SPA fallback for non-`/api` & non-`/ws` routes.
- `Makefile` (or build script) — Targets: `build` (builds `client/` then embeds into `server/` Go binary `./bin/kanban-server`), `test` (unit + Postgres integration + frontend Vitest), `dev-db`, `lint`.
- `deploy/Caddyfile` — Production HTTPS reverse-proxy template (TLS 1.3, HSTS, security headers, WebSocket proxy, request size limits).
- `deploy/Dockerfile` — Multi-stage container build (Node builder -> Go builder -> minimal `distroless`/`alpine` runtime image).
- `README.md` — Complete setup, local dev, production single-node deployment, non-superuser PostgreSQL app role setup, automated `pg_dump --format=custom` backup & restore runbook, and verification guide.

## Key Security & UX Invariants

- Strict XSS protection in Markdown preview: raw HTML tags are never rendered as DOM; `javascript:` / `data:` links in Markdown are stripped/blocked.
- Explicit Logout button executes `POST /api/auth/logout`, broadcasts `LOGOUT` to all open tabs, wipes `kanban_sync_{userId}` via `indexedDB.deleteDatabase`, and navigates to `/login`.
- Smooth live handling of `BOARD_ACCESS_REVOKED` (removes board from view, shows clear notice, redirects to project list) and `BOARD_ROLE_CHANGED` (immediately updates read-only / comment controls without page reload).

## Verification Checklist

1. `npm run build` (`tsc -b && vite build`) and `npm test` pass cleanly in `client/` (including Markdown XSS sanitization unit tests).
2. Full single-binary build (`make build` -> `./bin/kanban-server`) embeds the Vite SPA and passes `go vet ./...`, `go build ./...`, and full `TEST_DATABASE_URL=... go test -race ./...`.
3. End-to-end smoke verification against the compiled single Go binary:
   - First-run bootstrap -> invite second user -> register -> create project & board -> add member.
   - Multi-tab live sync: move/rename cards, edit Markdown descriptions, attach labels, assign users, toggle checklist items, post comments -> verify real-time convergence and live notification delivery.
   - Offline workflow: go offline -> create/edit/reorder cards & comments -> refresh page (persisted in IndexedDB) -> come online -> verify flicker-free convergence.
   - Live RBAC revocation: downgrade or remove a connected user -> verify immediate WS eviction and `403` rejection of stale queued offline ops.
   - Explicit logout clears `kanban_sync_{userId}` from IndexedDB.
