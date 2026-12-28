# Phase 4: Kanban Board Workspace (`03 Board Workspace`)

## Goal

Design Page **`03 Board Workspace`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering the primary Kanban board canvas, all inline creation flows (Board, List with `lists.color` picker, Card), the drag-and-drop insertion drop indicator bar, and the `viewer` Read-Only mode.

## Prerequisites & References

- Phases 1–3 complete.
- Read [docs/ui/phases/README.md](./README.md), [docs/schema.dbml](../../schema.dbml) (`boards`, `lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`), and [07-production-ui-and-packaging.md](../../phases/07-production-ui-and-packaging.md).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/03-board-workspace.mjs` — Page builder for all 6 frames (`1440 × 900`).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.

## Shared Board Chrome (Used Across All 6 Frames)

- **Canvas (`1440 × 900`)**: Deep forest teal `#163A36`.
- **Row 1 — Global Top Bar (`52px`, `#102A27`)**:
  - Left: `← Personal Workspace` (back link to Projects + project title `16px SemiBold`).
  - Right: **Sync Status Pill** (`● Synced`), **Notifications Bell** (badge `3`), **User Menu** (`Andita Fahmi` + avatar). *(NO edit-mode lock icon!)*
- **Row 2 — Horizontal Board Tabs (`42px`, `#13322E`)**:
  - Active tab: `Get To Work` (`#1D4A45` fill, `#FFFFFF` text, `2px` bottom teal indicator `#4FD1C5`).
  - Inactive tabs: `Portfolio Site`, `Job Apply`, `Music Ingest` (`#A7C4C0` text).
  - Add tab button: `+` (`32 × 32px` subtle dark pill, hidden in `03.6 Viewer Read-Only`).
- **Row 3 — Board Filter Toolbar (`48px`, transparent/subtle dark strip)**:
  - Left: Overlapping board member avatars (e.g. `AF`, `MP`, `BS`) + circular `+` (`Members & RBAC` trigger), `Members: All ▾`, `Labels: All ▾`, `Due: All ▾`, dark search box (`Search cards...`, `220px` wide).
  - Right: *(NO Grid/List view switcher!)* Board Settings menu button (`⋮` -> Rename Board, Manage Labels, Members, Delete Board) — plus in `03.6`, a crisp `Read-Only (Viewer)` badge.

## Frame-by-Frame Specification (6 Frames @ `1440 × 900`)

### Frame `03.1 Board Default View`
- **4 Colored Lists (`292px` wide, `16px` gap, `10px` radius, `12px` inner padding)** matching `lists.color`:
  1. **`Triage`** (`#E5E8EC` fill, `#64748B` dot, count `4`, `⋮` menu):
     - Card 1: Title `"Rust Project 1: Modify to implement packaging"` · subtle `≡` desc icon
     - Card 2: Label `LEARN` (`#C9D24B`) · Title `"Learn Rust through quizzes"` · Due chip `Dec 30` · `≡` · avatar `AF`
     - Card 3: Label `LEARN` (`#C9D24B`) · Title `"Learn Rust through projects"` · `≡` · `💬 1`
     - Card 4: Title `"Refresh Go with Project 2: Expense Tracker"` · avatar `BS`
     - Footer button: `+ Add another card`
  2. **`In Progress`** (`#DEDDD7` fill, `#78716C` dot, count `1`, `⋮`):
     - Card 1: Labels `LEARN` (`#C9D24B`), `BOOK` (`#00AEAC`) · Title `"Learn basics of User Interface"` · Checklist progress bar (`3/11`, blue `#2563EB` fill) · Due chip `✓ Dec 27` (green) · `≡` · `💬 3` · avatars `AF`, `MP`
     - Footer button: `+ Add another card`
  3. **`Blocked`** (`#F5C6D4` fill, `#E11D48` dot, count `1`, `⋮`):
     - Card 1: Label `URGENT` (`#E11D48`) · Title `"Fix WebSocket reconnect jitter behind proxy"` · Due chip `Dec 24` (red overdue) · `💬 2` · avatar `MP`
     - Footer button: `+ Add card`
  4. **`Done`** (`#DBE7B5` fill, `#65A30D` dot, count `1`, `⋮`):
     - Card 1: Label `DESIGN` (`#8B5CF6`) · Title `"Finalize PostgreSQL 18 schema & composite FKs"` · Checklist bar `5/5` (green) · avatar `AF`
     - Footer button: `+ Add card`
  5. **Ghost Column on right**: Translucent dark card (`rgba(255,255,255,0.08)`, `260px` wide) `+ Add another list`.

