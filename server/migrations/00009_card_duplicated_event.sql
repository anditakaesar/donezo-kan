-- +goose Up
-- +goose StatementBegin

-- Extend board_event_type for atomic offline-first card duplication.
ALTER TYPE board_event_type ADD VALUE IF NOT EXISTS 'CARD_DUPLICATED';

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

-- Note: PostgreSQL does not support removing individual values from an enum type in place.

-- +goose StatementEnd
