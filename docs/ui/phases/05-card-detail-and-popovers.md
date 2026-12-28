# Phase 5: Card Detail & Popovers (`04 Card Detail`)

## Goal

Design Page **`04 Card Detail`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering the unified Card Detail modal, checklists with per-task assignees and linked-card chips, the sanitized Markdown description editor (`Write`/`Preview` + toolbar), Labels/Assignees/Due Date popovers, Comments tab, and `board_events`-backed Actions History tab.

## Prerequisites & References

- Phases 1–4 complete.
- Read [docs/ui/phases/README.md](./README.md), [docs/schema.dbml](../../schema.dbml) (`cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`, `board_events`), and [07-production-ui-and-packaging.md](../../phases/07-production-ui-and-packaging.md).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/04-card-detail.mjs` — Page builder for all 6 frames (`1440 × 900`).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.

## Shared Card Detail Modal Shell (All 6 Frames)

- **Background**: Dimmed `03.1 Board Default View` behind `rgba(11, 18, 21, 0.68)` scrim.
- **Centered Light Modal**: `900px` wide × `790px` tall (`#FFFFFF` surface, `12px` radius, elevation shadow), divided into two columns:
  - **Left Main Column (`~620px`)**: Card icon + inline-editable Title (`"LEARN BASICS OF USER INTERFACE"`, `20px SemiBold`, `#172B4D`), metadata strip, Description, Checklists, and Comments/Actions tabs.
  - **Right Action Sidebar (`~220px`, `#FFFFFF` with subtle `#F4F6F8` buttons)**:
    - Close button `×` in top-right of modal header.
    - **`LIST`** eyebrow: Dropdown pill `In Progress ▾` (`lists` move switcher).
    - **`ADD TO CARD`** eyebrow:
      - `👤 Members`
      - `🏷 Labels`
      - `📅 Due Date`
      - `☑ Task List`
    - **`ACTIONS`** eyebrow:
      - `↪ Join` (or `Leave` when already assigned)
      - `🗑 Delete` (soft-delete tombstone, danger hover tint)
  - **Explicitly Excluded (STRICT)**: NO `Stopwatch`, NO `Attachment`, NO `Custom Field`, NO `Archive`, NO `Subscribe`, NO `More actions`, NO `Project`/`Story` card type icon switcher!

## Frame-by-Frame Specification (6 Frames @ `1440 × 900`)

### Frame `04.1 Card Detail Overview (Checklists & Linked Task)`
- **Metadata Strip** (horizontal flex row below title):
  - `LABELS`: `LEARN` (`#C9D24B`), `BOOK` (`#00AEAC`), `+` pill
  - `ASSIGNEES`: Avatars `AF`, `MP`, `+` circle button
  - `DUE DATE`: Interactive checkbox pill `☑ Dec 27, 2026 · Completed` (green `#DCFCE7` / `#166534`, mapping `cards.due_date` + `is_due_completed`)
- **Description Section** (read mode):
  - Header `≡ Description` + subtle `Edit` button
  - Rendered sanitized Markdown block: `"Reading **Designing Interfaces** and documenting reusable layout patterns for Donezo v1."` + safe link `https://designinginterfaces.com`
- **Checklist Section (`task_lists` + `tasks`)**:
  - Header `☑ Chapters` + right-aligned `Delete` subtle action
  - Progress bar (`3/11`, `27%` filled `#2563EB` on `#E2E8F0` track)
  - Task rows:
    1. `[✓]` ~~Chapter 1: What Users Do~~ (muted strikethrough)
    2. `[✓]` ~~Chapter 2: Organizing the Content~~ (muted strikethrough)
    3. `[✓]` ~~Chapter 3: Getting Around~~ (hovered row tint `#F4F6F8` showing per-task assignee avatar `AF` (`tasks.assignee_user_id`) + edit pencil)
    4. `[ ]` `Chapter 4: Organizing the Page` — with **`↗ Card: Layout Grid Spec` teal chip** (`tasks.linked_card_id` same-board card link!) + assignee avatar `MP`
    5. `[ ]` `Chapter 5: Lists of Things`
    6. `[ ]` `Chapter 6: Doing Things`
  - Inline `+ Add another task` subtle row below items.
- **Bottom Tabs Peek**: `Comments (3)` (active underline) | `Actions`.

### Frame `04.2 Markdown Description Editor`
- Same Card Detail modal with `Description` expanded into active editing mode:
  - **Editor Chrome** (`1px` border `#CBD5E1`, `8px` radius):
    - Top bar combining **`Write` | `Preview`** segmented tabs on the left and **quick-format Markdown buttons** on the right (`B`, `I`, `H`, `• List`, `☑ Task`, `</>`, `🔗 Link`) for pure Markdown.
    - Monospace/clean textarea showing raw Markdown:
      ```markdown
      Reading **Designing Interfaces** (2nd Ed) and documenting patterns:
      - Navigation & IA hierarchy
      - Form validation & feedback
      - [Reference notes](https://designinginterfaces.com)
      ```
    - Subtle bottom hint bar inside editor: `"Markdown supported · Raw HTML is disabled for security"`
  - Action buttons below: `Save` (`#1E7F74`) + `Cancel` (`#F4F6F8`).

