-- +goose Up
-- +goose StatementBegin

CREATE TABLE card_activities (
    id bigserial PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    action text NOT NULL CHECK (length(action) > 0),
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fk_card_activities_card_board
        FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

-- Covers newest-first keyset pagination (both unfiltered and category-filtered) per card.
CREATE INDEX idx_card_activities_board_card_id
    ON card_activities (board_id, card_id, id DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS idx_card_activities_board_card_id;
DROP TABLE IF EXISTS card_activities;

-- +goose StatementEnd
