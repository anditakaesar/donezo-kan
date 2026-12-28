-- +goose Up
-- +goose StatementBegin

-- Extend board_event_type for offline-first Custom Field Groups and Base Group templates.
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'BASE_CUSTOM_FIELD_GROUP_CREATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'BASE_CUSTOM_FIELD_GROUP_UPDATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'BASE_CUSTOM_FIELD_GROUP_DELETED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_GROUP_CREATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_GROUP_UPDATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_GROUP_MOVED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_GROUP_REBALANCED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_GROUP_DELETED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_CREATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_UPDATED';
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CUSTOM_FIELD_DELETED';

-- Reusable board-scoped copy-on-attach Base Group templates.
CREATE TABLE base_custom_field_groups (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    fields jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fields) = 'array'),
    position double precision NOT NULL CHECK (position > 0),
    meta_hlc bigint NOT NULL,
    meta_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (id, board_id)
);

CREATE INDEX idx_base_custom_field_groups_board_pos
    ON base_custom_field_groups (board_id, position ASC, id ASC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_base_custom_field_groups_deleted_at
    ON base_custom_field_groups (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Card-scoped draggable Custom Field Groups.
CREATE TABLE custom_field_groups (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    position double precision NOT NULL CHECK (position > 0),
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    name_hlc bigint NOT NULL,
    name_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (id, board_id),
    CONSTRAINT fk_custom_field_groups_card_board
        FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_custom_field_groups_board_card_pos
    ON custom_field_groups (board_id, card_id, position ASC, id ASC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_custom_field_groups_deleted_at
    ON custom_field_groups (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- Group-scoped Custom Fields storing free-text values with per-field HLC LWW.
CREATE TABLE custom_fields (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    group_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    value text NOT NULL DEFAULT '' CHECK (length(value) <= 2000),
    show_on_front boolean NOT NULL DEFAULT false,
    position double precision NOT NULL CHECK (position > 0),
    name_hlc bigint NOT NULL,
    name_actor_id text NOT NULL,
    value_hlc bigint NOT NULL,
    value_actor_id text NOT NULL,
    show_on_front_hlc bigint NOT NULL,
    show_on_front_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    UNIQUE (id, board_id),
    CONSTRAINT fk_custom_fields_group_board
        FOREIGN KEY (group_id, board_id) REFERENCES custom_field_groups (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_custom_fields_board_group_pos
    ON custom_fields (board_id, group_id, position ASC, id ASC)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_custom_fields_deleted_at
    ON custom_fields (deleted_at)
    WHERE deleted_at IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS idx_custom_fields_deleted_at;
DROP INDEX IF EXISTS idx_custom_fields_board_group_pos;
DROP TABLE IF EXISTS custom_fields;

DROP INDEX IF EXISTS idx_custom_field_groups_deleted_at;
DROP INDEX IF EXISTS idx_custom_field_groups_board_card_pos;
DROP TABLE IF EXISTS custom_field_groups;

DROP INDEX IF EXISTS idx_base_custom_field_groups_deleted_at;
DROP INDEX IF EXISTS idx_base_custom_field_groups_board_pos;
DROP TABLE IF EXISTS base_custom_field_groups;

-- Note: PostgreSQL does not support removing individual values from an enum type in place.

-- +goose StatementEnd
