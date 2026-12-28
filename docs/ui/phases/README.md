# Donezo Kanban — FigCraft UI Design Phases (Phases 1–7)

This directory breaks the **Donezo Kanban** FigCraft design build into **7 bite-sized, sequential, visually verifiable phases**, producing [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) strictly aligned with:

- Database schema: [docs/schema.dbml](../../schema.dbml)
- Go domain models: [server/internal/model/model.go](../../../server/internal/model/model.go)
- Frontend & security spec: [docs/phases/07-production-ui-and-packaging.md](../../phases/07-production-ui-and-packaging.md)

---

## Execution Protocol for Agents

1. **Execute phases strictly in order (`Phase 1` -> `Phase 7`)**. Each phase builds on the shared tokens and helper modules established in Phase 1.
2. **Read `docs/ui/phases/README.md` + the target phase file** before generating or modifying any FigCraft nodes.
3. **Keep the FigCraft build reproducible**: organize page builders cleanly under `docs/ui/scripts/` (one module per page + shared `tokens.mjs` / `components.mjs`) so any phase can rebuild `docs/ui/donezo-kanban.figcraft` deterministically via `figcraft-cli` (or FigCraft MCP).
4. **Visually verify every frame**: at the end of every phase, export PNG previews of all frames created/modified in that phase and inspect every PNG visually (`read_file`) to catch clipped text, overlap, contrast issues, or spacing drift before finishing the phase.
5. **Pause at the end of each phase** with the verification results and preview summary before starting the next phase (unless instructed to continue).

---

## Phase Roadmap

| Phase | Plan Document | FigCraft Page | Frames | Milestone |
| :---: | --- | --- | :---: | --- |
| **1** | [01-tooling-and-design-system.md](./01-tooling-and-design-system.md) | `00 Design System` | 2 (`1600×1200`) | Configure FigCraft Flatpak MCP plugin, inspect `figcraft-cli` schema, scaffold modular builder scripts, build color/type tokens & core component library. |
| **2** | [02-auth-and-onboarding.md](./02-auth-and-onboarding.md) | `01 Auth & Onboarding` | 4 (`1440×900`) | Centered-card Auth flows on deep-teal geometric backdrop: Login, First-Run Setup (`/setup`), Invite Register (`/register`), Password Reset (`/reset-password`). |
| **3** | [03-projects-and-admin.md](./03-projects-and-admin.md) | `02 Projects & Admin` | 3 (`1440×900`) | Projects Grid (dark-teal/slate tiles w/ `description`), Create/Edit Project modal, Instance Admin Console (`/admin`) for invites & user management. |
| **4** | [04-board-workspace.md](./04-board-workspace.md) | `03 Board Workspace` | 6 (`1440×900`) | Kanban Board Default, Adding New Board, Adding New List (`lists.color`), Adding New Card, Drag-and-Drop Insertion Indicator, Viewer Read-Only State. |
| **5** | [05-card-detail-and-popovers.md](./05-card-detail-and-popovers.md) | `04 Card Detail` | 6 (`1440×900`) | Card Detail Overview (Checklists + per-task assignees + linked card chip), Markdown Editor (Write/Preview + toolbar), Labels Popover, Assignees & Due Date Popovers, Comments Tab, Actions History Tab (`board_events`). |
| **6** | [06-modals-inbox-and-sync-states.md](./06-modals-inbox-and-sync-states.md) | `05 Workspace Modals & Sync States` | 4 (`1440×900`) | Project/Board Members RBAC Modal (`can_comment`), Notifications Inbox Drawer (5 types), User Preferences Modal, Offline/Sync/Conflict Toast/401 Re-Auth/Revoked Showcase. |
| **7** | [07-mobile-responsive-and-qa.md](./07-mobile-responsive-and-qa.md) | `06 Mobile Responsive` | 4 (`390×844`) | Mobile Login, Mobile Projects, Mobile Board w/ List Switcher, Mobile Card Detail Sheet, full 29-frame batch PNG visual QA, and frontend handoff `docs/ui/README.md`. |

---

## Locked Design Decisions & Non-Negotiable Invariants

1. **Donezo Workspace Aesthetic**:
   - Deep charcoal/forest-teal workspace chrome paired with crisp light pastel-tinted columns (`lists.color`), pure white cards, and bright light modals.
   - Brand name: **Donezo**.
   - Auth pages use a **centered white card on a deep-teal vector geometric backdrop** (no split-screen stock photos).
   - Project cards use **refined dark-teal/slate tiles** with `name`, 2-line `description`, board count, and member avatars (no cover images).
2. **Strict `schema.dbml` v1 Alignment — DO NOT INCLUDE Unbacked v2 Widgets**:
   - **Never include**: `Log in with SSO`, `"username"` login label (email-only), `Project` vs `Story` card type toggles, `Stopwatch`, `Attachment`, `Custom Field`, `Archive`, per-card `Subscribe`, `Board Import`, `Grid / List` view switcher, list `Active` type toggle, or edit-mode lock icon.
   - **Always include real v1 schema fields**: `lists.color`, `cards.due_date` + `is_due_completed`, `tasks.assignee_user_id`, `tasks.linked_card_id`, `board_members.can_comment`, `user_preferences`, `notifications` (5 enum types), and `Actions` history backed by `board_events`.
