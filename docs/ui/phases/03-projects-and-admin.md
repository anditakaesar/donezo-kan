# Phase 3: Projects & Admin Console (`02 Projects & Admin`)

## Goal

Design Page **`02 Projects & Admin`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering the Projects workspace home, Project creation/settings modal, and the Instance Admin Console (`users.is_admin === true`).

## Prerequisites & References

- Phases 1–2 complete.
- Read [docs/ui/phases/README.md](./README.md) and [docs/schema.dbml](../../schema.dbml) (`projects`, `project_members`, `users`, `auth_tokens`).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/02-projects-admin.mjs` — Page builder for all 3 frames (`1440 × 900`).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.

## Frame-by-Frame Specification (3 Frames @ `1440 × 900`)

### Frame `02.1 Projects View (/)`
- **Canvas**: Dark charcoal `#1B2025`.
- **Global Top Bar (`52px`, `#14181C`, subtle bottom border `#272E36`)**:
  - Left: **Donezo** small mark + wordmark (`Projects` active underline/pill), plus **`Admin`** nav link with shield icon (visible because current user `Andita Fahmi` has `is_admin = true`).
  - Right: **Sync Status Pill** (`● Synced`), **Notifications Bell** (with red unread dot `3`), **User Menu** (`Andita Fahmi` + circular avatar + chevron).
- **Content Area (`max-width: 1280px`, `padding: 32px 40px`)**:
  - **Toolbar Row**:
    - Left: Dark search input (`340px` wide, `#14181C` fill, `#2E3640` border, `"Search projects..."` + magnifying glass icon).
    - Right: Sort dropdown (`Recently updated ▾`) and primary `+ New project` button (`#1E7F74`).
  - **Projects Grid (3 columns, `gap: 20px`)** — refined dark-teal/slate tiles (`~380 × 176px`, `#22282F` fill, `1px` `#303943` border, `10px` radius, subtle `4px` top teal/slate accent strip — **NO cover photos**):
    1. **`Personal Workspace`** — Description: `"Learning roadmap, side projects, and weekly reading lists."` · Footer: `4 boards` pill · Owner badge · 1 avatar · `⚙` settings icon.
    2. **`Product Engineering`** — Description: `"Donezo v1 release tracking, sync engine QA, and deployment tasks."` · Footer: `3 boards` pill · Admin badge · 4-member avatar stack · `⚙` settings icon.
    3. **`Client Delivery`** — Description: `"Freelance milestones, design handoffs, and client feedback boards."` · Footer: `2 boards` pill · Member badge · 3-member avatar stack.
    4. **`+ Create project`** tile — Dashed border (`#3A4450`), centered `+` circle icon and `"Create project"` label.

### Frame `02.2 Create / Edit Project Modal`
- **Background**: Dimmed `02.1 Projects View` behind `rgba(11, 18, 21, 0.68)` scrim.
- **Centered Light Modal (`520px` wide, `#FFFFFF`, `12px` radius)**:
  - **Header**: `"Project Settings"` (or `"Create Project"` — show `"Project Settings — Product Engineering"` so edit, members shortcut, and owner delete zone are all clearly demonstrated!) + close `×`.
  - **Form Body**:
    - `Project name` input (`Product Engineering`, max `120` chars counter `19 / 120`)
    - `Description` multiline textarea (`Donezo v1 release tracking, sync engine QA, and deployment tasks.`)
    - **Team Access Row** (`#F4F6F8` card strip): `"4 project members · 1 owner, 1 admin, 2 members"` + `"Manage members →"` secondary button (opens `05.1 Members & RBAC Modal`).
  - **Danger Zone** (Owner-only, soft red-tinted box `#FEF2F2`, border `#FECACA`):
    - `"Delete project"` + helper `"Soft-deletes this project and hides all boards inside it."` + `"Delete"` danger outline button.
  - **Footer**: Right-aligned `Cancel` (ghost) + `Save changes` (`#1E7F74`).

### Frame `02.3 Admin Console (/admin)`
- **Canvas**: Dark charcoal `#1B2025` with Global Top Bar (`Admin` nav item highlighted with teal indicator).
- **Header Banner**: Title `"Instance Administration"`, subtitle `"Provision invite-only accounts, issue single-use password reset links, and manage user status. Instance admins do not bypass private board RBAC."` *(explicitly surfacing the least-privilege invariant!)*.
- **Two-Section Clean Layout (`max-width: 1200px`, stacked light cards `#FFFFFF` or sleek light-surface admin panels matching the Hybrid contrast)**:
  1. **Card 1 — Invite New User (`POST /api/admin/invites`)**:
     - Inline form row: `Email address` input (`new.teammate@company.com`) + `Generate invite link` primary button (`#1E7F74`).
     - Generated Result Box (`#F0FDF9`, border `#99F6E4`): Monospace single-use URL `https://donezo.example.com/register?token=dk_inv_9f8a...4c21` + `Copy link` button + subtle badge `"Single-use · Expires in 7 days"`.
  2. **Card 2 — Users Directory (`GET /api/admin/users`)**:
     - Search filter (`Filter users by name or email...`) + count pill (`5 users · 4 active`).
     - Clean table with columns: `User` (avatar + name + email), `Role` (`Instance Admin` / `User`), `Status` (`● Active` green / `● Deactivated` red), `Password Updated`, `Actions`:
       - Row 1: `Andita Fahmi` (`andita@donezo.local`) · `Instance Admin` · `Active` · `You`
       - Row 2: `Maya Pratama` (`maya@donezo.local`) · `User` · `Active` · `Copy reset link` + `Deactivate`
       - Row 3: `Budi Santoso` (`budi@donezo.local`) · `User` · `Active` · `Copy reset link` + `Deactivate` (show an inline copied toast pill `"Reset link copied (1h TTL)"`!)
       - Row 4: `Rina Kusuma` (`rina@donezo.local`) · `User` · `Deactivated` · `Reactivate`

## Verification Checklist

1. Rebuild `docs/ui/donezo-kanban.figcraft` with zero errors.
2. Export PNG previews of `02.1`, `02.2`, and `02.3`.
3. Visually inspect all 3 PNGs with `read_file`:
   - Confirm Project tiles have crisp dark-mode contrast, legible descriptions, and zero cover photos.
   - Confirm `02.2` scrim + light modal contrast matches the Hybrid aesthetic.
   - Confirm `02.3` Admin Console table columns have zero text collision, monospace invite URL fits cleanly, and least-privilege note is clear.
