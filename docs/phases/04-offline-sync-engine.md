# Phase 4: Full-Board Offline Sync Engine

## Goal

Implement the full transactional offline-first sync engine for every syncable board entity (`lists`, `cards`, `labels`, `card_labels`, `card_assignees`, `task_lists`, `tasks`, `comments`), including snapshot export, board-scoped idempotency, packed 64-bit HLC LWW & LWW-Element-Set conflict resolution, delete-wins tombstones, fractional position rebalancing without bumping `placement_hlc`, contiguous per-board `boards.last_seq` allocation, wake-up-only `pg_notify`, `410 Gone` watermark catch-up, and the hourly GC worker.

## Deliverables & Files to Create

- `server/internal/sync/position.go` & `position_test.go` — Fractional position helpers (`DefaultGap = 65536.0`, `MinGap = 0.0001`), finite positive validation (`!IsNaN && !IsInf && pos > 0`), adjacent-gap detection, and rebalance position computation (`65536 * (i + 1)`).
- `server/internal/sync/validation.go` — Strict payload validation per op type (client UUIDs, hard character caps: titles `<= 200`, descriptions `<= 50,000`, comments `<= 10,000`, label names `<= 50`, hex color regex `^#[0-9a-fA-F]{6}$`, valid positions, valid HLC strings).
- `server/internal/sync/snapshot.go` — `GetBoardSnapshot(ctx, pool, boardID, userID)` running inside a `REPEATABLE READ` read-only transaction so `lastSeq`, `minSeq`, `effectiveRole`, `canComment`, active entities (`deleted_at IS NULL`), and board `members` display info are point-in-time consistent.
- `server/internal/sync/events.go` — `GetBoardEvents(ctx, pool, boardID, userID, sinceSeq, limit)` returning `{ events, hasMore, lastSeq, serverTimeMs }`, or `410 Gone` (`{ code: "SYNC_HISTORY_EXPIRED", minSeq, lastSeq }`) when `sinceSeq < board.min_seq`.
- `server/internal/sync/ops.go` — Transactional `ApplyOp(ctx, pool, boardID, callerUserID, req)` orchestrator:
  1. Single tx: resolve effective RBAC (`403 FORBIDDEN_BOARD_WRITE` / `FORBIDDEN_COMMENT`).
  2. Validate payload, parse & clamp HLC (`<= serverNow + 5s`; `< serverNow - 30d` -> `422 CLOCK_TOO_STALE`), derive `effectiveActorId = userID + ":" + clientId`.
  3. Idempotency guard: `INSERT INTO processed_ops (board_id, op_id, actor_user_id) ... ON CONFLICT (board_id, op_id) DO NOTHING`.
  4. Dispatch to per-entity handler with canonical `FOR UPDATE` locking order.
  5. On lose (`LWW_STALE`, `ENTITY_DELETED`, `PARENT_DELETED`): commit `processed_ops` and return `200 OK { won: false, reason, currentEntity, serverTimeMs }`.
  6. On win: apply winning fields (+ rebalance if adjacent gap `< 0.0001` without modifying `placement_hlc`/`placement_actor_id`), allocate `boards.last_seq = last_seq + N` **last** in tx, append `board_events`, insert `notifications` for `CARD_ASSIGNEE_ADDED`, `COMMENT_CREATED`, and `@mentions` (excluding actor), emit wake-up-only `pg_notify('board_events', '{"boardId":"...","seq":...}')` (and `user_events` if notifications created), commit, and return `200 OK { won: true, events, serverTimeMs }`.
- Entity handler modules (modular, clean files under `server/internal/sync/`):
  - `ops_lists.go` — `LIST_CREATED`, `LIST_UPDATED`, `LIST_MOVED`, `LIST_DELETED` (+ `LIST_REBALANCED` on list gap `< 0.0001`).
  - `ops_cards.go` — `CARD_CREATED`, `CARD_UPDATED` (independent `title`, `description`, `due_date`/`is_due_completed` LWW), `CARD_MOVED` (verifies target list active; updates `prev_list_id`/`list_changed_at`; triggers `LIST_REBALANCED` with `listId` when card gap `< 0.0001`), `CARD_DELETED`.
  - `ops_labels.go` — `LABEL_CREATED`, `LABEL_UPDATED`, `LABEL_DELETED`, `CARD_LABEL_ATTACHED`, `CARD_LABEL_DETACHED` (LWW-Element-Set).
  - `ops_assignees.go` — `CARD_ASSIGNEE_ADDED` (verifies target user has effective board access), `CARD_ASSIGNEE_REMOVED` (LWW-Element-Set).
  - `ops_tasks.go` — `TASK_LIST_CREATED/UPDATED/MOVED/DELETED` (+ `TASK_LIST_REBALANCED`), `TASK_CREATED/UPDATED/MOVED/DELETED` (+ `TASK_REBALANCED`; verifies optional `assignee_user_id` board access and `linked_card_id` same-board active card).
  - `ops_comments.go` — `COMMENT_CREATED` (allowed for `owner`/`editor`, or `viewer` with `can_comment`), `COMMENT_UPDATED` (author-only + `body_hlc` LWW), `COMMENT_DELETED` (author or effective board `owner`).
