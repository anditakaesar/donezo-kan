-- +goose Up
-- +goose StatementBegin

-- Extend board_event_type for archived card sync events.
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CARD_ARCHIVED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CARD_UNARCHIVED';

-- Hidden system archive list per board so cards.list_id stays NOT NULL and
-- composite (list_id, board_id) FKs remain intact even when normal lists are deleted.
ALTER TABLE lists
    ADD COLUMN is_archive boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX uq_lists_board_archive
    ON lists (board_id)
    WHERE is_archive = true AND deleted_at IS NULL;

-- Backfill one hidden archive list for every existing non-deleted board.
INSERT INTO lists (
    id, board_id, title, color, position,
    placement_hlc, placement_actor_id,
    title_hlc, title_actor_id,
    color_hlc, color_actor_id,
    is_archive, created_at, updated_at
)
SELECT
    gen_random_uuid(),
    b.id,
    '__archive__',
    NULL,
    1,
    0, 'system',
    0, 'system',
    0, 'system',
    true,
    now(),
    now()
FROM boards b
WHERE b.deleted_at IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM lists l
      WHERE l.board_id = b.id AND l.is_archive = true AND l.deleted_at IS NULL
  );

-- Card start_date (for Timeline / Gantt) and archived_at (for Archived Cards) with per-field HLC LWW.
ALTER TABLE cards
    ADD COLUMN start_date timestamptz,
    ADD COLUMN start_date_hlc bigint NOT NULL DEFAULT 0,
    ADD COLUMN start_date_actor_id text NOT NULL DEFAULT '',
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_hlc bigint NOT NULL DEFAULT 0,
    ADD COLUMN archived_actor_id text NOT NULL DEFAULT '';

-- Backfill baseline HLCs for existing cards so LWW ordering stays monotonic.
UPDATE cards
SET start_date_hlc = due_date_hlc,
    start_date_actor_id = due_date_actor_id,
    archived_hlc = placement_hlc,
    archived_actor_id = placement_actor_id;

-- Supporting index for paginated Archived Cards drawer queries.
CREATE INDEX idx_cards_board_archived
    ON cards (board_id, archived_at DESC, id DESC)
    WHERE archived_at IS NOT NULL AND deleted_at IS NULL;

-- Refine due-soon index to exclude archived cards.
DROP INDEX IF EXISTS idx_cards_due_soon;
CREATE INDEX idx_cards_due_soon
    ON cards (due_date)
    WHERE deleted_at IS NULL AND archived_at IS NULL AND is_due_completed = false AND due_date IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS idx_cards_due_soon;
CREATE INDEX idx_cards_due_soon
    ON cards (due_date)
    WHERE deleted_at IS NULL AND is_due_completed = false AND due_date IS NOT NULL;

DROP INDEX IF EXISTS idx_cards_board_archived;

ALTER TABLE cards
    DROP COLUMN IF EXISTS archived_actor_id,
    DROP COLUMN IF EXISTS archived_hlc,
    DROP COLUMN IF EXISTS archived_at,
    DROP COLUMN IF EXISTS start_date_actor_id,
    DROP COLUMN IF EXISTS start_date_hlc,
    DROP COLUMN IF EXISTS start_date;

DROP INDEX IF EXISTS uq_lists_board_archive;
DELETE FROM lists WHERE is_archive = true;
ALTER TABLE lists DROP COLUMN IF EXISTS is_archive;

-- Note: PostgreSQL does not support removing individual values from an enum type in place.

-- +goose StatementEnd