3. **Navigation & Sync Chrome**:
   - Full-width top header + horizontal board tabs (maximizing horizontal Kanban space).
   - Compact **Sync Status Pill** in the top-right header next to Notifications Bell & User Menu.
   - Subtle **Read-Only** badge in the board toolbar when `effectiveRole === 'viewer'`.
   - **Admin Console** entry in the top header (when `is_admin === true`) and inside the User Menu.
4. **Cards & Markdown**:
   - Board cards are **clean and scannable** (label pills, title, due-date chip, checklist progress bar, compact description/comment icons, assignee avatars — no raw URL/body dump).
   - Description editor uses **Write / Preview tabs + quick-format Markdown toolbar** (strictly sanitized Markdown, never raw HTML).

---

## Master Design Tokens Reference

All phases must pull exact values from `docs/ui/scripts/tokens.mjs`:

### Colors
| Token | Hex / Value | Usage |
| --- | --- | --- |
| `bg.projects` | `#1B2025` | Projects & Admin canvas background |
| `bg.board` | `#163A36` | Active Kanban board canvas (deep forest teal) |
| `bg.topbar.board` | `#102A27` | Global header on board view |
| `bg.topbar.app` | `#14181C` | Global header on projects/admin view |
| `bg.tabbar` | `#13322E` | Horizontal board tabs strip |
| `bg.tab.active` | `#1D4A45` | Active board tab fill (accent underline `#4FD1C5`) |
| `bg.tile` | `#22282F` | Project tile card surface (`border: #303943`) |
| `bg.scrim` | `rgba(11, 18, 21, 0.68)` | Modal / drawer backdrop overlay |
| `surface.modal` | `#FFFFFF` | Modals, cards, popovers, auth card |
| `surface.subtle` | `#F4F6F8` | Sidebar buttons, comment bubbles, subtle input fills |
| `surface.hover` | `#EAEFF4` | Hover state on light controls |
| `border.light` | `#DCE2E8` | Card borders, dividers, light inputs |
| `text.primary` | `#172B4D` | Primary text on light surfaces |
| `text.secondary` | `#5E6C84` | Secondary metadata on light surfaces |
| `text.muted` | `#8993A4` | Placeholders, timestamps, subtle icons |
| `text.inverse` | `#F1F5F9` | Primary text on dark workspace chrome |
| `text.inverseMuted` | `#94A3B8` | Secondary text on dark workspace chrome |
| `brand.primary` | `#1E7F74` | Primary CTA teal-green (`hover: #17665D`) |
| `brand.action` | `#2563EB` | Links, focus rings, DnD drop insertion bar |
| `status.synced` | `#22C55E` | Online/Synced dot, completed due date |
| `status.syncing` | `#3B82F6` | Syncing / flushing ops |
| `status.offline` | `#F59E0B` | Offline / pending ops warning, due soon |
| `status.danger` | `#DC2626` | Overdue, Delete, Revoked access, Deactivated |

### List Column Presets (`lists.color`)
| Name | Column Fill | Header Dot |
| --- | --- | --- |
| Neutral (`Triage`) | `#E5E8EC` | `#64748B` |
| Warm Stone (`In Progress`) | `#DEDDD7` | `#78716C` |
| Soft Rose (`Blocked`) | `#F5C6D4` | `#E11D48` |
| Soft Sage (`Done`) | `#DBE7B5` | `#65A30D` |
| Soft Sky (`Review`) | `#CDE3F5` | `#0284C7` |
| Soft Amber (`Backlog`) | `#F6E3B4` | `#D97706` |

### Label Swatch Presets (`labels.color`)
`#0F62A5` (Blue) · `#C9D24B` (Lime) · `#EB8921` (Orange) · `#66BD7B` (Green) · `#00AEAC` (Teal) · `#1592C4` (Cyan) · `#8B5CF6` (Violet) · `#E11D48` (Crimson)

### Typography (`Inter` / Sans + `JetBrains Mono`)
- `display`: `24px / 32px`, Bold (`700`) — Auth headings, brand hero
- `h1`: `20px / 28px`, SemiBold (`600`) — Page & modal titles
- `h2`: `15px / 22px`, SemiBold (`600`) — Section headers
- `listHeader`: `14px / 20px`, SemiBold (`600`) — Kanban list titles
- `cardTitle`: `14px / 20px`, SemiBold (`600`) — Kanban card titles
- `body`: `13px / 20px`, Regular (`400`) — Descriptions, comments, tables
- `control`: `13px / 18px`, Medium (`500`) — Buttons, inputs, tabs
- `micro`: `11px / 14px`, SemiBold (`600`) — Label pills, section eyebrows (`ADD TO CARD`), badges
- `mono`: `12px / 18px`, Regular (`400`) — Invite/reset URLs, Markdown syntax, sync seq debug

### Standard Geometry
- Desktop Frame: `1440 × 900` (horizontal gap between sibling frames on a page: `120px`)
- Mobile Frame: `390 × 844` (horizontal gap: `80px`)
- Top Header Height: `52px` · Board Tab Strip Height: `42px` · Board Filter Toolbar Height: `48px`
- Kanban Column Width: `292px` · Column Gap: `16px` · Card Padding: `12px` · Radii: Card `8px`, Column `10px`, Modal `12px`, Button/Input `6px`, Pill `999px`
