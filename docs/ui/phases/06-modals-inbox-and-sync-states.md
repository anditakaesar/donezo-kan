# Phase 6: Workspace Modals, Inbox & Sync States (`05 Workspace Modals & Sync States`)

## Goal

Design Page **`05 Workspace Modals & Sync States`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering the remaining production v1 workflows specified in [docs/schema.dbml](../../schema.dbml) (`project_members`, `board_members`, `notifications`, `user_preferences`) and [07-production-ui-and-packaging.md](../../phases/07-production-ui-and-packaging.md): hierarchical RBAC member management, the live Notifications Inbox drawer, User Preferences & safe logout, and all offline-first sync/conflict/re-auth/revocation UX states.

## Prerequisites & References

- Phases 1–5 complete.
- Read [docs/ui/phases/README.md](./README.md), [docs/schema.dbml](../../schema.dbml), and Section 4 & Section 7 of [docs/production-architecture.md](../../production-architecture.md).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/05-modals-sync-states.mjs` — Page builder for all 4 frames (`1440 × 900`).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.

## Frame-by-Frame Specification (4 Frames @ `1440 × 900`)

### Frame `05.1 Members & RBAC Modal`
- **Background**: Dimmed `03.1 Board Default View` behind scrim.
- **Centered Light Modal (`660px` wide, `#FFFFFF`, `12px` radius)**:
  - **Header**: `"Members & Access — Get To Work"` + close `×`
  - **Top Tabs**: **`Board Members (4)`** (active) | `Project Members (5)`
  - **Add Member Bar**: Search/select user input (`Add existing workspace user by name or email...`) + Role dropdown (`Editor ▾`) + `Add` primary button (`#1E7F74`).
  - **Inherited Access Section** (subtle `#F8FAFC` group):
    - Eyebrow `"INHERITED FROM PROJECT (OWNER / ADMIN)"`
    - Row 1: `Andita Fahmi` (`andita@donezo.local`) · Locked pill `Project Owner → Board Owner` (cannot be downgraded here)
    - Row 2: `Dina Wijaya` (`dina@donezo.local`) · Locked pill `Project Admin → Board Owner`
  - **Explicit Board Members Section (`board_members`)**:
    - Eyebrow `"EXPLICIT BOARD ACCESS"`
    - Row 3: `Maya Pratama` · Role dropdown `Editor ▾` (`owner` / `editor` / `viewer`) · `Remove` icon button
    - Row 4: `Siti Rahma` · Role dropdown `Viewer ▾` · **Inline toggle switch `Can comment` ON (`board_members.can_comment`)** · `Remove` icon button
  - **Footer Note**: `"Removing a member or downgrading a role immediately updates active WebSocket sessions."`

### Frame `05.2 Notifications Inbox Drawer`
- **Background**: `03.1 Board Default View` with top-right Bell icon highlighted active.
- **Right Slide-Over Drawer (`400px` wide × full height below topbar `848px`, `#FFFFFF`, left shadow)**:
  - **Header**: `"Notifications"` + unread pill `3 unread` + `"Mark all read"` link button + `×`.
  - **Filter Pills**: `All` (active) | `Unread`.
  - **All 5 `notification_type` Variants Represented**:
    1. *(Unread — subtle `#F0FDF9` tint + `#1E7F74` dot)* **`card_assigned`**: `"Maya Pratama assigned you to **Learn basics of User Interface**"` · `Get To Work · 4m ago`
    2. *(Unread)* **`card_mentioned`**: `"Budi Santoso mentioned you in **Fix WebSocket reconnect jitter**"` · `Get To Work · 22m ago`
    3. *(Unread)* **`card_commented`**: `"Maya Pratama commented on **Learn basics of User Interface**"` · `Get To Work · 1h ago`
    4. *(Read — white surface)* **`card_due_soon`**: `"**Learn Rust through quizzes** is due in 24 hours"` · `Get To Work · 3h ago`
    5. *(Read)* **`board_invited`**: `"Andita Fahmi added you as **Editor** to **Release v1**"` · `Product Engineering · Yesterday`
  - **Footer**: `"Load older notifications"` pagination button (`GET /api/notifications?cursor=...`).

