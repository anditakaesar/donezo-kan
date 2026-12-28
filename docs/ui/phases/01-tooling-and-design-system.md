# Phase 1: FigCraft Tooling Setup & Design System (`00 Design System`)

## Goal

Set up the workspace FigCraft Flatpak MCP plugin, inspect the installed `figcraft-cli` command schema so every generated command is 100% valid, scaffold the modular Node/Python FigCraft builder under `docs/ui/scripts/`, and create the initial [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) containing Page **`00 Design System`** (2 overview boards: Tokens/Foundations and Core Component Library).

## Prerequisites & References

- Read [docs/ui/phases/README.md](./README.md) for the master color palette, typography scale, and geometry standards.

## Deliverables & Files to Create

1. **Workspace FigCraft Plugin (Verify Already Configured)**
   - `.agents/plugins/figcraft/plugin.json`:
     ```json
     {
       "name": "figcraft"
     }
     ```
   - `.agents/plugins/figcraft/mcp_config.json`:
     ```json
     {
       "mcpServers": {
         "figcraft": {
           "command": "flatpak",
           "args": [
             "run",
             "--filesystem=/home/anditakf/Workspace/donezo-kanban",
             "--command=figcraft-cli",
             "ai.storyteller.figcraft",
             "mcp",
             "--when-closed",
             "headless",
             "--automation-read-root",
             "/home/anditakf/Workspace/donezo-kanban",
             "--automation-write-root",
             "/home/anditakf/Workspace/donezo-kanban"
           ]
         }
       }
     }
     ```
2. **Modular FigCraft Builder Harness (`docs/ui/scripts/`)**
   - `docs/ui/scripts/tokens.mjs` — Single source of truth for all colors, list presets, label presets, typography sizes, radii, spacing, and sample fixtures (`Andita Fahmi`, `Personal Workspace`, `Get To Work`, etc.).
   - `docs/ui/scripts/figcraft-dsl.mjs` — Clean helper layer emitting validated `figcraft-cli` command arrays (`page.create`, `frame.create`, `rect.create`, `text.create`, `ellipse.create`, shadows, fills, strokes, clipping) matching the live `figcraft-cli commands --json` schema.
   - `docs/ui/scripts/components.mjs` — Reusable composite builders used by Phases 2–7:
     - `drawBrandLogo` (Donezo geometric Kanban icon + wordmark)
     - `drawTopBar` (global header w/ Sync Pill, Notifications Bell + unread badge, User Avatar + Name, optional Admin tab)
     - `drawBoardTabs` (horizontal board tabs + `+` button)
     - `drawButton`, `drawInput`, `drawBadge`, `drawLabelPill`, `drawSyncPill`, `drawDueChip`, `drawAvatar`, `drawAvatarStack`
     - `drawKanbanCard`, `drawKanbanList`
     - `drawModalShell` (dark scrim + elevated white modal + title + close `×`)
   - `docs/ui/scripts/pages/00-design-system.mjs` — Builds Page `00 Design System`.
   - `docs/ui/scripts/build.mjs` — Orchestrator script that stitches enabled pages, writes generated command JSON, runs `flatpak run --filesystem=/home/anditakf/Workspace/donezo-kanban --command=figcraft-cli ai.storyteller.figcraft ...` to emit `docs/ui/donezo-kanban.figcraft`, and optionally exports PNG previews.
3. **Output Design File**
   - `docs/ui/donezo-kanban.figcraft` initialized with Page `00 Design System`.

## Key Design Details — Page `00 Design System`

Create 2 artboards side-by-side (`1600 × 1200`, `120px` gap) on a neutral presentation background (`#F8FAFC` frame surface with crisp section dividers):

