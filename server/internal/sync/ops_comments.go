package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

var mentionEmailRegex = regexp.MustCompile(`@([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})`)

func handleCommentCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CommentID uuid.UUID `json:"commentId"`
		CardID    uuid.UUID `json:"cardId"`
		Body      string    `json:"body"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CommentID == uuid.Nil || p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: commentId and cardId are required", ErrInvalidPayload)
	}
	body, err := validateCommentBody(p.Body)
	if err != nil {
		return opOutcome{}, err
	}

	// Share-lock parent card and capture title & creator for notifications.
	var (
		cardTitle      string
		creatorUserID  *uuid.UUID
		cardDeletedAt  *time.Time
		cardArchivedAt *time.Time
	)
	err = tx.QueryRow(ctx, `
		SELECT title, creator_user_id, deleted_at, archived_at
		FROM cards
		WHERE id = $1 AND board_id = $2
		FOR SHARE
	`, p.CardID, oc.boardID).Scan(&cardTitle, &creatorUserID, &cardDeletedAt, &cardArchivedAt)
	if errors.Is(err, pgx.ErrNoRows) || cardDeletedAt != nil || cardArchivedAt != nil {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}
	if err != nil {
		return opOutcome{}, fmt.Errorf("share-lock card for comment: %w", err)
	}

	if existing, _, exists, err := scanCommentRawForUpdate(ctx, tx, oc.boardID, p.CommentID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var cm model.Comment
	if err := tx.QueryRow(ctx, `
		INSERT INTO comments (
			id, board_id, card_id, author_user_id, body,
			body_hlc, body_actor_id, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
		RETURNING id, board_id, card_id, author_user_id, body, created_at, updated_at, deleted_at
	`, p.CommentID, oc.boardID, p.CardID, oc.callerUserID, body, oc.packedHLC, oc.actorID, oc.now).Scan(
		&cm.ID, &cm.BoardID, &cm.CardID, &cm.AuthorUserID, &cm.Body, &cm.CreatedAt, &cm.UpdatedAt, &cm.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert comment: %w", err)
	}
	cm.BodyHLC = oc.hlcWire
	cm.BodyActorID = oc.actorID

	notifications, err := collectCommentNotifications(ctx, tx, oc, p.CardID, cardTitle, creatorUserID, body, cm.ID)
	if err != nil {
		return opOutcome{}, err
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCommentCreated,
			Payload: map[string]any{"comment": cm},
		}},
		notifications: notifications,
		activities: []stagedActivity{{
			CardID: cm.CardID,
			Action: model.ActivityCommentAdded,
			Payload: map[string]any{
				"commentId": cm.ID,
			},
		}},
	}, nil
}

func handleCommentUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CommentID uuid.UUID `json:"commentId"`
		Body      string    `json:"body"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CommentID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: commentId is required", ErrInvalidPayload)
	}
	body, err := validateCommentBody(p.Body)
	if err != nil {
		return opOutcome{}, err
	}

	cardID, authorID, alreadyDeleted, found, err := peekCommentParentAndAuthor(ctx, tx, oc.boardID, p.CommentID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !auth.CanEditComment(authorID, oc.callerUserID) {
		return opOutcome{}, ErrForbiddenComment
	}
	if !alreadyDeleted {
		// Canonical parent -> child lock order: share-lock parent card before locking comment row.
		cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
		if err != nil {
			return opOutcome{}, err
		}
		if !cardActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, bHLC, exists, err := scanCommentRawForUpdate(ctx, tx, oc.boardID, p.CommentID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !auth.CanEditComment(cur.AuthorUserID, oc.callerUserID) {
		return opOutcome{}, ErrForbiddenComment
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, bHLC, cur.BodyActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	cur.Body = body
	cur.BodyHLC = oc.hlcWire
	cur.BodyActorID = oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE comments
		SET body = $1, body_hlc = $2, body_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Body, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update comment: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCommentUpdated,
			Payload: map[string]any{"comment": cur},
		}},
	}, nil
}

func handleCommentDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		CommentID uuid.UUID `json:"commentId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.CommentID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: commentId is required", ErrInvalidPayload)
	}

	cardID, authorID, alreadyDeleted, found, err := peekCommentParentAndAuthor(ctx, tx, oc.boardID, p.CommentID)
	if err != nil {
		return opOutcome{}, err
	}
	if !found {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !auth.CanDeleteComment(oc.access, authorID, oc.callerUserID) {
		return opOutcome{}, ErrForbiddenComment
	}
	if !alreadyDeleted {
		// Canonical parent -> child lock order: share-lock parent card before locking comment row.
		cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
		if err != nil {
			return opOutcome{}, err
		}
		if !cardActive {
			return opOutcome{won: false, reason: ReasonParentDeleted}, nil
		}
	}

	cur, _, exists, err := scanCommentRawForUpdate(ctx, tx, oc.boardID, p.CommentID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if !auth.CanDeleteComment(oc.access, cur.AuthorUserID, oc.callerUserID) {
		return opOutcome{}, ErrForbiddenComment
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE comments
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete comment: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventCommentDeleted,
			Payload: map[string]any{
				"commentId": cur.ID,
				"cardId":    cur.CardID,
				"deletedAt": cur.DeletedAt,
			},
		}},
		activities: []stagedActivity{{
			CardID: cur.CardID,
			Action: model.ActivityCommentDeleted,
			Payload: map[string]any{
				"commentId": cur.ID,
			},
		}},
	}, nil
}

func collectCommentNotifications(
	ctx context.Context,
	tx pgx.Tx,
	oc opContext,
	cardID uuid.UUID,
	cardTitle string,
	creatorUserID *uuid.UUID,
	body string,
	commentID uuid.UUID,
) ([]stagedNotification, error) {
	notified := map[uuid.UUID]bool{oc.callerUserID: true}
	var out []stagedNotification

	preview := body
	if len([]rune(preview)) > 140 {
		preview = string([]rune(preview)[:140]) + "..."
	}
	cid := cardID

	// 1. Parse @email mentions against active board members.
	matches := mentionEmailRegex.FindAllStringSubmatch(body, -1)
	if len(matches) > 0 {
		emailSet := make(map[string]struct{}, len(matches))
		emails := make([]string, 0, len(matches))
		for _, m := range matches {
			e := strings.ToLower(m[1])
			if _, seen := emailSet[e]; !seen {
				emailSet[e] = struct{}{}
				emails = append(emails, e)
			}
		}

		rows, err := tx.Query(ctx, `
			SELECT u.id
			FROM users u
			JOIN boards b ON b.id = $1 AND b.deleted_at IS NULL
			LEFT JOIN project_members pm ON pm.project_id = b.project_id AND pm.user_id = u.id AND pm.role IN ('owner', 'admin')
			LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = u.id
			WHERE lower(u.email) = ANY($2)
			  AND u.is_deactivated = false
			  AND (pm.user_id IS NOT NULL OR bm.user_id IS NOT NULL)
		`, oc.boardID, emails)
		if err != nil {
			return nil, fmt.Errorf("resolve mentioned board members: %w", err)
		}
		for rows.Next() {
			var uid uuid.UUID
			if err := rows.Scan(&uid); err != nil {
				rows.Close()
				return nil, err
			}
			if !notified[uid] {
				notified[uid] = true
				out = append(out, stagedNotification{
					UserID: uid,
					CardID: &cid,
					Type:   model.NotificationCardMentioned,
					Payload: map[string]any{
						"cardTitle": cardTitle,
						"commentId": commentID.String(),
						"preview":   preview,
					},
				})
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}

	// 2. Notify active card assignees, subscribed card creator (subscribe_to_own_cards),
	// and subscribed prior commenters (subscribe_when_commenting), if not already notified via @mention.
	rows, err := tx.Query(ctx, `
		SELECT user_id
		FROM card_assignees
		WHERE board_id = $1 AND card_id = $2 AND deleted_at IS NULL
	`, oc.boardID, cardID)
	if err != nil {
		return nil, fmt.Errorf("query card assignees for comment notification: %w", err)
	}
	var targets []uuid.UUID
	for rows.Next() {
		var uid uuid.UUID
		if err := rows.Scan(&uid); err != nil {
			rows.Close()
			return nil, err
		}
		targets = append(targets, uid)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	if creatorUserID != nil && !notified[*creatorUserID] {
		var subOwn bool
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(
				(SELECT subscribe_to_own_cards FROM user_preferences WHERE user_id = $1),
				true
			)
		`, *creatorUserID).Scan(&subOwn); err != nil {
			return nil, fmt.Errorf("check creator subscribe_to_own_cards preference: %w", err)
		}
		if subOwn {
			targets = append(targets, *creatorUserID)
		}
	}

	priorRows, err := tx.Query(ctx, `
		SELECT DISTINCT cm.author_user_id
		FROM comments cm
		LEFT JOIN user_preferences up ON up.user_id = cm.author_user_id
		WHERE cm.board_id = $1
		  AND cm.card_id = $2
		  AND cm.id <> $3
		  AND cm.deleted_at IS NULL
		  AND COALESCE(up.subscribe_when_commenting, true) = true
	`, oc.boardID, cardID, commentID)
	if err != nil {
		return nil, fmt.Errorf("query subscribed prior commenters: %w", err)
	}
	for priorRows.Next() {
		var uid uuid.UUID
		if err := priorRows.Scan(&uid); err != nil {
			priorRows.Close()
			return nil, err
		}
		targets = append(targets, uid)
	}
	priorRows.Close()
	if err := priorRows.Err(); err != nil {
		return nil, err
	}

	for _, uid := range targets {
		if notified[uid] {
			continue
		}
		// Only notify active users who still have board access.
		var userActive bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_deactivated = false)`, uid).Scan(&userActive); err != nil {
			return nil, fmt.Errorf("check comment notification target active: %w", err)
		}
		if !userActive {
			continue
		}
		if _, ok, err := auth.ResolveBoardAccess(ctx, tx, oc.boardID, uid); err != nil {
			return nil, err
		} else if !ok {
			continue
		}
		notified[uid] = true
		out = append(out, stagedNotification{
			UserID: uid,
			CardID: &cid,
			Type:   model.NotificationCardCommented,
			Payload: map[string]any{
				"cardTitle": cardTitle,
				"commentId": commentID.String(),
				"preview":   preview,
			},
		})
	}

	return out, nil
}

func peekCommentParentAndAuthor(ctx context.Context, tx pgx.Tx, boardID, commentID uuid.UUID) (uuid.UUID, uuid.UUID, bool, bool, error) {
	var cardID, authorID uuid.UUID
	var deletedAt *time.Time
	err := tx.QueryRow(ctx, `
		SELECT card_id, author_user_id, deleted_at
		FROM comments
		WHERE id = $1 AND board_id = $2
	`, commentID, boardID).Scan(&cardID, &authorID, &deletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, uuid.Nil, false, false, nil
	}
	if err != nil {
		return uuid.Nil, uuid.Nil, false, false, fmt.Errorf("peek comment parent: %w", err)
	}
	return cardID, authorID, deletedAt != nil, true, nil
}

func scanCommentRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, commentID uuid.UUID) (model.Comment, int64, bool, error) {
	var cm model.Comment
	var bHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, card_id, author_user_id, body,
		       body_hlc, body_actor_id, created_at, updated_at, deleted_at
		FROM comments
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, commentID, boardID).Scan(
		&cm.ID, &cm.BoardID, &cm.CardID, &cm.AuthorUserID, &cm.Body,
		&bHLC, &cm.BodyActorID, &cm.CreatedAt, &cm.UpdatedAt, &cm.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.Comment{}, 0, false, nil
	}
	if err != nil {
		return model.Comment{}, 0, false, fmt.Errorf("lock comment: %w", err)
	}
	cm.BodyHLC, _ = hlc.FormatPacked(bHLC)
	return cm, bHLC, true, nil
}
