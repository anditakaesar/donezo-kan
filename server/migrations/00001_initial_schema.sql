-- +goose Up
-- +goose StatementBegin

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

CREATE TYPE auth_token_type AS ENUM (
    'invite',
    'password_reset'
);

CREATE TYPE project_role AS ENUM (
    'owner',
    'admin',
    'member'
);

CREATE TYPE board_role AS ENUM (
    'owner',
    'editor',
    'viewer'
);

CREATE TYPE notification_type AS ENUM (
    'card_assigned',
    'card_commented',
    'card_mentioned',
    'card_due_soon',
    'board_invited'
);

CREATE TYPE board_event_type AS ENUM (
    'LIST_CREATED',
    'LIST_MOVED',
    'LIST_UPDATED',
    'LIST_REBALANCED',
    'LIST_DELETED',
    'CARD_CREATED',
    'CARD_MOVED',
    'CARD_UPDATED',
    'CARD_DELETED',
    'LABEL_CREATED',
    'LABEL_UPDATED',
    'LABEL_DELETED',
    'CARD_LABEL_ATTACHED',
    'CARD_LABEL_DETACHED',
    'CARD_ASSIGNEE_ADDED',
    'CARD_ASSIGNEE_REMOVED',
    'TASK_LIST_CREATED',
    'TASK_LIST_UPDATED',
    'TASK_LIST_MOVED',
    'TASK_LIST_REBALANCED',
    'TASK_LIST_DELETED',
    'TASK_CREATED',
    'TASK_UPDATED',
    'TASK_MOVED',
    'TASK_REBALANCED',
    'TASK_DELETED',
    'COMMENT_CREATED',
    'COMMENT_UPDATED',
    'COMMENT_DELETED'
);

-- ---------------------------------------------------------------------------
-- Identity, Onboarding & Sessions (Email/Password v1)
-- ---------------------------------------------------------------------------

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    name text NOT NULL,
    avatar_url text,
    password_hash text NOT NULL,
    is_admin boolean NOT NULL DEFAULT false,
    is_deactivated boolean NOT NULL DEFAULT false,
    password_changed_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_users_email_lower ON users (lower(email));
CREATE INDEX idx_users_is_deactivated ON users (is_deactivated);

