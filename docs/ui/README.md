# Donezo Kanban — UI Design & Frontend Handoff Guide

This directory contains the complete, schema-aligned FigCraft UI design for **Donezo Kanban v1**, built in 7 reproducible phases from [docs/ui/phases/](./phases/README.md), [docs/schema.dbml](../schema.dbml), and [docs/phases/07-production-ui-and-packaging.md](../phases/07-production-ui-and-packaging.md).

---

## 1. Opening & Regenerating the Design File

- **Design File**: [docs/ui/donezo-kanban.figcraft](./donezo-kanban.figcraft) (`7` pages, `29` frames, `5,262` nodes)
- **Builder Scripts**: [docs/ui/scripts/](./scripts/) (`tokens.mjs`, `figcraft-dsl.mjs`, `components.mjs`, `pages/00..06`, `build.mjs`)
- **Exported PNG Previews**: [docs/ui/previews/](./previews/)

### Rebuild & Batch Export All 29 Frames
```bash
node docs/ui/scripts/build.mjs --export
```

### Inspect Document Structure
```bash
flatpak run --filesystem=/home/anditakf/Workspace/donezo-kanban \
  --command=figcraft-cli ai.storyteller.figcraft info docs/ui/donezo-kanban.figcraft
```

---

## 2. Page & Frame Inventory (29 Frames)

| Page | Frames | Resolution | Coverage |
| --- | :---: | --- | --- |
| `00 Design System` | 2 | `1600 × 1200` | Foundations (colors, `lists.color`, `labels.color`, typography, radii) & Core Components |
| `01 Auth & Onboarding` | 4 | `1440 × 900` | `/login`, `/setup`, `/register`, `/reset-password` (email-only, zero SSO) |
| `02 Projects & Admin` | 3 | `1440 × 900` | Projects grid (dark-slate tiles), Project Settings modal, Instance Admin Console (`/admin`) |
| `03 Board Workspace` | 6 | `1440 × 900` | Default board, Create Board, Create List (`lists.color`), Create Card, DnD drop bar, Viewer Read-Only |
| `04 Card Detail` | 6 | `1440 × 900` | Card Overview (`tasks.assignee_user_id` + `linked_card_id`), Markdown Editor (`Write`/`Preview`), Labels, Assignees & Due Date popovers, Comments, `board_events` Actions |
| `05 Workspace Modals & Sync States` | 4 | `1440 × 900` | Members & RBAC (`board_members.can_comment`), Notifications Drawer (5 types), User Preferences & Cache Wipe, Offline/Conflict/401/Revoked states |
| `06 Mobile Responsive` | 4 | `390 × 844` | Mobile Login, Mobile Projects, Mobile Board w/ List Switcher, Mobile Card Detail Sheet |

---

## 3. Tailwind CSS v4 Token Mapping (`@theme`)

Drop these CSS variables into `client/src/index.css` to match [docs/ui/scripts/tokens.mjs](./scripts/tokens.mjs) 1:1:

```css
@import "tailwindcss";

@theme {
  /* Dark Workspace Chrome */
  --color-bg-projects: #1B2025;
  --color-bg-board: #163A36;
  --color-bg-topbar-board: #102A27;
  --color-bg-topbar-app: #14181C;
  --color-bg-tabbar: #13322E;
  --color-bg-tab-active: #1D4A45;
  --color-bg-tile: #22282F;
  --color-bg-tile-border: #303943;

  /* Light Surfaces & Text */
  --color-surface-page: #F8FAFC;
  --color-surface-modal: #FFFFFF;
  --color-surface-subtle: #F4F6F8;
  --color-surface-hover: #EAEFF4;
  --color-border-light: #DCE2E8;
  --color-text-primary: #172B4D;
  --color-text-secondary: #5E6C84;
  --color-text-muted: #8993A4;
  --color-text-inverse: #F1F5F9;
  --color-text-inverse-muted: #94A3B8;

  /* Brand & Semantic Status */
  --color-brand-primary: #1E7F74;
  --color-brand-primary-hover: #17665D;
  --color-brand-accent: #4FD1C5;
  --color-brand-action: #2563EB;
  --color-status-synced: #22C55E;
  --color-status-syncing: #3B82F6;
  --color-status-offline: #F59E0B;
  --color-status-danger: #DC2626;

  /* List Presets (lists.color) */
  --color-list-neutral: #E5E8EC;
  --color-list-warm-stone: #DEDDD7;
  --color-list-soft-rose: #F5C6D4;
  --color-list-soft-sage: #DBE7B5;
  --color-list-soft-sky: #CDE3F5;
  --color-list-soft-amber: #F6E3B4;

  /* Typography */
  --font-sans: "Inter", system-ui, -apple-system, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
}
```

---

## 4. Schema-Driven Guardrails for Frontend Engineers

1. **Do NOT implement v2-deferred UI**: No SSO login button, no username login, no `Stopwatch`, no `Attachment`, no `Custom Field`, no `Archive`, no `Story`/`Project` card-type switcher, no `Board Import`, no `Grid`/`List` view switcher, no list `Active` toggle, and no edit lock icon.
2. **Enforce RBAC in UI & Sync**:
   - Hide write affordances when `effectiveRole === 'viewer'`; disable comment composer unless `can_comment === true`.
   - On `BOARD_ACCESS_REVOKED`, discard board-scoped local IndexedDB state and redirect to `/`.
   - On `401` with queued offline operations, open the non-destructive Re-Auth modal instead of wiping IndexedDB.
   - On explicit `"Sign out & clear local cache"`, call `POST /api/auth/logout` and wipe the per-user IndexedDB database.