### Artboard `00.1 Foundations — Colors, Typography & Grid` (`1600 × 1200`)
- **Header Banner**: Deep forest-teal strip (`#102A27`) with **Donezo** logo mark, title `"Donezo Kanban — Design System v1"`, subtitle `"Donezo Design System · Strictly Aligned to schema.dbml"`.
- **Color Palette Swatches** (cards showing color block + token name + hex):
  - Dark Workspace Surfaces (`bg.projects`, `bg.board`, `bg.topbar.board`, `bg.tabbar`, `bg.tile`).
  - Light Surfaces & Text (`surface.modal`, `surface.subtle`, `border.light`, `text.primary`, `text.secondary`, `text.muted`).
  - Brand & Semantic Status (`brand.primary`, `brand.action`, `status.synced`, `status.syncing`, `status.offline`, `status.danger`).
  - **6 List Column Presets (`lists.color`)**: Neutral, Warm Stone, Soft Rose, Soft Sage, Soft Sky, Soft Amber (showing actual column tint + dot color).
  - **8 Label Presets (`labels.color`)**: rendered as actual high-contrast pills (`DMS`, `LEARN`, `LEET`, `JOB HUNT`, `BOOK`, `MISC`, `DESIGN`, `URGENT`).
- **Typography Scale Specimen**: Rendered examples for `display (24px Bold)`, `h1 (20px SemiBold)`, `h2 (15px SemiBold)`, `listHeader (14px SemiBold)`, `cardTitle (14px SemiBold)`, `body (13px Regular)`, `control (13px Medium)`, `micro (11px SemiBold)`, `mono (12px Regular)`.
- **Geometry & Elevation Reference**: Radii (`6px`, `8px`, `10px`, `12px`, `999px`) and standard frame metrics (`TopBar 52px`, `Tabs 42px`, `Toolbar 48px`, `Column 292px`).

### Artboard `00.2 Core Components Library` (`1600 × 1200`)
- **Buttons Matrix**: Primary (`#1E7F74`), Secondary (`#F4F6F8`), Outline, Ghost, Danger (`#DC2626`), Disabled — default & icon-leading variants.
- **Form Inputs**: Default, Focused (`#2563EB` ring), Error (`#DC2626` border + helper message), Disabled/Locked (for invite email), Search input (dark-surface & light-surface variants).
- **Sync Status Pills** (dark-topbar style):
  - `● Synced` (green dot)
  - `↻ Syncing · 2` (blue dot)
  - `● Offline · 3 pending` (amber pill)
  - `! Reconnect` (red pill)
- **Role & Status Badges**: `Owner`, `Admin`, `Editor`, `Viewer`, `Read-Only (Viewer)`, `Can Comment`, `Active`, `Deactivated`.
- **Due Date Chips (`cards.due_date` + `is_due_completed`)**: `Dec 30` (neutral), `Tomorrow` (amber due soon), `Dec 24 · Overdue` (red), `✓ Dec 27` (green completed).
- **Kanban Card Variants**:
  1. Minimal title-only card
  2. Standard card with Labels + Due Date + Checklist progress bar (`3/11`) + Description/Comment icons + Assignee avatar stack
  3. Dragging elevated card + `#2563EB` horizontal insertion drop indicator bar
- **Avatars**: Single `28px` / `32px` initials & color ring avatars + overlapping avatar stack (`+2`).

## Verification Checklist

1. Validate `plugin.json` and `mcp_config.json` with `python3 -m json.tool`.
2. Run `flatpak run --filesystem=/home/anditakf/Workspace/donezo-kanban --command=figcraft-cli ai.storyteller.figcraft commands --json` (or via FigCraft MCP) and verify every command used in `figcraft-dsl.mjs` matches the installed schema.
3. Run `node docs/ui/scripts/build.mjs` and confirm `docs/ui/donezo-kanban.figcraft` builds with exit code `0`.
4. Export PNG previews of `00.1 Foundations` and `00.2 Core Components Library` via `figcraft-cli export`.
5. Inspect both PNGs via `read_file`: verify zero text overlap, clean swatch alignment, legible contrast on both dark and light samples, and accurate hex labels.
