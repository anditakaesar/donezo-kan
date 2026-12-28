-- +goose Up
-- +goose StatementBegin

-- Allow SSO-only accounts without a local Argon2id password hash.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- Track how each session was established so logout can optionally invoke OIDC RP-Initiated Logout.
ALTER TABLE user_sessions
    ADD COLUMN auth_method text NOT NULL DEFAULT 'password'
    CHECK (auth_method IN ('password', 'sso'));

-- Permanent link between external OIDC identities (issuer + subject) and local Donezo users.
CREATE TABLE user_identities (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider_issuer text NOT NULL,
    subject text NOT NULL,
    email text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider_issuer, subject)
);

CREATE INDEX idx_user_identities_user_id ON user_identities (user_id);

-- Short-lived, single-use, browser-cookie-bound OIDC authorization transaction state.
CREATE TABLE sso_auth_states (
    state_hash text PRIMARY KEY,
    cookie_hash text NOT NULL,
    nonce text NOT NULL,
    code_verifier text NOT NULL,
    redirect_to text NOT NULL DEFAULT '/',
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_sso_auth_states_expires_at ON sso_auth_states (expires_at);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS sso_auth_states;
DROP TABLE IF EXISTS user_identities;

ALTER TABLE user_sessions DROP COLUMN IF EXISTS auth_method;

-- Preserve rollback safety if any SSO-only users exist without a local password hash.
UPDATE users
SET password_hash = '!sso-only-unusable'
WHERE password_hash IS NULL;

ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL;

-- +goose StatementEnd
