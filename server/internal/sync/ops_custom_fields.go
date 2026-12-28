package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"donezo-kanban/server/internal/hlc"
	"donezo-kanban/server/internal/model"
)

const (
	MaxCustomFieldNameLength  = 120
	MaxCustomFieldValueLength = 2000
	MaxCustomFieldsPerGroup   = 50
)

func validateCustomFieldName(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: name must not be empty", ErrInvalidPayload)
	}
	if len(trimmed) > MaxCustomFieldNameLength {
		return "", fmt.Errorf("%w: name exceeds %d characters", ErrInvalidPayload, MaxCustomFieldNameLength)
	}
	return trimmed, nil
}

func validateCustomFieldValue(raw string) (string, error) {
	if len(raw) > MaxCustomFieldValueLength {
		return "", fmt.Errorf("%w: value exceeds %d characters", ErrInvalidPayload, MaxCustomFieldValueLength)
	}
	return raw, nil
}

func validateBaseCustomFieldTemplates(raw []model.BaseCustomFieldTemplate) ([]model.BaseCustomFieldTemplate, error) {
	if len(raw) > MaxCustomFieldsPerGroup {
		return nil, fmt.Errorf("%w: base group cannot exceed %d fields", ErrInvalidPayload, MaxCustomFieldsPerGroup)
	}
	out := make([]model.BaseCustomFieldTemplate, 0, len(raw))
	for _, f := range raw {
		name, err := validateCustomFieldName(f.Name)
		if err != nil {
			return nil, err
		}
		out = append(out, model.BaseCustomFieldTemplate{
			Name:              name,
			ShowOnFrontOfCard: f.ShowOnFrontOfCard,
		})
	}
	return out, nil
}

// --- Base Custom Field Groups (Board-scoped copy-on-attach templates) ---

func handleBaseCustomFieldGroupCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		BaseGroupID uuid.UUID                       `json:"baseGroupId"`
		Name        string                          `json:"name"`
		Fields      []model.BaseCustomFieldTemplate `json:"fields"`
		Position    *float64                        `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.BaseGroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: baseGroupId is required", ErrInvalidPayload)
	}
	name, err := validateCustomFieldName(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	fields, err := validateBaseCustomFieldTemplates(p.Fields)
	if err != nil {
		return opOutcome{}, err
	}

	var pos float64
	if p.Position != nil {
		if !IsValidPosition(*p.Position) {
			return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
		}
		pos = *p.Position
	} else {
		var maxPos float64
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(MAX(position), 0)
			FROM base_custom_field_groups
			WHERE board_id = $1 AND deleted_at IS NULL
		`, oc.boardID).Scan(&maxPos); err != nil {
			return opOutcome{}, fmt.Errorf("compute next base_custom_field_group position: %w", err)
		}
		pos = maxPos + DefaultGap
	}

	if existing, _, exists, err := scanBaseCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.BaseGroupID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	fieldsBytes, err := json.Marshal(fields)
	if err != nil {
		return opOutcome{}, fmt.Errorf("marshal base custom field templates: %w", err)
	}

	var bg model.BaseCustomFieldGroup
	if err := tx.QueryRow(ctx, `
		INSERT INTO base_custom_field_groups (
			id, board_id, name, fields, position,
			meta_hlc, meta_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
		RETURNING id, board_id, name, position, created_at, updated_at, deleted_at
	`, p.BaseGroupID, oc.boardID, name, fieldsBytes, pos, oc.packedHLC, oc.actorID, oc.now).Scan(
		&bg.ID, &bg.BoardID, &bg.Name, &bg.Position, &bg.CreatedAt, &bg.UpdatedAt, &bg.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert base_custom_field_group: %w", err)
	}
	bg.Fields = fields
	bg.MetaHLC, bg.MetaActorID = oc.hlcWire, oc.actorID

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventBaseCustomFieldGroupCreated,
			Payload: map[string]any{"baseGroup": bg},
		}},
	}, nil
}

func handleBaseCustomFieldGroupUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		BaseGroupID uuid.UUID                        `json:"baseGroupId"`
		Name        *string                          `json:"name"`
		Fields      *[]model.BaseCustomFieldTemplate `json:"fields"`
		Position    *float64                         `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.BaseGroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: baseGroupId is required", ErrInvalidPayload)
	}
	if p.Name == nil && p.Fields == nil && p.Position == nil {
		return opOutcome{}, fmt.Errorf("%w: at least one field must be provided", ErrInvalidPayload)
	}

	cur, mHLC, exists, err := scanBaseCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.BaseGroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if !hlc.Wins(oc.packedHLC, oc.actorID, mHLC, cur.MetaActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if p.Name != nil {
		validName, err := validateCustomFieldName(*p.Name)
		if err != nil {
			return opOutcome{}, err
		}
		cur.Name = validName
	}
	if p.Fields != nil {
		validFields, err := validateBaseCustomFieldTemplates(*p.Fields)
		if err != nil {
			return opOutcome{}, err
		}
		cur.Fields = validFields
	}
	if p.Position != nil {
		if !IsValidPosition(*p.Position) {
			return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
		}
		cur.Position = *p.Position
	}

	fieldsBytes, err := json.Marshal(cur.Fields)
	if err != nil {
		return opOutcome{}, fmt.Errorf("marshal updated base custom field templates: %w", err)
	}

	cur.MetaHLC, cur.MetaActorID = oc.hlcWire, oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE base_custom_field_groups
		SET name = $1, fields = $2, position = $3,
		    meta_hlc = $4, meta_actor_id = $5, updated_at = $6
		WHERE id = $7 AND board_id = $8
		RETURNING updated_at
	`, cur.Name, fieldsBytes, cur.Position, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update base_custom_field_group: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventBaseCustomFieldGroupUpdated,
			Payload: map[string]any{"baseGroup": cur},
		}},
	}, nil
}

func handleBaseCustomFieldGroupDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		BaseGroupID uuid.UUID `json:"baseGroupId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.BaseGroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: baseGroupId is required", ErrInvalidPayload)
	}

	cur, _, exists, err := scanBaseCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.BaseGroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE base_custom_field_groups
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete base_custom_field_group: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventBaseCustomFieldGroupDeleted,
			Payload: map[string]any{
				"baseGroupId": cur.ID,
				"deletedAt":   cur.DeletedAt,
			},
		}},
	}, nil
}

// --- Card-scoped Custom Field Groups ---

func handleCustomFieldGroupCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		GroupID  uuid.UUID `json:"groupId"`
		CardID   uuid.UUID `json:"cardId"`
		Name     string    `json:"name"`
		Position float64   `json:"position"`
		Fields   []struct {
			FieldID           uuid.UUID `json:"fieldId"`
			Name              string    `json:"name"`
			ShowOnFrontOfCard bool      `json:"showOnFrontOfCard"`
			Position          float64   `json:"position"`
		} `json:"fields"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.GroupID == uuid.Nil || p.CardID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: groupId and cardId are required", ErrInvalidPayload)
	}
	name, err := validateCustomFieldName(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}
	if len(p.Fields) > MaxCustomFieldsPerGroup {
		return opOutcome{}, fmt.Errorf("%w: group cannot exceed %d fields", ErrInvalidPayload, MaxCustomFieldsPerGroup)
	}

	// Validate all cloned fields before mutating.
	seenFieldIDs := make(map[uuid.UUID]struct{}, len(p.Fields))
	type seedField struct {
		id          uuid.UUID
		name        string
		showOnFront bool
		position    float64
	}
	seeds := make([]seedField, 0, len(p.Fields))
	for _, f := range p.Fields {
		if f.FieldID == uuid.Nil {
			return opOutcome{}, fmt.Errorf("%w: fieldId is required for initial fields", ErrInvalidPayload)
		}
		if _, dup := seenFieldIDs[f.FieldID]; dup {
			return opOutcome{}, fmt.Errorf("%w: duplicate fieldId in initial fields", ErrInvalidPayload)
		}
		seenFieldIDs[f.FieldID] = struct{}{}
		fname, err := validateCustomFieldName(f.Name)
		if err != nil {
			return opOutcome{}, err
		}
		if !IsValidPosition(f.Position) {
			return opOutcome{}, fmt.Errorf("%w: invalid field position", ErrInvalidPayload)
		}
		seeds = append(seeds, seedField{
			id:          f.FieldID,
			name:        fname,
			showOnFront: f.ShowOnFrontOfCard,
			position:    f.Position,
		})
	}

	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, p.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	if existing, _, _, exists, err := scanCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.GroupID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var grp model.CustomFieldGroup
	if err := tx.QueryRow(ctx, `
		INSERT INTO custom_field_groups (
			id, board_id, card_id, name, position,
			placement_hlc, placement_actor_id,
			name_hlc, name_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $7, $8, $8)
		RETURNING id, board_id, card_id, name, position, created_at, updated_at, deleted_at
	`, p.GroupID, oc.boardID, p.CardID, name, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&grp.ID, &grp.BoardID, &grp.CardID, &grp.Name, &grp.Position, &grp.CreatedAt, &grp.UpdatedAt, &grp.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert custom_field_group: %w", err)
	}
	grp.PlacementHLC, grp.PlacementActorID = oc.hlcWire, oc.actorID
	grp.NameHLC, grp.NameActorID = oc.hlcWire, oc.actorID

	createdFields := make([]model.CustomField, 0, len(seeds))
	for _, sf := range seeds {
		var cf model.CustomField
		if err := tx.QueryRow(ctx, `
			INSERT INTO custom_fields (
				id, board_id, group_id, name, value, show_on_front, position,
				name_hlc, name_actor_id,
				value_hlc, value_actor_id,
				show_on_front_hlc, show_on_front_actor_id,
				created_at, updated_at
			) VALUES ($1, $2, $3, $4, '', $5, $6, $7, $8, $7, $8, $7, $8, $9, $9)
			RETURNING id, board_id, group_id, name, value, show_on_front, position, created_at, updated_at, deleted_at
		`, sf.id, oc.boardID, grp.ID, sf.name, sf.showOnFront, sf.position, oc.packedHLC, oc.actorID, oc.now).Scan(
			&cf.ID, &cf.BoardID, &cf.GroupID, &cf.Name, &cf.Value, &cf.ShowOnFrontOfCard, &cf.Position,
			&cf.CreatedAt, &cf.UpdatedAt, &cf.DeletedAt,
		); err != nil {
			return opOutcome{}, fmt.Errorf("insert cloned custom_field: %w", err)
		}
		cf.NameHLC, cf.NameActorID = oc.hlcWire, oc.actorID
		cf.ValueHLC, cf.ValueActorID = oc.hlcWire, oc.actorID
		cf.ShowOnFrontHLC, cf.ShowOnFrontActorID = oc.hlcWire, oc.actorID
		createdFields = append(createdFields, cf)
	}

	events := []stagedEvent{{
		Type: model.EventCustomFieldGroupCreated,
		Payload: map[string]any{
			"customFieldGroup": grp,
			"customFields":     createdFields,
		},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceCustomFieldGroups(ctx, tx, oc.boardID, grp.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleCustomFieldGroupUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		GroupID uuid.UUID `json:"groupId"`
		Name    string    `json:"name"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.GroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: groupId is required", ErrInvalidPayload)
	}
	name, err := validateCustomFieldName(p.Name)
	if err != nil {
		return opOutcome{}, err
	}

	cardID, exists, err := peekCustomFieldGroupCardID(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR UPDATE).
	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	cur, _, nHLC, exists, err := scanCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, nHLC, cur.NameActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	cur.Name = name
	cur.NameHLC, cur.NameActorID = oc.hlcWire, oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE custom_field_groups
		SET name = $1, name_hlc = $2, name_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Name, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update custom_field_group: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCustomFieldGroupUpdated,
			Payload: map[string]any{"customFieldGroup": cur},
		}},
	}, nil
}

func handleCustomFieldGroupMoved(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		GroupID  uuid.UUID `json:"groupId"`
		Position float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.GroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: groupId is required", ErrInvalidPayload)
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	cardID, exists, err := peekCustomFieldGroupCardID(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR UPDATE).
	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	cur, pHLC, _, exists, err := scanCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}
	if !hlc.Wins(oc.packedHLC, oc.actorID, pHLC, cur.PlacementActorID) {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	cur.Position = p.Position
	cur.PlacementHLC, cur.PlacementActorID = oc.hlcWire, oc.actorID
	if err := tx.QueryRow(ctx, `
		UPDATE custom_field_groups
		SET position = $1, placement_hlc = $2, placement_actor_id = $3, updated_at = $4
		WHERE id = $5 AND board_id = $6
		RETURNING updated_at
	`, cur.Position, oc.packedHLC, oc.actorID, oc.now, cur.ID, oc.boardID).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("move custom_field_group: %w", err)
	}

	events := []stagedEvent{{
		Type:    model.EventCustomFieldGroupMoved,
		Payload: map[string]any{"customFieldGroup": cur},
	}}
	rebalancedEvent, rebalanced, err := maybeRebalanceCustomFieldGroups(ctx, tx, oc.boardID, cur.CardID)
	if err != nil {
		return opOutcome{}, err
	}
	if rebalanced {
		events = append(events, rebalancedEvent)
	}

	return opOutcome{won: true, events: events, rebalanced: rebalanced}, nil
}

func handleCustomFieldGroupDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		GroupID uuid.UUID `json:"groupId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.GroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: groupId is required", ErrInvalidPayload)
	}

	cardID, exists, err := peekCustomFieldGroupCardID(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR UPDATE) -> custom_fields.
	cardActive, err := ensureCardActiveShareLock(ctx, tx, oc.boardID, cardID)
	if err != nil {
		return opOutcome{}, err
	}
	if !cardActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	cur, _, _, exists, err := scanCustomFieldGroupRawForUpdate(ctx, tx, oc.boardID, p.GroupID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE custom_field_groups
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete custom_field_group: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE custom_fields
		SET deleted_at = $1, updated_at = $1
		WHERE board_id = $2 AND group_id = $3 AND deleted_at IS NULL
	`, oc.now, oc.boardID, cur.ID); err != nil {
		return opOutcome{}, fmt.Errorf("cascade soft-delete custom_fields: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventCustomFieldGroupDeleted,
			Payload: map[string]any{
				"groupId":   cur.ID,
				"cardId":    cur.CardID,
				"deletedAt": cur.DeletedAt,
			},
		}},
	}, nil
}

// --- Custom Fields (free-text values with per-field LWW) ---

func handleCustomFieldCreated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		FieldID           uuid.UUID `json:"fieldId"`
		GroupID           uuid.UUID `json:"groupId"`
		Name              string    `json:"name"`
		Value             string    `json:"value"`
		ShowOnFrontOfCard bool      `json:"showOnFrontOfCard"`
		Position          float64   `json:"position"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.FieldID == uuid.Nil || p.GroupID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: fieldId and groupId are required", ErrInvalidPayload)
	}
	name, err := validateCustomFieldName(p.Name)
	if err != nil {
		return opOutcome{}, err
	}
	val, err := validateCustomFieldValue(p.Value)
	if err != nil {
		return opOutcome{}, err
	}
	if !IsValidPosition(p.Position) {
		return opOutcome{}, fmt.Errorf("%w: invalid position", ErrInvalidPayload)
	}

	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR NO KEY UPDATE)
	// so concurrent CUSTOM_FIELD_CREATED ops serialize on MaxCustomFieldsPerGroup.
	groupActive, err := ensureCustomFieldGroupAndCardActiveLock(ctx, tx, oc.boardID, p.GroupID, true)
	if err != nil {
		return opOutcome{}, err
	}
	if !groupActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	if existing, _, _, _, exists, err := scanCustomFieldRawForUpdate(ctx, tx, oc.boardID, p.FieldID); err != nil {
		return opOutcome{}, err
	} else if exists {
		reason := ReasonLWWStale
		if existing.DeletedAt != nil {
			reason = ReasonEntityDeleted
		}
		return opOutcome{won: false, reason: reason, currentEntity: existing}, nil
	}

	var count int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM custom_fields
		WHERE board_id = $1 AND group_id = $2 AND deleted_at IS NULL
	`, oc.boardID, p.GroupID).Scan(&count); err != nil {
		return opOutcome{}, fmt.Errorf("count group custom_fields: %w", err)
	}
	if count >= MaxCustomFieldsPerGroup {
		return opOutcome{}, fmt.Errorf("%w: group cannot exceed %d fields", ErrInvalidPayload, MaxCustomFieldsPerGroup)
	}

	var cf model.CustomField
	if err := tx.QueryRow(ctx, `
		INSERT INTO custom_fields (
			id, board_id, group_id, name, value, show_on_front, position,
			name_hlc, name_actor_id,
			value_hlc, value_actor_id,
			show_on_front_hlc, show_on_front_actor_id,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $8, $9, $8, $9, $10, $10)
		RETURNING id, board_id, group_id, name, value, show_on_front, position, created_at, updated_at, deleted_at
	`, p.FieldID, oc.boardID, p.GroupID, name, val, p.ShowOnFrontOfCard, p.Position, oc.packedHLC, oc.actorID, oc.now).Scan(
		&cf.ID, &cf.BoardID, &cf.GroupID, &cf.Name, &cf.Value, &cf.ShowOnFrontOfCard, &cf.Position,
		&cf.CreatedAt, &cf.UpdatedAt, &cf.DeletedAt,
	); err != nil {
		return opOutcome{}, fmt.Errorf("insert custom_field: %w", err)
	}
	cf.NameHLC, cf.NameActorID = oc.hlcWire, oc.actorID
	cf.ValueHLC, cf.ValueActorID = oc.hlcWire, oc.actorID
	cf.ShowOnFrontHLC, cf.ShowOnFrontActorID = oc.hlcWire, oc.actorID

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCustomFieldCreated,
			Payload: map[string]any{"customField": cf},
		}},
	}, nil
}

func handleCustomFieldUpdated(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		FieldID           uuid.UUID `json:"fieldId"`
		Name              *string   `json:"name"`
		Value             *string   `json:"value"`
		ShowOnFrontOfCard *bool     `json:"showOnFrontOfCard"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.FieldID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: fieldId is required", ErrInvalidPayload)
	}
	if p.Name == nil && p.Value == nil && p.ShowOnFrontOfCard == nil {
		return opOutcome{}, fmt.Errorf("%w: at least one field must be provided", ErrInvalidPayload)
	}

	groupID, exists, err := peekCustomFieldGroupID(ctx, tx, oc.boardID, p.FieldID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR SHARE) -> custom_fields (FOR UPDATE).
	groupActive, err := ensureCustomFieldGroupAndCardActiveLock(ctx, tx, oc.boardID, groupID, false)
	if err != nil {
		return opOutcome{}, err
	}
	if !groupActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	cur, nHLC, vHLC, sHLC, exists, err := scanCustomFieldRawForUpdate(ctx, tx, oc.boardID, p.FieldID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	anyWon := false
	nextNameHLC, nextNameActor := nHLC, cur.NameActorID
	nextValueHLC, nextValueActor := vHLC, cur.ValueActorID
	nextShowHLC, nextShowActor := sHLC, cur.ShowOnFrontActorID

	if p.Name != nil {
		validName, err := validateCustomFieldName(*p.Name)
		if err != nil {
			return opOutcome{}, err
		}
		if hlc.Wins(oc.packedHLC, oc.actorID, nHLC, cur.NameActorID) {
			cur.Name = validName
			cur.NameHLC, cur.NameActorID = oc.hlcWire, oc.actorID
			nextNameHLC, nextNameActor = oc.packedHLC, oc.actorID
			anyWon = true
		}
	}

	if p.Value != nil {
		validVal, err := validateCustomFieldValue(*p.Value)
		if err != nil {
			return opOutcome{}, err
		}
		if hlc.Wins(oc.packedHLC, oc.actorID, vHLC, cur.ValueActorID) {
			cur.Value = validVal
			cur.ValueHLC, cur.ValueActorID = oc.hlcWire, oc.actorID
			nextValueHLC, nextValueActor = oc.packedHLC, oc.actorID
			anyWon = true
		}
	}

	if p.ShowOnFrontOfCard != nil {
		if hlc.Wins(oc.packedHLC, oc.actorID, sHLC, cur.ShowOnFrontActorID) {
			cur.ShowOnFrontOfCard = *p.ShowOnFrontOfCard
			cur.ShowOnFrontHLC, cur.ShowOnFrontActorID = oc.hlcWire, oc.actorID
			nextShowHLC, nextShowActor = oc.packedHLC, oc.actorID
			anyWon = true
		}
	}

	if !anyWon {
		return opOutcome{won: false, reason: ReasonLWWStale, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE custom_fields
		SET name = $1, name_hlc = $2, name_actor_id = $3,
		    value = $4, value_hlc = $5, value_actor_id = $6,
		    show_on_front = $7, show_on_front_hlc = $8, show_on_front_actor_id = $9,
		    updated_at = $10
		WHERE id = $11 AND board_id = $12
		RETURNING updated_at
	`, cur.Name, nextNameHLC, nextNameActor,
		cur.Value, nextValueHLC, nextValueActor,
		cur.ShowOnFrontOfCard, nextShowHLC, nextShowActor,
		oc.now, cur.ID, oc.boardID,
	).Scan(&cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("update custom_field: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type:    model.EventCustomFieldUpdated,
			Payload: map[string]any{"customField": cur},
		}},
	}, nil
}

func handleCustomFieldDeleted(ctx context.Context, tx pgx.Tx, oc opContext, raw json.RawMessage) (opOutcome, error) {
	var p struct {
		FieldID uuid.UUID `json:"fieldId"`
	}
	if err := decodeStrictPayload(raw, &p); err != nil {
		return opOutcome{}, err
	}
	if p.FieldID == uuid.Nil {
		return opOutcome{}, fmt.Errorf("%w: fieldId is required", ErrInvalidPayload)
	}

	groupID, exists, err := peekCustomFieldGroupID(ctx, tx, oc.boardID, p.FieldID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	// Canonical lock order: cards (FOR SHARE) -> custom_field_groups (FOR SHARE) -> custom_fields (FOR UPDATE).
	groupActive, err := ensureCustomFieldGroupAndCardActiveLock(ctx, tx, oc.boardID, groupID, false)
	if err != nil {
		return opOutcome{}, err
	}
	if !groupActive {
		return opOutcome{won: false, reason: ReasonParentDeleted}, nil
	}

	cur, _, _, _, exists, err := scanCustomFieldRawForUpdate(ctx, tx, oc.boardID, p.FieldID)
	if err != nil {
		return opOutcome{}, err
	}
	if !exists {
		return opOutcome{won: false, reason: ReasonEntityDeleted}, nil
	}
	if cur.DeletedAt != nil {
		return opOutcome{won: false, reason: ReasonEntityDeleted, currentEntity: cur}, nil
	}

	if err := tx.QueryRow(ctx, `
		UPDATE custom_fields
		SET deleted_at = $1, updated_at = $1
		WHERE id = $2 AND board_id = $3
		RETURNING deleted_at, updated_at
	`, oc.now, cur.ID, oc.boardID).Scan(&cur.DeletedAt, &cur.UpdatedAt); err != nil {
		return opOutcome{}, fmt.Errorf("soft-delete custom_field: %w", err)
	}

	return opOutcome{
		won: true,
		events: []stagedEvent{{
			Type: model.EventCustomFieldDeleted,
			Payload: map[string]any{
				"fieldId":   cur.ID,
				"groupId":   cur.GroupID,
				"deletedAt": cur.DeletedAt,
			},
		}},
	}, nil
}

// --- Helpers & Rebalancing ---

func peekCustomFieldGroupCardID(ctx context.Context, tx pgx.Tx, boardID, groupID uuid.UUID) (uuid.UUID, bool, error) {
	var cardID uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT card_id
		FROM custom_field_groups
		WHERE id = $1 AND board_id = $2
	`, groupID, boardID).Scan(&cardID)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("peek custom_field_group card_id: %w", err)
	}
	return cardID, true, nil
}

