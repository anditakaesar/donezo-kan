package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

const (
	boardEventsChannel = "board_events"
	userEventsChannel  = "user_events"

	ReasonLWWStale       = "LWW_STALE"
	ReasonEntityDeleted  = "ENTITY_DELETED"
	ReasonParentDeleted  = "PARENT_DELETED"
	ReasonEntityArchived = "ENTITY_ARCHIVED"
)

// Observer receives optional telemetry hooks for Prometheus metrics in Phase 5.
type Observer interface {
	OnOpOutcome(outcome string)
	OnHLCClamped()
	OnRebalance()
}

type noopObserver struct{}

func (noopObserver) OnOpOutcome(string) {}
func (noopObserver) OnHLCClamped()      {}
func (noopObserver) OnRebalance()       {}

// Service implements the full-board offline-first sync engine.
type Service struct {
	pool     *pgxpool.Pool
	observer Observer
	now      func() time.Time
}

// NewService constructs a sync Service backed by PostgreSQL.
func NewService(pool *pgxpool.Pool, observer Observer) *Service {
	if observer == nil {
		observer = noopObserver{}
	}
	return &Service{
		pool:     pool,
		observer: observer,
		now:      func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) nowMs() int64 {
	return s.now().UnixMilli()
}

type stagedEvent struct {
	Type    model.BoardEventType
	Payload any
}

type stagedNotification struct {
	UserID  uuid.UUID
	CardID  *uuid.UUID
	Type    model.NotificationType
	Payload any
}

type opContext struct {
	boardID      uuid.UUID
	callerUserID uuid.UUID
	clientID     string
	access       model.BoardAccess
	effectiveHLC hlc.HLC
	packedHLC    int64
	hlcWire      string
	actorID      string
	now          time.Time
}

type opOutcome struct {
	won           bool
	reason        string
	currentEntity any
	events        []stagedEvent
	notifications []stagedNotification
	activities    []stagedActivity
	rebalanced    bool
}

// ApplyOp executes a single idempotent board operation inside one ACID PostgreSQL transaction:
//  1. Resolves effective RBAC inside the tx.
//  2. Validates envelope, parses & clamps HLC (<= serverNow + 5s; rejects < serverNow - 30d), derives actorId.
//  3. Enforces board-scoped processed_ops(board_id, op_id) idempotency.
//  4. Executes row-locked entity mutation (per-field LWW / LWW-Element-Set / Delete-Wins / Rebalance).
//  5. Allocates contiguous per-board boards.last_seq LAST to minimize lock contention.
//  6. Appends board_events + notifications and emits wake-up-only pg_notify (< 100 bytes).
func (s *Service) ApplyOp(ctx context.Context, boardID, callerUserID uuid.UUID, req model.OpRequest) (model.OpResponse, error) {
	now := s.now()
	serverNowMs := now.UnixMilli()

	if req.OpID == uuid.Nil {
		return model.OpResponse{}, fmt.Errorf("%w: opId is required", ErrInvalidPayload)
	}
	if req.ClientID == uuid.Nil {
		return model.OpResponse{}, fmt.Errorf("%w: clientId is required", ErrInvalidPayload)
	}

	parsedHLC, err := hlc.Parse(req.HLC)
	if err != nil {
		return model.OpResponse{}, fmt.Errorf("%w: %v", ErrInvalidPayload, err)
	}
	effectiveHLC, clamped, err := hlc.Clamp(parsedHLC, serverNowMs)
	if err != nil {
		if errors.Is(err, hlc.ErrClockTooStale) {
			return model.OpResponse{}, ErrClockTooStale
		}
		return model.OpResponse{}, fmt.Errorf("%w: %v", ErrInvalidPayload, err)
	}
	if clamped {
		s.observer.OnHLCClamped()
	}
	packedHLC, err := effectiveHLC.Pack()
	if err != nil {
		return model.OpResponse{}, fmt.Errorf("%w: %v", ErrInvalidPayload, err)
	}

	var resp model.OpResponse
	resp.ServerTimeMs = serverNowMs

	err = db.WithTx(ctx, s.pool, pgx.TxOptions{}, func(tx pgx.Tx) error {
		// 1. In-transaction hierarchical RBAC resolution.
		access, ok, err := auth.ResolveBoardAccess(ctx, tx, boardID, callerUserID)
		if err != nil {
			return err
		}
		if !ok {
			s.observer.OnOpOutcome("forbidden")
			return ErrForbiddenBoardWrite
		}

		// Role authorization gate before mutating or recording processed_ops.
		if err := authorizeOpType(access, req.Type); err != nil {
			s.observer.OnOpOutcome("forbidden")
			return err
		}

		// 2. Board-scoped idempotency guard.
		tag, err := tx.Exec(ctx, `
			INSERT INTO processed_ops (board_id, op_id, actor_user_id, created_at)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (board_id, op_id) DO NOTHING
		`, boardID, req.OpID, callerUserID, now)
		if err != nil {
			return fmt.Errorf("insert processed_ops: %w", err)
		}
		if tag.RowsAffected() == 0 {
			resp.AlreadyProcessed = true
			s.observer.OnOpOutcome("already_processed")
			return nil
		}

		oc := opContext{
			boardID:      boardID,
			callerUserID: callerUserID,
			clientID:     req.ClientID.String(),
			access:       access,
			effectiveHLC: effectiveHLC,
			packedHLC:    packedHLC,
			hlcWire:      effectiveHLC.String(),
			actorID:      callerUserID.String() + ":" + req.ClientID.String(),
			now:          now,
		}

		outcome, err := s.dispatchOp(ctx, tx, oc, req.Type, req.Payload)
		if err != nil {
			return err
		}

		if !outcome.won {
			won := false
			resp.Won = &won
			resp.Reason = outcome.reason
			resp.CurrentEntity = outcome.currentEntity
			s.observer.OnOpOutcome("lww_stale")
			return nil
		}

		if len(outcome.events) == 0 {
			return errors.New("winning op staged zero events")
		}

		// 3. Allocate contiguous per-board seq LAST to minimize row-lock contention on boards.
		var endSeq int64
		err = tx.QueryRow(ctx, `
			UPDATE boards
			SET last_seq = last_seq + $2, updated_at = $3
			WHERE id = $1 AND deleted_at IS NULL
			RETURNING last_seq
		`, boardID, len(outcome.events), now).Scan(&endSeq)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrBoardNotFound
		}
		if err != nil {
			return fmt.Errorf("allocate board seq: %w", err)
		}

		startSeq := endSeq - int64(len(outcome.events)) + 1
		committedEvents := make([]model.BoardEvent, 0, len(outcome.events))

		for i, se := range outcome.events {
			seq := startSeq + int64(i)
			payloadBytes, err := json.Marshal(se.Payload)
			if err != nil {
				return fmt.Errorf("marshal event %s payload: %w", se.Type, err)
			}

			var createdAt time.Time
			if err := tx.QueryRow(ctx, `
				INSERT INTO board_events (board_id, seq, type, payload, actor_user_id, client_id, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7)
				RETURNING created_at
			`, boardID, seq, se.Type, payloadBytes, callerUserID, oc.clientID, now).Scan(&createdAt); err != nil {
				return fmt.Errorf("insert board_event seq=%d: %w", seq, err)
			}

			actorCopy := callerUserID
			committedEvents = append(committedEvents, model.BoardEvent{
				BoardID:     boardID,
				Seq:         seq,
				Type:        se.Type,
				Payload:     payloadBytes,
				ActorUserID: &actorCopy,
				ClientID:    oc.clientID,
				CreatedAt:   createdAt,
			})
		}

		// 4. Persist card action history entries in the same transaction.
		if len(outcome.activities) > 0 {
			if err := insertCardActivitiesTx(ctx, tx, boardID, callerUserID, now, outcome.activities); err != nil {
				return err
			}
		}

		// 5. Persist notifications & emit user_events wake-ups in the same transaction.
		for _, sn := range outcome.notifications {
			if sn.UserID == callerUserID {
				continue
			}
			notifPayload, err := json.Marshal(sn.Payload)
			if err != nil {
				return fmt.Errorf("marshal notification payload: %w", err)
			}
			var notifID uuid.UUID
			if err := tx.QueryRow(ctx, `
				INSERT INTO notifications (user_id, actor_user_id, board_id, card_id, type, payload, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7)
				RETURNING id
			`, sn.UserID, callerUserID, boardID, sn.CardID, sn.Type, notifPayload, now).Scan(&notifID); err != nil {
				return fmt.Errorf("insert notification: %w", err)
			}
			wakeBytes, err := json.Marshal(map[string]string{
				"userId":         sn.UserID.String(),
				"notificationId": notifID.String(),
			})
			if err != nil {
				return fmt.Errorf("marshal user_events wake-up: %w", err)
			}
			if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, userEventsChannel, string(wakeBytes)); err != nil {
				return fmt.Errorf("pg_notify user_events: %w", err)
			}
		}

		// 5. Wake-up-only pg_notify (< 100 bytes) for board_events.
		wakePayload, err := json.Marshal(map[string]any{
			"boardId": boardID.String(),
			"seq":     endSeq,
		})
		if err != nil {
			return fmt.Errorf("marshal board_events wake-up: %w", err)
		}
		if _, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, boardEventsChannel, string(wakeBytesOrPayload(wakePayload))); err != nil {
			return fmt.Errorf("pg_notify board_events: %w", err)
		}

		won := true
		resp.Won = &won
		resp.Events = committedEvents
		s.observer.OnOpOutcome("won")
		if outcome.rebalanced {
			s.observer.OnRebalance()
		}
		return nil
	})
	if err != nil {
		if !errors.Is(err, ErrForbiddenBoardWrite) && !errors.Is(err, ErrForbiddenComment) && !errors.Is(err, ErrInvalidPayload) && !errors.Is(err, ErrClockTooStale) {
			s.observer.OnOpOutcome("error")
		}
		return model.OpResponse{}, err
	}

	return resp, nil
}