CREATE TABLE user_preferences (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    subscribe_to_own_cards boolean NOT NULL DEFAULT true,
    subscribe_when_commenting boolean NOT NULL DEFAULT true,
    locale text NOT NULL DEFAULT 'en',
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    user_agent text,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_sessions_user_expires ON user_sessions (user_id, expires_at);
CREATE INDEX idx_user_sessions_expires_at ON user_sessions (expires_at);

CREATE TABLE auth_tokens (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash text NOT NULL UNIQUE,
    type auth_token_type NOT NULL,
    email text NOT NULL,
    user_id uuid REFERENCES users (id) ON DELETE CASCADE,
    created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_auth_tokens_email_type ON auth_tokens (email, type);
CREATE INDEX idx_auth_tokens_expires_at ON auth_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- Projects, Boards & Hierarchical RBAC
-- ---------------------------------------------------------------------------

CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    description text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE TABLE project_members (
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role project_role NOT NULL DEFAULT 'member',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, user_id)
);

CREATE INDEX idx_project_members_user_id ON project_members (user_id);

CREATE TABLE boards (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    name text NOT NULL,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    min_seq bigint NOT NULL DEFAULT 0 CHECK (min_seq >= 0 AND min_seq <= last_seq),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

CREATE INDEX idx_boards_project_position ON boards (project_id, position);

CREATE TABLE board_members (
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role board_role NOT NULL DEFAULT 'editor',
    can_comment boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (board_id, user_id)
);

CREATE INDEX idx_board_members_user_id ON board_members (user_id);

-- ---------------------------------------------------------------------------
-- Core Kanban Domain (Client UUIDs + Packed 64-bit HLC LWW + Tombstones)
-- ---------------------------------------------------------------------------

CREATE TABLE lists (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    title text NOT NULL,
    color text,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    title_hlc bigint NOT NULL,
    title_actor_id text NOT NULL,
    color_hlc bigint NOT NULL,
    color_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT uq_lists_id_board_id UNIQUE (id, board_id)
);

CREATE INDEX idx_lists_board_position ON lists (board_id, position);
CREATE INDEX idx_lists_board_active ON lists (board_id, deleted_at);

CREATE TABLE cards (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    list_id uuid NOT NULL,
    creator_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    prev_list_id uuid REFERENCES lists (id) ON DELETE SET NULL,
    title text NOT NULL,
    description text,
    due_date timestamptz,
    is_due_completed boolean NOT NULL DEFAULT false,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    list_changed_at timestamptz,
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    title_hlc bigint NOT NULL,
    title_actor_id text NOT NULL,
    description_hlc bigint NOT NULL,
    description_actor_id text NOT NULL,
    due_date_hlc bigint NOT NULL,
    due_date_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT uq_cards_id_board_id UNIQUE (id, board_id),
    CONSTRAINT fk_cards_list_board FOREIGN KEY (list_id, board_id) REFERENCES lists (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_cards_list_position ON cards (list_id, position);
CREATE INDEX idx_cards_board_active ON cards (board_id, deleted_at);
CREATE INDEX idx_cards_creator_user_id ON cards (creator_user_id);

-- ---------------------------------------------------------------------------
-- Card Collaboration (Offline-First via /ops + board_events)
-- ---------------------------------------------------------------------------

CREATE TABLE labels (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    name text NOT NULL,
    color text NOT NULL,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    meta_hlc bigint NOT NULL,
    meta_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT uq_labels_id_board_id UNIQUE (id, board_id)
);

CREATE INDEX idx_labels_board_position ON labels (board_id, position);

CREATE TABLE card_labels (
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    label_id uuid NOT NULL,
    updated_hlc bigint NOT NULL,
    updated_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (card_id, label_id),
    CONSTRAINT fk_card_labels_card_board FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE,
    CONSTRAINT fk_card_labels_label_board FOREIGN KEY (label_id, board_id) REFERENCES labels (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_card_labels_board_card ON card_labels (board_id, card_id);
CREATE INDEX idx_card_labels_label_id ON card_labels (label_id);

CREATE TABLE card_assignees (
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    updated_hlc bigint NOT NULL,
    updated_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (card_id, user_id),
    CONSTRAINT fk_card_assignees_card_board FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_card_assignees_board_card ON card_assignees (board_id, card_id);
CREATE INDEX idx_card_assignees_user_id ON card_assignees (user_id);

CREATE TABLE task_lists (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    name text NOT NULL,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    name_hlc bigint NOT NULL,
    name_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT uq_task_lists_id_board_id UNIQUE (id, board_id),
    CONSTRAINT fk_task_lists_card_board FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_task_lists_card_position ON task_lists (card_id, position);

CREATE TABLE tasks (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    task_list_id uuid NOT NULL,
    assignee_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    linked_card_id uuid,
    name text NOT NULL,
    is_completed boolean NOT NULL DEFAULT false,
    position double precision NOT NULL DEFAULT 65536 CHECK (position > 0),
    placement_hlc bigint NOT NULL,
    placement_actor_id text NOT NULL,
    name_hlc bigint NOT NULL,
    name_actor_id text NOT NULL,
    completed_hlc bigint NOT NULL,
    completed_actor_id text NOT NULL,
    assignee_hlc bigint NOT NULL,
    assignee_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT fk_tasks_task_list_board FOREIGN KEY (task_list_id, board_id) REFERENCES task_lists (id, board_id) ON DELETE CASCADE,
    CONSTRAINT fk_tasks_linked_card_board FOREIGN KEY (linked_card_id, board_id) REFERENCES cards (id, board_id) ON DELETE SET NULL (linked_card_id)
);

CREATE INDEX idx_tasks_task_list_position ON tasks (task_list_id, position);
CREATE INDEX idx_tasks_assignee_user_id ON tasks (assignee_user_id);
CREATE INDEX idx_tasks_linked_card_id ON tasks (linked_card_id);

CREATE TABLE comments (
    id uuid PRIMARY KEY,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid NOT NULL,
    author_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    body text NOT NULL,
    body_hlc bigint NOT NULL,
    body_actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT fk_comments_card_board FOREIGN KEY (card_id, board_id) REFERENCES cards (id, board_id) ON DELETE CASCADE
);

CREATE INDEX idx_comments_card_created_at ON comments (card_id, created_at);
CREATE INDEX idx_comments_author_user_id ON comments (author_user_id);

-- ---------------------------------------------------------------------------
-- Notifications (Online REST + Multiplexed User WS Push)
-- ---------------------------------------------------------------------------

CREATE TABLE notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    card_id uuid REFERENCES cards (id) ON DELETE CASCADE,
    type notification_type NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_read boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_notifications_user_unread ON notifications (user_id, is_read, created_at);
CREATE INDEX idx_notifications_board_id ON notifications (board_id);

-- ---------------------------------------------------------------------------
-- Offline-First Sync Backbone
-- ---------------------------------------------------------------------------

CREATE TABLE processed_ops (
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    op_id uuid NOT NULL,
    actor_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (board_id, op_id)
);

CREATE INDEX idx_processed_ops_created_at ON processed_ops (created_at);

CREATE TABLE board_events (
    board_id uuid NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    seq bigint NOT NULL CHECK (seq > 0),
    type board_event_type NOT NULL,
    payload jsonb NOT NULL,
    actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    client_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (board_id, seq)
);

CREATE INDEX idx_board_events_created_at ON board_events (created_at);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS board_events;
DROP TABLE IF EXISTS processed_ops;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS comments;
DROP TABLE IF EXISTS tasks;
DROP TABLE IF EXISTS task_lists;
DROP TABLE IF EXISTS card_assignees;
DROP TABLE IF EXISTS card_labels;
DROP TABLE IF EXISTS labels;
DROP TABLE IF EXISTS cards;
DROP TABLE IF EXISTS lists;
DROP TABLE IF EXISTS board_members;
DROP TABLE IF EXISTS boards;
DROP TABLE IF EXISTS project_members;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS auth_tokens;
DROP TABLE IF EXISTS user_sessions;
DROP TABLE IF EXISTS user_preferences;
DROP TABLE IF EXISTS users;

DROP TYPE IF EXISTS board_event_type;
DROP TYPE IF EXISTS notification_type;
DROP TYPE IF EXISTS board_role;
DROP TYPE IF EXISTS project_role;
DROP TYPE IF EXISTS auth_token_type;

-- +goose StatementEnd
