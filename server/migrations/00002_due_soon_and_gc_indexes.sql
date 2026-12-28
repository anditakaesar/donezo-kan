-- +goose Up
-- +goose StatementBegin

-- Supporting partial index for the 15-minute card_due_soon background scanner.
CREATE INDEX idx_cards_due_soon
    ON cards (due_date)
    WHERE deleted_at IS NULL AND is_due_completed = false AND due_date IS NOT NULL;

-- Supporting partial index for card_due_soon per-(user, card) deduplication.
CREATE INDEX idx_notifications_due_dedup
    ON notifications (user_id, card_id, type)
    WHERE type = 'card_due_soon';

-- Supporting index for notification GC retention sweeps (90d read / 180d all).
CREATE INDEX idx_notifications_created_at
    ON notifications (created_at);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS idx_notifications_created_at;
DROP INDEX IF EXISTS idx_notifications_due_dedup;
DROP INDEX IF EXISTS idx_cards_due_soon;

-- +goose StatementEnd