### Frame `03.2 Adding New Board`
- Same board canvas as `03.1`, with a clean white **`Create Board` popover/modal** (`340px` wide) anchored directly below the `+` board tab:
  - Header `"Create Board"` + `×`
  - Label `"Board name"` + focused input (`#2563EB` ring, placeholder `"e.g. Q1 Roadmap"`)
  - Primary button `"Create board"` (`#1E7F74`) + `Cancel`
  - **Explicitly Excluded**: NO `"Import"` button/link!

### Frame `03.3 Adding New List`
- Same board canvas as `03.1`, with the rightmost ghost `+ Add another list` transformed into an active white/light composer card (`292px` wide):
  - Focused input `"Enter list title..."`
  - **List Color Swatch Row (`lists.color`)**: 6 circular color swatches (Neutral, Warm Stone, Rose, Sage, Sky, Amber) with active ring on Sky (`#CDE3F5`).
  - Actions: `"Add list"` (`#1E7F74`) + `×` cancel icon.
  - **Explicitly Excluded**: NO `"Active"` list-type toggle!

### Frame `03.4 Adding New Card`
- Same board canvas as `03.1`, with the bottom of the **`Triage`** list expanded into an inline white card composer:
  - Multiline white textarea (`76px` tall, `#2563EB` focus ring, placeholder `"Enter card title..."`)
  - Actions row: `"Add card"` (`#1E7F74`) + `×` cancel icon
  - **Explicitly Excluded**: NO `"Story"` card-type switcher!

### Frame `03.5 Drag-and-Drop Insertion State`
- Demonstrates the Phase 7 `@dnd-kit` UX invariant (single `CARD_MOVED` on `onDragEnd`, unmistakable `onDragOver` drop target):
  - Original slot in `Triage` (Card 2 `"Learn Rust through quizzes"`) rendered as a dashed translucent placeholder outline.
  - Inside `In Progress` (below `"Learn basics of User Interface"`), render a crisp **`4px` bright blue horizontal insertion drop indicator bar (`#2563EB`)** with small circular end-caps (`8px`) spanning the column width.
  - Slightly offset floating dragged card (`"Learn Rust through quizzes"`) with `2deg` tilt (or elevated `0 16px 32px rgba(0,0,0,0.28)` shadow and `#2563EB` subtle border) hovering over the target gap.

### Frame `03.6 Viewer Read-Only State`
- Shows exact UI adaptation when `effectiveRole === 'viewer'`:
  - Board toolbar displays a clear muted pill badge: `👁 Read-Only · Viewer (Comments enabled)` (or `Comments disabled` note).
  - `+` add board tab is **hidden**.
  - `+ Add another list` ghost column is **hidden**.
  - `+ Add card` / `+ Add another card` footers and list `⋮` edit menus are **hidden**.
  - Search, Member filter, Label filter, Due Date filter, and clicking cards to view/comment remain intact.

## Verification Checklist

1. Rebuild `docs/ui/donezo-kanban.figcraft` with zero errors.
2. Export PNG previews of all 6 frames (`03.1`–`03.6`).
3. Visually inspect all 6 PNGs with `read_file`:
   - Verify cards are scannable (no raw URL dumps), label text is crisp, checklist progress bars align cleanly, and 4 colored lists fit comfortably inside `1440px` width alongside `+ Add another list`.
   - Confirm zero v2-only leftovers (no lock icon, no Grid/List switcher, no Board Import, no List Active toggle, no Story toggle).
   - Confirm the blue DnD insertion indicator bar in `03.5` is unmistakable and `03.6` hides all write affordances cleanly.
