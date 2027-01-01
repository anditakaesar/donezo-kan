package model

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"
)

// AuthTokenType matches PostgreSQL enum auth_token_type.
type AuthTokenType string

const (
	AuthTokenInvite        AuthTokenType = "invite"
	AuthTokenPasswordReset AuthTokenType = "password_reset"
)

// ProjectRole matches PostgreSQL enum project_role.
type ProjectRole string

const (
	ProjectRoleOwner  ProjectRole = "owner"
	ProjectRoleAdmin  ProjectRole = "admin"
	ProjectRoleMember ProjectRole = "member"
)

// BoardRole matches PostgreSQL enum board_role.
type BoardRole string

const (
	BoardRoleOwner  BoardRole = "owner"
	BoardRoleEditor BoardRole = "editor"
	BoardRoleViewer BoardRole = "viewer"
)

// CanWrite returns true for board roles that may mutate board/card state (owner or editor).
func (r BoardRole) CanWrite() bool {
	return r == BoardRoleOwner || r == BoardRoleEditor
}

// IsPreviewableImageMime returns true ONLY for safe raster image MIME types (never SVG/HTML).
func IsPreviewableImageMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
		return true
	default:
		return false
	}
}

// NotificationType matches PostgreSQL enum notification_type.
type NotificationType string

const (
	NotificationCardAssigned  NotificationType = "card_assigned"
	NotificationCardCommented NotificationType = "card_commented"
	NotificationCardMentioned NotificationType = "card_mentioned"
	NotificationCardDueSoon   NotificationType = "card_due_soon"
	NotificationBoardInvited  NotificationType = "board_invited"
)

// BoardEventType matches PostgreSQL enum board_event_type (29 values).
type BoardEventType string

const (
	EventListCreated         BoardEventType = "LIST_CREATED"
	EventListMoved           BoardEventType = "LIST_MOVED"
	EventListUpdated         BoardEventType = "LIST_UPDATED"
	EventListRebalanced      BoardEventType = "LIST_REBALANCED"
	EventListDeleted         BoardEventType = "LIST_DELETED"
	EventListCardsArchived   BoardEventType = "LIST_CARDS_ARCHIVED"
	EventCardCreated         BoardEventType = "CARD_CREATED"
	EventCardDuplicated      BoardEventType = "CARD_DUPLICATED"
	EventCardMoved           BoardEventType = "CARD_MOVED"
	EventCardUpdated         BoardEventType = "CARD_UPDATED"
	EventCardDeleted         BoardEventType = "CARD_DELETED"
	EventCardArchived        BoardEventType = "CARD_ARCHIVED"
	EventCardUnarchived      BoardEventType = "CARD_UNARCHIVED"
	EventLabelCreated        BoardEventType = "LABEL_CREATED"
	EventLabelUpdated        BoardEventType = "LABEL_UPDATED"
	EventLabelDeleted        BoardEventType = "LABEL_DELETED"
	EventCardLabelAttached   BoardEventType = "CARD_LABEL_ATTACHED"
	EventCardLabelDetached   BoardEventType = "CARD_LABEL_DETACHED"
	EventCardAssigneeAdded   BoardEventType = "CARD_ASSIGNEE_ADDED"
	EventCardAssigneeRemoved BoardEventType = "CARD_ASSIGNEE_REMOVED"
	EventTaskListCreated     BoardEventType = "TASK_LIST_CREATED"
	EventTaskListUpdated     BoardEventType = "TASK_LIST_UPDATED"
	EventTaskListMoved       BoardEventType = "TASK_LIST_MOVED"
	EventTaskListRebalanced  BoardEventType = "TASK_LIST_REBALANCED"
	EventTaskListDeleted     BoardEventType = "TASK_LIST_DELETED"
	EventTaskCreated         BoardEventType = "TASK_CREATED"
	EventTaskUpdated         BoardEventType = "TASK_UPDATED"
	EventTaskMoved           BoardEventType = "TASK_MOVED"
	EventTaskRebalanced      BoardEventType = "TASK_REBALANCED"
	EventTaskDeleted         BoardEventType = "TASK_DELETED"
	EventCommentCreated             BoardEventType = "COMMENT_CREATED"
	EventCommentUpdated             BoardEventType = "COMMENT_UPDATED"
	EventCommentDeleted             BoardEventType = "COMMENT_DELETED"
	EventBaseCustomFieldGroupCreated BoardEventType = "BASE_CUSTOM_FIELD_GROUP_CREATED"
	EventBaseCustomFieldGroupUpdated BoardEventType = "BASE_CUSTOM_FIELD_GROUP_UPDATED"
	EventBaseCustomFieldGroupDeleted BoardEventType = "BASE_CUSTOM_FIELD_GROUP_DELETED"
	EventCustomFieldGroupCreated    BoardEventType = "CUSTOM_FIELD_GROUP_CREATED"
	EventCustomFieldGroupUpdated    BoardEventType = "CUSTOM_FIELD_GROUP_UPDATED"
	EventCustomFieldGroupMoved      BoardEventType = "CUSTOM_FIELD_GROUP_MOVED"
	EventCustomFieldGroupRebalanced BoardEventType = "CUSTOM_FIELD_GROUP_REBALANCED"
	EventCustomFieldGroupDeleted    BoardEventType = "CUSTOM_FIELD_GROUP_DELETED"
	EventCustomFieldCreated         BoardEventType = "CUSTOM_FIELD_CREATED"
	EventCustomFieldUpdated         BoardEventType = "CUSTOM_FIELD_UPDATED"
	EventCustomFieldDeleted         BoardEventType = "CUSTOM_FIELD_DELETED"
)

