-- +goose Up
-- +goose StatementBegin

-- Per-user project display arrangement (custom order + pinning).
-- Stored outside project_members so board-only members can also arrange their visible projects.
CREATE TABLE user_project_preferences (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    position integer CHECK (position IS NULL OR position >= 0),
    is_pinned boolean NOT NULL DEFAULT false,
    pinned_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, project_id)
);

CREATE INDEX idx_user_project_prefs_user_sort
    ON user_project_preferences (user_id, is_pinned DESC, position ASC NULLS FIRST, project_id ASC);

ALTER TABLE user_preferences
    ADD COLUMN projects_sort_mode text NOT NULL DEFAULT 'custom'
    CHECK (projects_sort_mode IN ('custom', 'updated', 'name'));

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE user_preferences
    DROP COLUMN IF EXISTS projects_sort_mode;

DROP INDEX IF EXISTS idx_user_project_prefs_user_sort;
DROP TABLE IF EXISTS user_project_preferences;

-- +goose StatementEnd