func wakeBytesOrPayload(b []byte) []byte {
	return b
}

func authorizeOpType(access model.BoardAccess, opType model.BoardEventType) error {
	switch opType {
	case model.EventCommentCreated:
		if !auth.CanCreateComment(access) {
			return ErrForbiddenComment
		}
		return nil
	case model.EventCommentUpdated, model.EventCommentDeleted:
		// Author/owner check runs after locking the target comment row inside the handler.
		return nil
	case model.EventListCreated, model.EventListUpdated, model.EventListMoved, model.EventListDeleted,
		model.EventListCardsArchived,
		model.EventCardCreated, model.EventCardDuplicated, model.EventCardUpdated, model.EventCardMoved, model.EventCardDeleted,
		model.EventCardArchived, model.EventCardUnarchived,
		model.EventLabelCreated, model.EventLabelUpdated, model.EventLabelDeleted,
		model.EventCardLabelAttached, model.EventCardLabelDetached,
		model.EventCardAssigneeAdded, model.EventCardAssigneeRemoved,
		model.EventTaskListCreated, model.EventTaskListUpdated, model.EventTaskListMoved, model.EventTaskListDeleted,
		model.EventTaskCreated, model.EventTaskUpdated, model.EventTaskMoved, model.EventTaskDeleted,
		model.EventBaseCustomFieldGroupCreated, model.EventBaseCustomFieldGroupUpdated, model.EventBaseCustomFieldGroupDeleted,
		model.EventCustomFieldGroupCreated, model.EventCustomFieldGroupUpdated, model.EventCustomFieldGroupMoved, model.EventCustomFieldGroupDeleted,
		model.EventCustomFieldCreated, model.EventCustomFieldUpdated, model.EventCustomFieldDeleted:
		if !auth.CanWriteBoard(access) {
			return ErrForbiddenBoardWrite
		}
		return nil
	default:
		return fmt.Errorf("%w: unsupported op type %q", ErrInvalidPayload, opType)
	}
}