func peekCustomFieldGroupID(ctx context.Context, tx pgx.Tx, boardID, fieldID uuid.UUID) (uuid.UUID, bool, error) {
	var groupID uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT group_id
		FROM custom_fields
		WHERE id = $1 AND board_id = $2
	`, fieldID, boardID).Scan(&groupID)
	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("peek custom_field group_id: %w", err)
	}
	return groupID, true, nil
}

// ensureCustomFieldGroupAndCardActiveLock acquires locks strictly in canonical parent-to-child order:
// cards (FOR SHARE) -> custom_field_groups (FOR SHARE or FOR NO KEY UPDATE).
func ensureCustomFieldGroupAndCardActiveLock(ctx context.Context, tx pgx.Tx, boardID, groupID uuid.UUID, forNoKeyUpdate bool) (bool, error) {
	cardID, exists, err := peekCustomFieldGroupCardID(ctx, tx, boardID, groupID)
	if err != nil {
		return false, err
	}
	if !exists {
		return false, nil
	}
	cardActive, err := ensureCardActiveShareLock(ctx, tx, boardID, cardID)
	if err != nil {
		return false, err
	}
	if !cardActive {
		return false, nil
	}

	query := `
		SELECT true
		FROM custom_field_groups
		WHERE id = $1 AND board_id = $2 AND card_id = $3 AND deleted_at IS NULL
	`
	if forNoKeyUpdate {
		query += ` FOR NO KEY UPDATE`
	} else {
		query += ` FOR SHARE`
	}
	var groupActive bool
	err = tx.QueryRow(ctx, query, groupID, boardID, cardID).Scan(&groupActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("lock custom_field_group: %w", err)
	}
	return groupActive, nil
}

func scanBaseCustomFieldGroupRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, baseGroupID uuid.UUID) (model.BaseCustomFieldGroup, int64, bool, error) {
	var bg model.BaseCustomFieldGroup
	var fieldsRaw []byte
	var mHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, name, fields, position,
		       meta_hlc, meta_actor_id, created_at, updated_at, deleted_at
		FROM base_custom_field_groups
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, baseGroupID, boardID).Scan(
		&bg.ID, &bg.BoardID, &bg.Name, &fieldsRaw, &bg.Position,
		&mHLC, &bg.MetaActorID, &bg.CreatedAt, &bg.UpdatedAt, &bg.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.BaseCustomFieldGroup{}, 0, false, nil
	}
	if err != nil {
		return model.BaseCustomFieldGroup{}, 0, false, fmt.Errorf("lock base_custom_field_group: %w", err)
	}
	bg.MetaHLC, _ = hlc.FormatPacked(mHLC)
	bg.Fields = make([]model.BaseCustomFieldTemplate, 0)
	if len(fieldsRaw) > 0 {
		_ = json.Unmarshal(fieldsRaw, &bg.Fields)
	}
	return bg, mHLC, true, nil
}

func scanCustomFieldGroupRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, groupID uuid.UUID) (model.CustomFieldGroup, int64, int64, bool, error) {
	var g model.CustomFieldGroup
	var pHLC, nHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, card_id, name, position,
		       placement_hlc, placement_actor_id,
		       name_hlc, name_actor_id,
		       created_at, updated_at, deleted_at
		FROM custom_field_groups
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, groupID, boardID).Scan(
		&g.ID, &g.BoardID, &g.CardID, &g.Name, &g.Position,
		&pHLC, &g.PlacementActorID, &nHLC, &g.NameActorID,
		&g.CreatedAt, &g.UpdatedAt, &g.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.CustomFieldGroup{}, 0, 0, false, nil
	}
	if err != nil {
		return model.CustomFieldGroup{}, 0, 0, false, fmt.Errorf("lock custom_field_group: %w", err)
	}
	g.PlacementHLC, _ = hlc.FormatPacked(pHLC)
	g.NameHLC, _ = hlc.FormatPacked(nHLC)
	return g, pHLC, nHLC, true, nil
}

func scanCustomFieldRawForUpdate(ctx context.Context, tx pgx.Tx, boardID, fieldID uuid.UUID) (model.CustomField, int64, int64, int64, bool, error) {
	var cf model.CustomField
	var nHLC, vHLC, sHLC int64
	err := tx.QueryRow(ctx, `
		SELECT id, board_id, group_id, name, value, show_on_front, position,
		       name_hlc, name_actor_id,
		       value_hlc, value_actor_id,
		       show_on_front_hlc, show_on_front_actor_id,
		       created_at, updated_at, deleted_at
		FROM custom_fields
		WHERE id = $1 AND board_id = $2
		FOR UPDATE
	`, fieldID, boardID).Scan(
		&cf.ID, &cf.BoardID, &cf.GroupID, &cf.Name, &cf.Value, &cf.ShowOnFrontOfCard, &cf.Position,
		&nHLC, &cf.NameActorID, &vHLC, &cf.ValueActorID, &sHLC, &cf.ShowOnFrontActorID,
		&cf.CreatedAt, &cf.UpdatedAt, &cf.DeletedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return model.CustomField{}, 0, 0, 0, false, nil
	}
	if err != nil {
		return model.CustomField{}, 0, 0, 0, false, fmt.Errorf("lock custom_field: %w", err)
	}
	cf.NameHLC, _ = hlc.FormatPacked(nHLC)
	cf.ValueHLC, _ = hlc.FormatPacked(vHLC)
	cf.ShowOnFrontHLC, _ = hlc.FormatPacked(sHLC)
	return cf, nHLC, vHLC, sHLC, true, nil
}

func maybeRebalanceCustomFieldGroups(ctx context.Context, tx pgx.Tx, boardID, cardID uuid.UUID) (stagedEvent, bool, error) {
	rows, err := tx.Query(ctx, `
		SELECT id, position
		FROM custom_field_groups
		WHERE board_id = $1 AND card_id = $2 AND deleted_at IS NULL
		ORDER BY position ASC, id ASC
		FOR UPDATE
	`, boardID, cardID)
	if err != nil {
		return stagedEvent{}, false, fmt.Errorf("lock custom_field_groups for rebalance: %w", err)
	}
	items := make([]PositionedItem, 0)
	for rows.Next() {
		var it PositionedItem
		if err := rows.Scan(&it.ID, &it.Position); err != nil {
			rows.Close()
			return stagedEvent{}, false, err
		}
		items = append(items, it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return stagedEvent{}, false, err
	}

	if !NeedsRebalance(items) {
		return stagedEvent{}, false, nil
	}

	rebalanced := ComputeRebalancedPositions(items)
	for _, it := range rebalanced {
		// Rebalance NEVER modifies placement_hlc or placement_actor_id.
		if _, err := tx.Exec(ctx, `
			UPDATE custom_field_groups
			SET position = $1
			WHERE id = $2 AND board_id = $3
		`, it.Position, it.ID, boardID); err != nil {
			return stagedEvent{}, false, fmt.Errorf("rebalance custom_field_group %s: %w", it.ID, err)
		}
	}
	return stagedEvent{
		Type: model.EventCustomFieldGroupRebalanced,
		Payload: map[string]any{
			"cardId": cardID,
			"groups": rebalanced,
		},
	}, true, nil
}