- `server/internal/gc/gc.go` & `gc_integration_test.go` — Hourly background GC worker guarded by `pg_try_advisory_lock`:
  1. Delete `processed_ops` older than 48 hours.
  2. Per board with `board_events` older than 30 days: advance `boards.min_seq = GREATEST(min_seq, maxExpiredSeq)` and delete `board_events WHERE board_id = $1 AND seq <= maxExpiredSeq` in one tx.
  3. Hard-delete soft-deleted rows (`deleted_at < now() - 30 days`) in child-to-parent order (`comments`, `tasks`, `task_lists`, `card_labels`, `card_assignees`, `labels`, `cards`, `lists`).
  4. Prune expired `user_sessions` and `auth_tokens`.
- `server/internal/api/sync_handlers.go` — Mount `GET /api/boards/{boardId}/snapshot`, `POST /api/boards/{boardId}/ops` (128 KB body limit + per-`(userId, boardId)` rate limiter), `GET /api/boards/{boardId}/events`.
- `server/internal/sync/sync_integration_test.go` — Comprehensive real PostgreSQL integration tests (`TEST_DATABASE_URL`).

## Key Conflict & Concurrency Details

- **Canonical row-lock order** to eliminate deadlocks: `parent entity (list / card / task_list)` -> `target entity` -> `sibling rows ordered by (position, id)` (only on rebalance) -> `boards` row (`last_seq` update **last**).
- **`LIST_REBALANCED` payload discrimination**: When rebalancing columns on a board, payload is `{ scope: "lists", positions: [{ id, position }, ...] }`; when rebalancing cards in a list, payload is `{ scope: "cards", listId, positions: [{ id, position }, ...] }`. This stays 100% faithful to `schema.dbml`'s `board_event_type` enum while supporting both column and card rebalances cleanly.
- **Wake-up-only `pg_notify`**: Payload is strictly `{"boardId":"<uuid>","seq":<int64>}` (`< 80` bytes), preventing PostgreSQL's 8,000-byte `pg_notify` limit failure identified in `docs/mvp/retrospective.md`.
- **Notifications on `@mentions`**: Parse `@email` or `@<userId>` mentions in `COMMENT_CREATED` against active board members and insert `card_mentioned` notifications (deduplicated against `card_commented`).

## Verification Checklist

1. `go vet ./...` and `go build ./...` pass in `server/`.
2. Unit tests pass for `position.go` and payload validation.
3. `TEST_DATABASE_URL=... go test -v -race ./internal/sync/... ./internal/gc/...` passes real PostgreSQL integration tests covering:
   - Idempotency (`processed_ops` returns `alreadyProcessed: true` on duplicate `opId` without emitting a duplicate event or incrementing `last_seq`; same `opId` on a different board is isolated).
   - Concurrent goroutines racing `CARD_MOVED` and `CARD_UPDATED` on the same card row: zero deadlocks, contiguous `boards.last_seq` with no gaps, deterministic LWW winner, and concurrent rename + move both merge cleanly.
   - Future HLC clock-skew clamping (`serverNow + 1 hour` clamped to `serverNow + 5s`, cannot hijack later valid edits) and stale clock rejection (`422 CLOCK_TOO_STALE`).
   - Delete-wins tombstones (stale move/edit after delete returns `won: false, reason: ENTITY_DELETED`; moving a card into a soft-deleted list returns `won: false, reason: PARENT_DELETED`).
   - LWW-Element-Set convergence on `card_labels` and `card_assignees` (attach -> detach -> re-attach with higher HLC; invalid non-member assignee rejected).
   - Fractional rebalance triggered at `< 0.0001` resets positions to `65536 * (i + 1)` **without** modifying `placement_hlc` or `placement_actor_id`, emits `LIST_REBALANCED`, and keeps `pg_notify` payload `< 100` bytes.
   - RBAC enforcement inside `/ops`: `viewer` rejected with `403` on card edits; `viewer` with `can_comment=true` can post & edit own comment; non-author cannot edit comment; board `owner` can delete another user's comment.
   - GC worker advances `boards.min_seq`, prunes expired `processed_ops`/events/tombstones, and `GET /events?since=<stale>` returns `410 Gone` with `{ code: "SYNC_HISTORY_EXPIRED", minSeq, lastSeq }`.