### Frame `05.3 User Preferences & Account Modal`
- **Background**: Dimmed `03.1 Board Default View` behind scrim.
- **Centered Light Modal (`520px` wide, `#FFFFFF`, `12px` radius)**:
  - **Header**: `"Account & Preferences"` + `×`
  - **Profile Strip** (`#F4F6F8` rounded card): Large `48px` avatar `AF`, `"Andita Fahmi"`, `"andita@donezo.local"`, pill `Instance Admin`.
  - **Notification Preferences (`user_preferences`)**:
    - Toggle row 1: **`Subscribe to own cards`** (`subscribe_to_own_cards`: ON) — `"Receive updates when teammates modify or comment on cards you created."`
    - Toggle row 2: **`Subscribe when commenting`** (`subscribe_when_commenting`: ON) — `"Automatically follow cards after posting a comment."`
    - Dropdown row 3: **`Language / Locale`** (`locale`: `English (en) ▾`).
  - **Session & Local Cache Section**:
    - Info text: `"Offline cache is stored per-user in IndexedDB (kanban_sync_...). Signing out clears local cache from this browser."`
    - Explicit Danger Outline Button: **`Sign out & clear local cache`** (`POST /api/auth/logout` + IndexedDB wipe).
  - **Footer**: `Cancel` + `Save preferences` (`#1E7F74`).

### Frame `05.4 Offline, Sync & Revocation States Showcase`
- Uses a clean **2-zone composition** inside `1440 × 900` so all 4 critical offline-first runtime states from Phase 6/7 are unmistakably specified for frontend engineers:
  - **Underlying Board Canvas (Top + Left)**:
    - Top bar shows the **Amber Offline Sync Pill** (`● Offline · 3 pending · Leader Tab`) + a slim non-blocking **Offline Banner** (`#FEF3C7` tint, `#92400E` text): `"You're offline — edits are saved locally in IndexedDB and will sync automatically when reconnected."`
    - Board cards show a subtle small amber cloud/clock icon on locally queued optimistic cards (`"3 pending changes"`).
    - Bottom-left floating **Non-Blocking LWW Conflict Toast** (`#1E293B` dark toast with `#3B82F6` info accent): `"Updated from newer change — 'Learn basics of User Interface' title synced from Maya."`
  - **Foreground Center-Left Card (`440px` wide) — `401` Non-Destructive Re-Auth Modal**:
    - Header amber badge: `"Session Expired · 3 Unsynced Changes Protected"`
    - Title: `"Re-authenticate to sync"`
    - Subtitle: `"Your session expired while offline. Sign in again to flush 3 queued changes without losing your work."`
    - Fields: Locked `Email` (`andita@donezo.local`) + `Password` input
    - Primary CTA: `"Sign in & resume sync"` (`#1E7F74`)
    - Destructive Secondary Link: `"Discard 3 unsynced changes & sign out"` (red `#DC2626`)
  - **Foreground Right Overlay Card (`380px` wide) — `BOARD_ACCESS_REVOKED` Notice**:
    - Red shield icon + Title `"Board access revoked"`
    - Body: `"Your permissions for 'Get To Work' were removed by a project owner. Any unsynced local edits to this board were discarded."`
    - CTA: `"Return to Projects"` (`#1E7F74`).

## Verification Checklist

1. Rebuild `docs/ui/donezo-kanban.figcraft` with zero errors.
2. Export PNG previews of all 4 frames (`05.1`–`05.4`).
3. Visually inspect all 4 PNGs with `read_file`:
   - Confirm `05.1` distinguishes inherited Project Owner/Admin rows from explicit Board Member rows and displays the `Can comment` toggle on Viewer rows.
   - Confirm `05.2` displays all 5 `notification_type` variants cleanly with clear unread/read hierarchy.
   - Confirm `05.3` maps 1:1 to `user_preferences` and explicitly notes local IndexedDB cache wipe on sign out.
   - Confirm `05.4` presents all 4 sync/revocation states (Offline banner + pill, Conflict toast, 401 Re-Auth modal, Board Access Revoked card) with zero overlap or clutter.