### Frame `04.3 Label Selection & Manager Popover`
- Same Card Detail modal with the **`Labels` popover (`300px` wide)** anchored beside the right sidebar `Labels` button:
  - Header `"Labels"` + `×`
  - Search input (`Search labels...`)
  - Full-width high-contrast colored label bars with checkmarks (`✓`) and right-side edit pencil (`✎`):
    - `DMS` (`#0F62A5`)
    - `LEARN` (`#C9D24B`, `✓`)
    - `LEET` (`#EB8921`)
    - `JOB HUNT` (`#66BD7B`)
    - `BOOK` (`#00AEAC`, `✓`)
    - `MISC` (`#1592C4`)
  - Inline bottom section showing **`+ Create new label`** expanded (or link + swatch preview row of 8 hex colors) so board label creation (`LABEL_CREATED`) is visibly designed.

### Frame `04.4 Assignees & Due Date Popovers`
- Shows two cleanly positioned popovers (side-by-side or stacked along the right sidebar so neither clips):
  1. **`Members` (Assignees) Popover (`280px` wide)** anchored to `Members`:
     - Header `"Assignees"` + subtitle `"Board members only"` (reflecting server validation against effective board membership)
     - Search input (`Search board members...`)
     - Checkable member rows: `Andita Fahmi (Owner) ✓`, `Maya Pratama (Editor) ✓`, `Budi Santoso (Editor)`, `Siti Rahma (Viewer)`.
  2. **`Due Date` Popover (`280px` wide)** anchored below `Due Date`:
     - Header `"Due Date"`
     - Compact mini month calendar (`December 2026`, `27` selected in `#1E7F74`)
     - Date & Time inputs (`2026-12-27`, `17:00`) + checkbox `"Mark as completed"` (`is_due_completed`)
     - Buttons: `Save` (`#1E7F74`) + `Remove` (danger text).

### Frame `04.5 Comments Tab`
- Modal scrolled to the **`Comments`** tab (active underline):
  - **Comment Composer**: White bordered textarea (`"Write a comment (Markdown supported)..."`) + bottom bar with `Post comment` primary button (`#1E7F74`) and small muted note `"Works offline — queued until synced"`.
  - **Chronological Comment Cards** (`#F4F6F8` subtle surface, `8px` radius, `12px` padding):
    1. `Andita Fahmi` (`2 hours ago`) — `"Chapter 3 covers Access Control and Navigation menus — let's keep the top header flat for Donezo."` · Bottom-right: `Edit` · `Delete` *(author sees both)*
    2. `Maya Pratama` (`Yesterday`) — `"Added the **Layout Grid Spec** linked card to Chapter 4 so we can track the responsive breakpoints separately."` · Bottom-right: `Delete` *(board owner can delete others' comments, but NOT edit — matching RBAC author-only edit rule!)*
    3. `Andita Fahmi` (`3 days ago`) — `"Book reference: Designing Interfaces 2nd Ed by Jenifer Tidwell."` · Bottom-right: `Edit` · `Delete`

### Frame `04.6 Actions History Tab (`board_events`)`
- Modal scrolled to the **`Actions`** tab (active underline):
  - Subtle info strip at top: `"Showing recent card activity from board_events (30-day retention)"`.
  - Chronological activity rows separated by `#EDF2F7` hairlines, each with circular `28px` actor avatar + crisp event summary + relative timestamp:
    - `Andita Fahmi` **completed** task `"Chapter 3: Getting Around"` · `15 minutes ago`
    - `Maya Pratama` **attached label** `BOOK` · `1 hour ago`
    - `Andita Fahmi` **moved this card** from `Triage` to `In Progress` · `2 hours ago`
    - `Maya Pratama` **joined this card** · `3 hours ago`
    - `Andita Fahmi` **set due date** to `Dec 27, 2026` · `Yesterday`
    - `Andita Fahmi` **created this card** in `Triage` · `3 days ago`

## Verification Checklist

1. Rebuild `docs/ui/donezo-kanban.figcraft` with zero errors.
2. Export PNG previews of all 6 frames (`04.1`–`04.6`).
3. Visually inspect all 6 PNGs with `read_file`:
   - Confirm right sidebar contains ONLY `LIST`, `Members`, `Labels`, `Due Date`, `Task List`, `Join/Leave`, `Delete` (zero Stopwatch/Attachment/Custom Field/Archive/Subscribe).
   - Confirm `04.1` clearly renders `tasks.assignee_user_id` and `tasks.linked_card_id` (`↗ Card: Layout Grid Spec`).
   - Confirm `04.2` Write/Preview tabs + Markdown toolbar + XSS note render cleanly.
   - Confirm `04.4` popovers do not overlap each other or clip outside the `1440×900` frame.
   - Confirm `04.5` reflects author-only `Edit` vs owner `Delete` permissions accurately.
