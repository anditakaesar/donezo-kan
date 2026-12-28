-- +goose Up
ALTER TABLE projects
    ADD COLUMN background_color text;

-- +goose Down
ALTER TABLE projects
    DROP COLUMN IF EXISTS background_color;