func (s *Service) dispatchOp(ctx context.Context, tx pgx.Tx, oc opContext, opType model.BoardEventType, raw json.RawMessage) (opOutcome, error) {
	switch opType {
	case model.EventListCreated:
		return handleListCreated(ctx, tx, oc, raw)
	case model.EventListUpdated:
		return handleListUpdated(ctx, tx, oc, raw)
	case model.EventListMoved:
		return handleListMoved(ctx, tx, oc, raw)
	case model.EventListDeleted:
		return handleListDeleted(ctx, tx, oc, raw)
	case model.EventListCardsArchived:
		return handleListCardsArchived(ctx, tx, oc, raw)

	case model.EventCardCreated:
		return handleCardCreated(ctx, tx, oc, raw)
	case model.EventCardDuplicated:
		return handleCardDuplicated(ctx, tx, oc, raw)
	case model.EventCardUpdated:
		return handleCardUpdated(ctx, tx, oc, raw)
	case model.EventCardMoved:
		return handleCardMoved(ctx, tx, oc, raw)
	case model.EventCardDeleted:
		return handleCardDeleted(ctx, tx, oc, raw)
	case model.EventCardArchived:
		return handleCardArchived(ctx, tx, oc, raw)
	case model.EventCardUnarchived:
		return handleCardUnarchived(ctx, tx, oc, raw)

	case model.EventLabelCreated:
		return handleLabelCreated(ctx, tx, oc, raw)
	case model.EventLabelUpdated:
		return handleLabelUpdated(ctx, tx, oc, raw)
	case model.EventLabelDeleted:
		return handleLabelDeleted(ctx, tx, oc, raw)
	case model.EventCardLabelAttached:
		return handleCardLabelToggled(ctx, tx, oc, raw, true)
	case model.EventCardLabelDetached:
		return handleCardLabelToggled(ctx, tx, oc, raw, false)

	case model.EventCardAssigneeAdded:
		return handleCardAssigneeToggled(ctx, tx, oc, raw, true)
	case model.EventCardAssigneeRemoved:
		return handleCardAssigneeToggled(ctx, tx, oc, raw, false)

	case model.EventTaskListCreated:
		return handleTaskListCreated(ctx, tx, oc, raw)
	case model.EventTaskListUpdated:
		return handleTaskListUpdated(ctx, tx, oc, raw)
	case model.EventTaskListMoved:
		return handleTaskListMoved(ctx, tx, oc, raw)
	case model.EventTaskListDeleted:
		return handleTaskListDeleted(ctx, tx, oc, raw)

	case model.EventTaskCreated:
		return handleTaskCreated(ctx, tx, oc, raw)
	case model.EventTaskUpdated:
		return handleTaskUpdated(ctx, tx, oc, raw)
	case model.EventTaskMoved:
		return handleTaskMoved(ctx, tx, oc, raw)
	case model.EventTaskDeleted:
		return handleTaskDeleted(ctx, tx, oc, raw)

	case model.EventCommentCreated:
		return handleCommentCreated(ctx, tx, oc, raw)
	case model.EventCommentUpdated:
		return handleCommentUpdated(ctx, tx, oc, raw)
	case model.EventCommentDeleted:
		return handleCommentDeleted(ctx, tx, oc, raw)

	case model.EventBaseCustomFieldGroupCreated:
		return handleBaseCustomFieldGroupCreated(ctx, tx, oc, raw)
	case model.EventBaseCustomFieldGroupUpdated:
		return handleBaseCustomFieldGroupUpdated(ctx, tx, oc, raw)
	case model.EventBaseCustomFieldGroupDeleted:
		return handleBaseCustomFieldGroupDeleted(ctx, tx, oc, raw)

	case model.EventCustomFieldGroupCreated:
		return handleCustomFieldGroupCreated(ctx, tx, oc, raw)
	case model.EventCustomFieldGroupUpdated:
		return handleCustomFieldGroupUpdated(ctx, tx, oc, raw)
	case model.EventCustomFieldGroupMoved:
		return handleCustomFieldGroupMoved(ctx, tx, oc, raw)
	case model.EventCustomFieldGroupDeleted:
		return handleCustomFieldGroupDeleted(ctx, tx, oc, raw)

	case model.EventCustomFieldCreated:
		return handleCustomFieldCreated(ctx, tx, oc, raw)
	case model.EventCustomFieldUpdated:
		return handleCustomFieldUpdated(ctx, tx, oc, raw)
	case model.EventCustomFieldDeleted:
		return handleCustomFieldDeleted(ctx, tx, oc, raw)

	default:
		return opOutcome{}, fmt.Errorf("%w: unsupported op type %q", ErrInvalidPayload, opType)
	}
}
