# Distilled Schema Design (`schema.dbml`)

This document summarizes how the extracted production Kanban schema was trimmed, normalized, and adapted to fit `mvp-kanban`'s offline-first sync architecture.

View the ERD directly in [schema.dbml](./production/schema.dbml) (supports VS Code's DBML Live Preview extension) and the full production blueprint in [production-architecture.md](./production/production-architecture.md).

## 1. Tables Split (Removed Over-Responsibility)

| Original Table | Split Into | Why |
| --- | --- | --- |
| `user_account` (32 columns) | `users`, `user_preferences`, `user_sessions`, `auth_tokens` | Separates core identity from UI flags, hashed session tokens, and single-use hashed invite/reset tokens (`identity_providers` deferred to v2 SSO). |
| `project.owner_project_manager_id` + `project_manager` | `project_members` (`role`: `owner` / `admin` / `member`) | One consistent membership model for ownership and transfers. |
| `board_membership` (redundant `project_id`) | `board_members` (`role`: `owner` / `editor` / `viewer`, `can_comment`) | Drops redundant `project_id` that could drift from `boards.project_id`. |

## 2. Tables & Columns Stripped

**Dropped tables (outside MVP/v2 core scope):**
- Instance/ops artifacts: `migration`, `migration_lock`, `migration_backup`, `internal_config`, `config` (SMTP), `storage_usage`.
- Blob/file subsystems: `uploaded_file` (drift-prone refcount), `background_image`, `attachment` (re-add with pre-signed S3/R2 uploads when needed).
- Deferred product extras: `custom_field*` (4 tables + `base_custom_field_group`), `webhook`, `notification_service`, `project_favorite`, `board_subscription`, `card_subscription`, `trusted_device`.
- Redundant feed table: `action` (superseded by the contiguous `board_events` log).

**Dropped columns on kept tables:**
- `users`: `phone`, `organization`, `language`, `terms_signature`, `terms_accepted_at`, `auto_logout_mode`, `is_sso_user`, `username`, single `api_key_*`, `totp_*`, and UI defaults.
- `boards`: `default_view`, `default_card_type`, `limit_card_types_to_default_one`, `always_display_card_creator`, `expand_task_lists_by_default`, `display_card_ages`.
- `projects`: `background_image_id`, `background_type`, `background_gradient`, `is_hidden`.
- `cards`: `cover_attachment_id`, `type`, `stopwatch`, `comments_total` (derived), `is_closed` (replaced by `deleted_at` tombstone).
- `lists`: `type` (replaced by `deleted_at` tombstone).
- `task_lists`: `show_on_front_of_card`, `hide_completed_tasks`.
- Pure join tables (`card_labels`, `card_assignees`, `project_members`, `board_members`): dropped redundant surrogate `bigint id` in favor of natural composite primary keys.

## 3. Structural & Security Fixes Applied

- **Foreign keys everywhere**: Every relationship is enforced, including composite board-scoped FKs (`cards.(list_id, board_id) -> lists.(id, board_id)`, `card_labels.(card_id, board_id)`, `card_labels.(label_id, board_id)`, `task_lists.(card_id, board_id)`, `tasks.(task_list_id, board_id)`, `comments.(card_id, board_id)`) so cross-board tampering is impossible at the database layer.
- **Hashed tokens only**: `user_sessions.token_hash` and `auth_tokens.token_hash` store SHA-256 digests only (never plaintext session, invite, or reset tokens).
- **Correct PostgreSQL types**: `timestamptz` everywhere (instead of timezone-naive `timestamp`) and `jsonb` everywhere (instead of `json`).
- **Query-aligned composite indexes**: `cards(list_id, position)`, `lists(board_id, position)`, `boards(project_id, position)`, `tasks(task_list_id, position)`, `notifications(user_id, is_read, created_at)`, and `comments(card_id, created_at)`.

## 4. Offline-First Sync Backbone Preserved

- **Client-generated UUID PKs** on `lists`, `cards`, `labels`, `task_lists`, `tasks`, and `comments` so users can create items and nest/drag them while offline.
- **Per-field HLC LWW & LWW-Element-Set metadata** (`*_hlc` packed 64-bit HLC + server-derived `*_actor_id`) across `lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, and `comments`.
- **Permanent soft-delete tombstones** (`deleted_at`) across syncable entities, pruned only after the 30-day `boards.min_seq` retention watermark advances.
- **Per-board contiguous `seq` & retention watermark** via `boards.last_seq`, `boards.min_seq`, and `board_events(board_id, seq)` (fixing cross-board sequence gaps and enabling clean `410 Gone` snapshot resyncs).
- **Board-scoped idempotency** via `processed_ops(board_id, op_id)` so board resets and TTL cleanup never collide across boards.
- **Wake-up `pg_notify`**: Send only `{ boardId, seq }` to avoid PostgreSQL's 8 KB notification payload limit; listeners read full payloads from `board_events`.
