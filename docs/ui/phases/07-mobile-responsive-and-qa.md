# Phase 7: Mobile Responsive (`06 Mobile Responsive`) & Final Visual QA

## Goal

Design Page **`06 Mobile Responsive`** in [docs/ui/donezo-kanban.figcraft](../donezo-kanban.figcraft) covering the 4 core mobile flows (`390 × 844`), run a complete batch PNG export and visual QA pass across all 7 pages (29 frames total), fix any spacing/clipping/contrast defects, and publish a concise developer handoff guide in [docs/ui/README.md](../README.md).

## Prerequisites & References

- Phases 1–6 complete (Pages `00` through `05` built and verified).
- Read [docs/ui/phases/README.md](./README.md).

## Deliverables & Files to Create / Update

- `docs/ui/scripts/pages/06-mobile-responsive.mjs` — Page builder for all 4 mobile frames (`390 × 844`, `80px` gap).
- Register page in `docs/ui/scripts/build.mjs` and regenerate `docs/ui/donezo-kanban.figcraft`.
- `docs/ui/README.md` — Concise design handoff index for Phase 7 frontend implementation (how to open `.figcraft`, regenerate via script, token-to-Tailwind v4 CSS variables mapping, and page/frame directory).

## Frame-by-Frame Specification (4 Frames @ `390 × 844`)

### Frame `06.1 Mobile Login`
- Deep-teal geometric backdrop (`390 × 844`).
- Centered white card (`350px` wide, `24px` padding, `12px` radius):
  - Donezo logo + `"Sign in to Donezo"`
  - Touch-friendly `44px`-tall `Email` & `Password` inputs
  - Full-width `44px`-tall `"Sign in →"` primary button (`#1E7F74`)
  - Helper footer note (email-only, no SSO).

### Frame `06.2 Mobile Projects`
- Dark charcoal canvas (`#1B2025`).
- Compact sticky top header (`52px`, `#14181C`): Donezo mark + `"Projects"` on left; compact green Sync dot, Notifications Bell (badge `3`), and `30px` Avatar on right.
- Full-width dark search bar + `+ New` compact teal button.
- Single-column stacked Project tiles (`358px` wide): `Personal Workspace` (`4 boards`), `Product Engineering` (`3 boards`), `Client Delivery` (`2 boards`), and compact dashed `+ Create project` button.

### Frame `06.3 Mobile Board`
- Deep forest-teal canvas (`#163A36`).
- Compact top header (`52px`): `← Personal Workspace`, compact Sync dot, Bell, Avatar.
- Horizontal scrollable Board Tabs strip (`Get To Work` active, `Portfolio Site`, `Job Apply`).
- **Mobile Filter & List Switcher Row**: Compact `Filter` icon button + `Search` icon button + horizontal **List Switcher Pills** (`Triage (4)`, `In Progress (1)` active, `Blocked (1)`, `Done (1)`) so mobile users jump cleanly between columns without awkward horizontal drag scrolling.
- Focused single Kanban column (`358px` wide, `#DEDDD7` Warm Stone tint for `In Progress`) showing full-width scannable cards + sticky bottom `+ Add card` touch button (`44px` tall).

### Frame `06.4 Mobile Card Detail Sheet`
- Dimmed mobile board header peeking at top (`48px`), with a rounded-top **Full-Height Bottom Sheet** (`390 × 796px`, `16px` top radius, `#FFFFFF`, drag handle pill at top center).
- Stacked single-column touch layout:
  - Header row: `In Progress ▾` compact list pill + `×` close button
  - Card title (`"LEARN BASICS OF USER INTERFACE"`, `18px SemiBold`)
  - Horizontal quick-action chip strip (`+ Label`, `+ Member`, `Due`, `+ Checklist`, `Delete`) replacing the desktop right sidebar
  - Metadata row: `LEARN`, `BOOK`, `☑ Dec 27`, Avatars `AF`, `MP`
  - Description block (`Edit` link)
  - `Chapters (3/11)` checklist with `44px`-comfortable touch rows and `↗ Card: Layout Grid Spec` chip
  - Sticky bottom `Comments (3) | Actions` tabs + quick comment input bar.

## Final Cross-Page QA & Verification Checklist

1. Run full rebuild `node docs/ui/scripts/build.mjs` -> `docs/ui/donezo-kanban.figcraft` exits with code `0`.
2. Batch-export PNG previews for all **29 frames** across all 7 pages (`00` through `06`) via `figcraft-cli export`.
3. Inspect all 4 new mobile PNGs (`06.1`–`06.4`) via `read_file` and spot-check prior pages for consistency:
   - Verify mobile tap targets (`>= 44px` height on inputs/buttons), legible body font (`>= 13px`), zero horizontal overflow inside `390px` width.
   - Verify 100% alignment with `docs/schema.dbml` and zero unbacked v2 widgets anywhere in the document.
   - Verify `docs/ui/donezo-kanban.figcraft` opens cleanly and reports all 7 pages and 29 frames via `figcraft-cli` inspection.
4. Write [docs/ui/README.md](../README.md) documenting the Tailwind v4 token map, page inventory, and regeneration commands for Phase 7 frontend implementation.
