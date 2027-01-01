-- +goose Up
-- +goose StatementBegin

-- Extend board_event_type for atomic bulk archiving of cards in a Done list.
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'LIST_CARDS_ARCHIVED';

-- Per-field LWW Done-list flag on lists.
ALTER TABLE lists
    ADD COLUMN is_done boolean NOT NULL DEFAULT false,
    ADD COLUMN is_done_hlc bigint NOT NULL DEFAULT 0,
    ADD COLUMN is_done_actor_id text NOT NULL DEFAULT '';

-- Backfill baseline HLCs for existing lists so LWW ordering stays monotonic.
UPDATE lists
SET is_done_hlc = title_hlc,
    is_done_actor_id = title_actor_id;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE lists
    DROP COLUMN IF EXISTS is_done_actor_id,
    DROP COLUMN IF EXISTS is_done_hlc,
    DROP COLUMN IF EXISTS is_done;

-- Note: PostgreSQL does not support removing individual values from an enum type in place.

-- +goose StatementEnd
