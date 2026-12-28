-- +goose Up
-- +goose StatementBegin

CREATE TABLE card_attachments (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    uploader_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
    mime_type text NOT NULL CHECK (length(mime_type) > 0),
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    sha256_hex text NOT NULL CHECK (length(sha256_hex) = 64),
    storage_backend text NOT NULL CHECK (storage_backend IN ('local', 's3')),
    storage_key text NOT NULL CHECK (length(storage_key) > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fk_card_attachments_card_board
        FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_card_attachments_board_card_created
    ON card_attachments (board_id, card_id, created_at DESC, id DESC);

CREATE TABLE pending_blob_deletions (
    id bigserial PRIMARY KEY,
    storage_backend text NOT NULL CHECK (storage_backend IN ('local', 's3')),
    storage_key text NOT NULL CHECK (length(storage_key) > 0),
    attempts int NOT NULL DEFAULT 0,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_pending_blob_deletions_backend_id
    ON pending_blob_deletions (storage_backend, id ASC);

CREATE OR REPLACE FUNCTION enqueue_deleted_attachment_blob()
RETURNS trigger AS $$
BEGIN
    INSERT INTO pending_blob_deletions (storage_backend, storage_key)
    VALUES (OLD.storage_backend, OLD.storage_key);
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_card_attachments_enqueue_blob_delete
    AFTER DELETE ON card_attachments
    FOR EACH ROW
    EXECUTE FUNCTION enqueue_deleted_attachment_blob();

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TRIGGER IF EXISTS trg_card_attachments_enqueue_blob_delete ON card_attachments;
DROP FUNCTION IF EXISTS enqueue_deleted_attachment_blob();
DROP INDEX IF EXISTS idx_pending_blob_deletions_backend_id;
DROP TABLE IF EXISTS pending_blob_deletions;
DROP INDEX IF EXISTS idx_card_attachments_board_card_created;
DROP TABLE IF EXISTS card_attachments;

-- +goose StatementEnd
