package realtime

import (
	"github.com/google/uuid"

	"donezo-kanban/server/internal/model"
)

// Client -> Server WebSocket frame types.
const (
	MsgSubscribeBoard   = "SUBSCRIBE_BOARD"
	MsgUnsubscribeBoard = "UNSUBSCRIBE_BOARD"
)

// Server -> Client WebSocket frame types.
const (
	MsgSubscribed         = "SUBSCRIBED"
	MsgBoardEvent         = "BOARD_EVENT"
	MsgBoardAccessRevoked = "BOARD_ACCESS_REVOKED"
	MsgBoardRoleChanged   = "BOARD_ROLE_CHANGED"
	MsgNotification       = "NOTIFICATION"
	MsgError              = "ERROR"
)

// CloseCodeSessionRevoked is the WebSocket close code sent when a user's session is revoked or deactivated.
const CloseCodeSessionRevoked = 4001

// ClientFrame is decoded from incoming client WebSocket text frames.
type ClientFrame struct {
	Type     string    `json:"type"`
	BoardID  uuid.UUID `json:"boardId"`
	SinceSeq int64     `json:"sinceSeq,omitempty"`
}

// ServerFrame is encoded into outgoing server WebSocket text frames.
type ServerFrame struct {
	Type         string              `json:"type"`
	BoardID      *uuid.UUID          `json:"boardId,omitempty"`
	LastSeq      *int64              `json:"lastSeq,omitempty"`
	MinSeq       *int64              `json:"minSeq,omitempty"`
	Event        *model.BoardEvent   `json:"event,omitempty"`
	Role         model.BoardRole     `json:"role,omitempty"`
	CanComment   *bool               `json:"canComment,omitempty"`
	Notification *model.Notification `json:"notification,omitempty"`
	Code         string              `json:"code,omitempty"`
}