// User represents a core user identity (never serialize password_hash).
type User struct {
	ID                uuid.UUID `json:"id"`
	Email             string    `json:"email"`
	Name              string    `json:"name"`
	AvatarURL         *string   `json:"avatarUrl,omitempty"`
	PasswordHash      *string   `json:"-"`
	HasPassword       bool      `json:"hasPassword"`
	SSOLinked         bool      `json:"ssoLinked"`
	IsAdmin           bool      `json:"isAdmin"`
	IsDeactivated     bool      `json:"isDeactivated"`
	PasswordChangedAt time.Time `json:"passwordChangedAt"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

// UserPreferences stores per-user UI and notification preferences.
type UserPreferences struct {
	UserID                  uuid.UUID `json:"userId"`
	SubscribeToOwnCards     bool      `json:"subscribeToOwnCards"`
	SubscribeWhenCommenting bool      `json:"subscribeWhenCommenting"`
	Locale                  string    `json:"locale"`
	ProjectsSortMode        string    `json:"projectsSortMode"`
	UpdatedAt               time.Time `json:"updatedAt"`
}

// UserSessionSummary describes an active session for self-service device management
// without ever exposing token hashes.
type UserSessionSummary struct {
	ID         uuid.UUID `json:"id"`
	UserAgent  *string   `json:"userAgent,omitempty"`
	IsCurrent  bool      `json:"isCurrent"`
	CreatedAt  time.Time `json:"createdAt"`
	LastSeenAt time.Time `json:"lastSeenAt"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

// Project represents a top-level team container grouping boards.
type Project struct {
	ID              uuid.UUID  `json:"id"`
	Name            string     `json:"name"`
	Description     *string    `json:"description,omitempty"`
	BackgroundColor *string    `json:"backgroundColor,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	UpdatedAt       time.Time  `json:"updatedAt"`
	DeletedAt       *time.Time `json:"deletedAt,omitempty"`
}

// ProjectMember represents a user's project-level RBAC membership.
type ProjectMember struct {
	ProjectID uuid.UUID   `json:"projectId"`
	UserID    uuid.UUID   `json:"userId"`
	Role      ProjectRole `json:"role"`
	CreatedAt time.Time   `json:"createdAt"`
}

// Board represents a Kanban board with contiguous sync sequence and watermark.
type Board struct {
	ID        uuid.UUID  `json:"id"`
	ProjectID uuid.UUID  `json:"projectId"`
	Name      string     `json:"name"`
	Position  float64    `json:"position"`
	LastSeq   int64      `json:"lastSeq"`
	MinSeq    int64      `json:"minSeq"`
	CreatedAt time.Time  `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
	DeletedAt *time.Time `json:"deletedAt,omitempty"`
}

// BoardMember represents explicit board-level RBAC membership.
type BoardMember struct {
	BoardID    uuid.UUID `json:"boardId"`
	UserID     uuid.UUID `json:"userId"`
	Role       BoardRole `json:"role"`
	CanComment bool      `json:"canComment"`
	CreatedAt  time.Time `json:"createdAt"`
}

// BoardAccess captures resolved effective access for a caller on a board.
type BoardAccess struct {
	EffectiveRole BoardRole `json:"effectiveRole"`
	CanComment    bool      `json:"canComment"`
}

// List is an offline-creatable Kanban column with per-field HLC LWW metadata.
// HLC fields are encoded as canonical "<wallMs>:<counter>" strings in JSON.
type List struct {
	ID               uuid.UUID  `json:"id"`
	BoardID          uuid.UUID  `json:"boardId"`
	Title            string     `json:"title"`
	Color            *string    `json:"color,omitempty"`
	IsDone           bool       `json:"isDone"`
	Position         float64    `json:"position"`
	PlacementHLC     string     `json:"placementHlc"`
	PlacementActorID string     `json:"placementActorId"`
	TitleHLC         string     `json:"titleHlc"`
	TitleActorID     string     `json:"titleActorId"`
	ColorHLC         string     `json:"colorHlc"`
	ColorActorID     string     `json:"colorActorId"`
	IsDoneHLC        string     `json:"isDoneHlc"`
	IsDoneActorID    string     `json:"isDoneActorId"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	DeletedAt        *time.Time `json:"deletedAt,omitempty"`
}

// Card is an offline-creatable Kanban card with per-field HLC LWW metadata.
type Card struct {
	ID                 uuid.UUID  `json:"id"`
	BoardID            uuid.UUID  `json:"boardId"`
	ListID             uuid.UUID  `json:"listId"`
	CreatorUserID      *uuid.UUID `json:"creatorUserId,omitempty"`
	PrevListID         *uuid.UUID `json:"prevListId,omitempty"`
	Title              string     `json:"title"`
	Description        *string    `json:"description,omitempty"`
	StartDate          *time.Time `json:"startDate,omitempty"`
	DueDate            *time.Time `json:"dueDate,omitempty"`
	IsDueCompleted     bool       `json:"isDueCompleted"`
	Position           float64    `json:"position"`
	ListChangedAt      *time.Time `json:"listChangedAt,omitempty"`
	PlacementHLC       string     `json:"placementHlc"`
	PlacementActorID   string     `json:"placementActorId"`
	TitleHLC           string     `json:"titleHlc"`
	TitleActorID       string     `json:"titleActorId"`
	DescriptionHLC     string     `json:"descriptionHlc"`
	DescriptionActorID string     `json:"descriptionActorId"`
	StartDateHLC       string     `json:"startDateHlc"`
	StartDateActorID   string     `json:"startDateActorId"`
	DueDateHLC         string     `json:"dueDateHlc"`
	DueDateActorID     string     `json:"dueDateActorId"`
	ArchivedAt         *time.Time `json:"archivedAt,omitempty"`
	ArchivedHLC        string     `json:"archivedHlc"`
	ArchivedActorID    string     `json:"archivedActorId"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
	DeletedAt          *time.Time `json:"deletedAt,omitempty"`
}

// ArchivedCardSummary is a lightweight row returned by paginated archived-card listing.
type ArchivedCardSummary struct {
	Card          Card        `json:"card"`
	PrevListTitle *string     `json:"prevListTitle,omitempty"`
	PrevListAlive bool        `json:"prevListAlive"`
	LabelIDs      []uuid.UUID `json:"labelIds"`
	AssigneeIDs   []uuid.UUID `json:"assigneeIds"`
	TaskTotal     int         `json:"taskTotal"`
	TaskCompleted int         `json:"taskCompleted"`
	CommentCount  int         `json:"commentCount"`
}

// ArchivedCardDetail is the full read-only preview payload for a single archived card.
type ArchivedCardDetail struct {
	Card              Card               `json:"card"`
	PrevListTitle     *string            `json:"prevListTitle,omitempty"`
	PrevListAlive     bool               `json:"prevListAlive"`
	CardLabels        []CardLabel        `json:"cardLabels"`
	CardAssignees     []CardAssignee     `json:"cardAssignees"`
	TaskLists         []TaskList         `json:"taskLists"`
	Tasks             []Task             `json:"tasks"`
	Comments          []Comment          `json:"comments"`
	Attachments       []CardAttachment   `json:"attachments"`
	CustomFieldGroups []CustomFieldGroup `json:"customFieldGroups"`
	CustomFields      []CustomField      `json:"customFields"`
}

// BaseCustomFieldTemplate defines a single field template inside a board BaseCustomFieldGroup.
type BaseCustomFieldTemplate struct {
	Name              string `json:"name"`
	ShowOnFrontOfCard bool   `json:"showOnFrontOfCard"`
}

// BaseCustomFieldGroup is a reusable board-scoped copy-on-attach template.
type BaseCustomFieldGroup struct {
	ID          uuid.UUID                 `json:"id"`
	BoardID     uuid.UUID                 `json:"boardId"`
	Name        string                    `json:"name"`
	Fields      []BaseCustomFieldTemplate `json:"fields"`
	Position    float64                   `json:"position"`
	MetaHLC     string                    `json:"metaHlc"`
	MetaActorID string                    `json:"metaActorId"`
	CreatedAt   time.Time                 `json:"createdAt"`
	UpdatedAt   time.Time                 `json:"updatedAt"`
	DeletedAt   *time.Time                `json:"deletedAt,omitempty"`
}

// CustomFieldGroup is a card-scoped draggable container of custom fields.
type CustomFieldGroup struct {
	ID               uuid.UUID  `json:"id"`
	BoardID          uuid.UUID  `json:"boardId"`
	CardID           uuid.UUID  `json:"cardId"`
	Name             string     `json:"name"`
	Position         float64    `json:"position"`
	PlacementHLC     string     `json:"placementHlc"`
	PlacementActorID string     `json:"placementActorId"`
	NameHLC          string     `json:"nameHlc"`
	NameActorID      string     `json:"nameActorId"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	DeletedAt        *time.Time `json:"deletedAt,omitempty"`
}

// CustomField is a free-text custom field + value belonging to one CustomFieldGroup.
type CustomField struct {
	ID                 uuid.UUID  `json:"id"`
	BoardID            uuid.UUID  `json:"boardId"`
	GroupID            uuid.UUID  `json:"groupId"`
	Name               string     `json:"name"`
	Value              string     `json:"value"`
	ShowOnFrontOfCard  bool       `json:"showOnFrontOfCard"`
	Position           float64    `json:"position"`
	NameHLC            string     `json:"nameHlc"`
	NameActorID        string     `json:"nameActorId"`
	ValueHLC           string     `json:"valueHlc"`
	ValueActorID       string     `json:"valueActorId"`
	ShowOnFrontHLC     string     `json:"showOnFrontHlc"`
	ShowOnFrontActorID string     `json:"showOnFrontActorId"`
	CreatedAt          time.Time  `json:"createdAt"`
	UpdatedAt          time.Time  `json:"updatedAt"`
	DeletedAt          *time.Time `json:"deletedAt,omitempty"`
}

// CardAttachment represents metadata for an online-only file attached to a card.
type CardAttachment struct {
	ID             uuid.UUID  `json:"id"`
	BoardID        uuid.UUID  `json:"boardId"`
	CardID         uuid.UUID  `json:"cardId"`
	UploaderUserID *uuid.UUID `json:"uploaderUserId,omitempty"`
	UploaderName   string     `json:"uploaderName"`
	Filename       string     `json:"filename"`
	MimeType       string     `json:"mimeType"`
	SizeBytes      int64      `json:"sizeBytes"`
	IsImage        bool       `json:"isImage"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// Label is a board-scoped colored label.
type Label struct {
	ID               uuid.UUID  `json:"id"`
	BoardID          uuid.UUID  `json:"boardId"`
	Name             string     `json:"name"`
	Color            string     `json:"color"`
	Position         float64    `json:"position"`
	PlacementHLC     string     `json:"placementHlc"`
	PlacementActorID string     `json:"placementActorId"`
	MetaHLC          string     `json:"metaHlc"`
	MetaActorID      string     `json:"metaActorId"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	DeletedAt        *time.Time `json:"deletedAt,omitempty"`
}

// CardLabel represents an LWW-Element-Set attachment between a card and label.
type CardLabel struct {
	BoardID        uuid.UUID  `json:"boardId"`
	CardID         uuid.UUID  `json:"cardId"`
	LabelID        uuid.UUID  `json:"labelId"`
	UpdatedHLC     string     `json:"updatedHlc"`
	UpdatedActorID string     `json:"updatedActorId"`
	CreatedAt      time.Time  `json:"createdAt"`
	DeletedAt      *time.Time `json:"deletedAt,omitempty"`
}

// CardAssignee represents an LWW-Element-Set assignment of a user to a card.
type CardAssignee struct {
	BoardID        uuid.UUID  `json:"boardId"`
	CardID         uuid.UUID  `json:"cardId"`
	UserID         uuid.UUID  `json:"userId"`
	UpdatedHLC     string     `json:"updatedHlc"`
	UpdatedActorID string     `json:"updatedActorId"`
	CreatedAt      time.Time  `json:"createdAt"`
	DeletedAt      *time.Time `json:"deletedAt,omitempty"`
}

// TaskList is a named checklist inside a card.
type TaskList struct {
	ID               uuid.UUID  `json:"id"`
	BoardID          uuid.UUID  `json:"boardId"`
	CardID           uuid.UUID  `json:"cardId"`
	Name             string     `json:"name"`
	Position         float64    `json:"position"`
	PlacementHLC     string     `json:"placementHlc"`
	PlacementActorID string     `json:"placementActorId"`
	NameHLC          string     `json:"nameHlc"`
	NameActorID      string     `json:"nameActorId"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	DeletedAt        *time.Time `json:"deletedAt,omitempty"`
}

// Task is an item within a TaskList.
type Task struct {
	ID               uuid.UUID  `json:"id"`
	BoardID          uuid.UUID  `json:"boardId"`
	TaskListID       uuid.UUID  `json:"taskListId"`
	AssigneeUserID   *uuid.UUID `json:"assigneeUserId,omitempty"`
	LinkedCardID     *uuid.UUID `json:"linkedCardId,omitempty"`
	Name             string     `json:"name"`
	IsCompleted      bool       `json:"isCompleted"`
	Position         float64    `json:"position"`
	PlacementHLC     string     `json:"placementHlc"`
	PlacementActorID string     `json:"placementActorId"`
	NameHLC          string     `json:"nameHlc"`
	NameActorID      string     `json:"nameActorId"`
	CompletedHLC     string     `json:"completedHlc"`
	CompletedActorID string     `json:"completedActorId"`
	AssigneeHLC      string     `json:"assigneeHlc"`
	AssigneeActorID  string     `json:"assigneeActorId"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	DeletedAt        *time.Time `json:"deletedAt,omitempty"`
}

// Comment is an offline-capable card comment.
type Comment struct {
	ID           uuid.UUID  `json:"id"`
	BoardID      uuid.UUID  `json:"boardId"`
	CardID       uuid.UUID  `json:"cardId"`
	AuthorUserID uuid.UUID  `json:"authorUserId"`
	Body         string     `json:"body"`
	BodyHLC      string     `json:"bodyHlc"`
	BodyActorID  string     `json:"bodyActorId"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
	DeletedAt    *time.Time `json:"deletedAt,omitempty"`
}

// CardActivityAction identifies a recorded card action history entry.
type CardActivityAction string

const (
	ActivityCardCreated         CardActivityAction = "CARD_CREATED"
	ActivityCardDuplicated      CardActivityAction = "CARD_DUPLICATED"
	ActivityCardMoved           CardActivityAction = "CARD_MOVED"
	ActivityCardArchived        CardActivityAction = "CARD_ARCHIVED"
	ActivityCardUnarchived      CardActivityAction = "CARD_UNARCHIVED"
	ActivityTitleChanged        CardActivityAction = "TITLE_CHANGED"
	ActivityStartDateChanged    CardActivityAction = "START_DATE_CHANGED"
	ActivityDueDateChanged      CardActivityAction = "DUE_DATE_CHANGED"
	ActivityDueCompletedChanged CardActivityAction = "DUE_COMPLETED_CHANGED"
	ActivityAssigneeAdded       CardActivityAction = "ASSIGNEE_ADDED"
	ActivityAssigneeRemoved     CardActivityAction = "ASSIGNEE_REMOVED"
	ActivityLabelAttached       CardActivityAction = "LABEL_ATTACHED"
	ActivityLabelDetached       CardActivityAction = "LABEL_DETACHED"
	ActivityTaskListAdded       CardActivityAction = "TASK_LIST_ADDED"
	ActivityTaskListDeleted     CardActivityAction = "TASK_LIST_DELETED"
	ActivityTaskAdded           CardActivityAction = "TASK_ADDED"
	ActivityTaskCompleted       CardActivityAction = "TASK_COMPLETED"
	ActivityTaskUncompleted     CardActivityAction = "TASK_UNCOMPLETED"
	ActivityTaskDeleted         CardActivityAction = "TASK_DELETED"
	ActivityCommentAdded        CardActivityAction = "COMMENT_ADDED"
	ActivityCommentDeleted      CardActivityAction = "COMMENT_DELETED"
	ActivityAttachmentAdded     CardActivityAction = "ATTACHMENT_ADDED"
	ActivityAttachmentDeleted   CardActivityAction = "ATTACHMENT_DELETED"
)

// CardActivity represents an append-only audit row in card_activities.
type CardActivity struct {
	ID          int64              `json:"id"`
	BoardID     uuid.UUID          `json:"boardId"`
	CardID      uuid.UUID          `json:"cardId"`
	ActorUserID *uuid.UUID         `json:"actorUserId,omitempty"`
	ActorName   string             `json:"actorName"`
	ActorEmail  *string            `json:"actorEmail,omitempty"`
	Action      CardActivityAction `json:"action"`
	Payload     json.RawMessage    `json:"payload"`
	CreatedAt   time.Time          `json:"createdAt"`
}

// Notification represents an in-app notification row.
type Notification struct {
	ID          uuid.UUID        `json:"id"`
	UserID      uuid.UUID        `json:"userId"`
	ActorUserID *uuid.UUID       `json:"actorUserId,omitempty"`
	BoardID     uuid.UUID        `json:"boardId"`
	CardID      *uuid.UUID       `json:"cardId,omitempty"`
	Type        NotificationType `json:"type"`
	Payload     json.RawMessage  `json:"payload"`
	IsRead      bool             `json:"isRead"`
	CreatedAt   time.Time        `json:"createdAt"`
}

// BoardEvent represents a committed row in board_events.
type BoardEvent struct {
	BoardID     uuid.UUID       `json:"boardId"`
	Seq         int64           `json:"seq"`
	Type        BoardEventType  `json:"type"`
	Payload     json.RawMessage `json:"payload"`
	ActorUserID *uuid.UUID      `json:"actorUserId,omitempty"`
	ClientID    string          `json:"clientId"`
	CreatedAt   time.Time       `json:"createdAt"`
}

// MemberProfile is lightweight display metadata included in board snapshots.
type MemberProfile struct {
	UserID    uuid.UUID `json:"userId"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	AvatarURL *string   `json:"avatarUrl,omitempty"`
	Role      BoardRole `json:"role"`
}

// OpRequest is the wire envelope for POST /api/boards/{boardId}/ops.
type OpRequest struct {
	OpID     uuid.UUID       `json:"opId"`
	ClientID uuid.UUID       `json:"clientId"`
	Type     BoardEventType  `json:"type"`
	HLC      string          `json:"hlc"`
	Payload  json.RawMessage `json:"payload"`
}

// OpResponse is the wire response for POST /api/boards/{boardId}/ops.
type OpResponse struct {
	AlreadyProcessed bool         `json:"alreadyProcessed,omitempty"`
	Won              *bool        `json:"won,omitempty"`
	Reason           string       `json:"reason,omitempty"`
	Events           []BoardEvent `json:"events,omitempty"`
	CurrentEntity    any          `json:"currentEntity,omitempty"`
	ServerTimeMs     int64        `json:"serverTimeMs"`
}
