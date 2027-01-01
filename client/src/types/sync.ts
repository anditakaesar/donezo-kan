import type {
  BaseCustomFieldGroupEntity,
  BaseCustomFieldTemplate,
  CardAssigneeEntity,
  CardEntity,
  CardLabelEntity,
  CommentEntity,
  CustomFieldEntity,
  CustomFieldGroupEntity,
  LabelEntity,
  ListEntity,
  TaskEntity,
  TaskListEntity,
} from './board';

export type BoardEventType =
  | 'LIST_CREATED'
  | 'LIST_MOVED'
  | 'LIST_UPDATED'
  | 'LIST_REBALANCED'
  | 'LIST_DELETED'
  | 'LIST_CARDS_ARCHIVED'
  | 'CARD_CREATED'
  | 'CARD_DUPLICATED'
  | 'CARD_MOVED'
  | 'CARD_UPDATED'
  | 'CARD_DELETED'
  | 'CARD_ARCHIVED'
  | 'CARD_UNARCHIVED'
  | 'LABEL_CREATED'
  | 'LABEL_UPDATED'
  | 'LABEL_DELETED'
  | 'CARD_LABEL_ATTACHED'
  | 'CARD_LABEL_DETACHED'
  | 'CARD_ASSIGNEE_ADDED'
  | 'CARD_ASSIGNEE_REMOVED'
  | 'TASK_LIST_CREATED'
  | 'TASK_LIST_UPDATED'
  | 'TASK_LIST_MOVED'
  | 'TASK_LIST_REBALANCED'
  | 'TASK_LIST_DELETED'
  | 'TASK_CREATED'
  | 'TASK_UPDATED'
  | 'TASK_MOVED'
  | 'TASK_REBALANCED'
  | 'TASK_DELETED'
  | 'COMMENT_CREATED'
  | 'COMMENT_UPDATED'
  | 'COMMENT_DELETED'
  | 'BASE_CUSTOM_FIELD_GROUP_CREATED'
  | 'BASE_CUSTOM_FIELD_GROUP_UPDATED'
  | 'BASE_CUSTOM_FIELD_GROUP_DELETED'
  | 'CUSTOM_FIELD_GROUP_CREATED'
  | 'CUSTOM_FIELD_GROUP_UPDATED'
  | 'CUSTOM_FIELD_GROUP_MOVED'
  | 'CUSTOM_FIELD_GROUP_REBALANCED'
  | 'CUSTOM_FIELD_GROUP_DELETED'
  | 'CUSTOM_FIELD_CREATED'
  | 'CUSTOM_FIELD_UPDATED'
  | 'CUSTOM_FIELD_DELETED';

export type MutableOpType = Exclude<
  BoardEventType,
  'LIST_REBALANCED' | 'TASK_LIST_REBALANCED' | 'TASK_REBALANCED' | 'CUSTOM_FIELD_GROUP_REBALANCED'
>;

export interface OpPayloadMap {
  LIST_CREATED: { listId: string; title: string; color?: string | null; position: number };
  LIST_UPDATED: { listId: string; title?: string; color?: string | null; isDone?: boolean };
  LIST_MOVED: { listId: string; position: number };
  LIST_DELETED: { listId: string };
  LIST_CARDS_ARCHIVED: { listId: string; cardIds: string[] };

  CARD_CREATED: {
    cardId: string;
    listId: string;
    title: string;
    description?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    isDueCompleted?: boolean;
    position: number;
  };
  CARD_DUPLICATED: {
    cardId: string;
    sourceCardId: string;
    sourceCardTitle?: string | null;
    listId: string;
    title: string;
    description?: string | null;
    position: number;
    labelIds?: string[];
    taskLists?: Array<{
      taskListId: string;
      name: string;
      position: number;
      tasks?: Array<{
        taskId: string;
        name: string;
        position: number;
      }>;
    }>;
    customFieldGroups?: Array<{
      groupId: string;
      name: string;
      position: number;
      fields?: Array<{
        fieldId: string;
        name: string;
        value: string;
        showOnFrontOfCard: boolean;
        position: number;
      }>;
    }>;
  };
  CARD_UPDATED: {
    cardId: string;
    title?: string;
    description?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    isDueCompleted?: boolean;
  };
  CARD_MOVED: { cardId: string; listId: string; position: number };
  CARD_DELETED: { cardId: string };
  CARD_ARCHIVED: { cardId: string };
  CARD_UNARCHIVED: { cardId: string; listId?: string; position?: number };

  LABEL_CREATED: { labelId: string; name: string; color: string; position?: number };
  LABEL_UPDATED: { labelId: string; name?: string; color?: string; position?: number };
  LABEL_DELETED: { labelId: string };

  CARD_LABEL_ATTACHED: { cardId: string; labelId: string };
  CARD_LABEL_DETACHED: { cardId: string; labelId: string };

  CARD_ASSIGNEE_ADDED: { cardId: string; assigneeUserId: string };
  CARD_ASSIGNEE_REMOVED: { cardId: string; assigneeUserId: string };

  TASK_LIST_CREATED: { taskListId: string; cardId: string; name: string; position: number };
  TASK_LIST_UPDATED: { taskListId: string; name: string };
  TASK_LIST_MOVED: { taskListId: string; position: number };
  TASK_LIST_DELETED: { taskListId: string };

  TASK_CREATED: {
    taskId: string;
    taskListId: string;
    name: string;
    isCompleted?: boolean;
    assigneeUserId?: string | null;
    linkedCardId?: string | null;
    position: number;
  };
  TASK_UPDATED: {
    taskId: string;
    name?: string;
    isCompleted?: boolean;
    assigneeUserId?: string | null;
    linkedCardId?: string | null;
  };
  TASK_MOVED: { taskId: string; taskListId?: string; position: number };
  TASK_DELETED: { taskId: string };

  COMMENT_CREATED: { commentId: string; cardId: string; body: string };
  COMMENT_UPDATED: { commentId: string; body: string };
  COMMENT_DELETED: { commentId: string };

  BASE_CUSTOM_FIELD_GROUP_CREATED: {
    baseGroupId: string;
    name: string;
    fields: BaseCustomFieldTemplate[];
    position?: number;
  };
  BASE_CUSTOM_FIELD_GROUP_UPDATED: {
    baseGroupId: string;
    name?: string;
    fields?: BaseCustomFieldTemplate[];
    position?: number;
  };
  BASE_CUSTOM_FIELD_GROUP_DELETED: { baseGroupId: string };

  CUSTOM_FIELD_GROUP_CREATED: {
    groupId: string;
    cardId: string;
    name: string;
    position: number;
    fields?: Array<{
      fieldId: string;
      name: string;
      showOnFrontOfCard: boolean;
      position: number;
    }>;
  };
  CUSTOM_FIELD_GROUP_UPDATED: { groupId: string; name: string };
  CUSTOM_FIELD_GROUP_MOVED: { groupId: string; position: number };
  CUSTOM_FIELD_GROUP_DELETED: { groupId: string };

  CUSTOM_FIELD_CREATED: {
    fieldId: string;
    groupId: string;
    name: string;
    value?: string;
    showOnFrontOfCard?: boolean;
    position: number;
  };
  CUSTOM_FIELD_UPDATED: {
    fieldId: string;
    name?: string;
    value?: string;
    showOnFrontOfCard?: boolean;
  };
  CUSTOM_FIELD_DELETED: { fieldId: string };
}

export interface PositionedUpdate {
  id: string;
  position: number;
}

export interface BoardEvent {
  boardId: string;
  seq: number;
  type: BoardEventType;
  payload: Record<string, unknown>;
  actorUserId?: string | null;
  clientId: string;
  createdAt: string;
}

export interface OpRequest<T extends MutableOpType = MutableOpType> {
  opId: string;
  clientId: string;
  type: T;
  hlc: string;
  payload: OpPayloadMap[T];
}

export type ReconcileEntity =
  | ListEntity
  | CardEntity
  | LabelEntity
  | CardLabelEntity
  | CardAssigneeEntity
  | TaskListEntity
  | TaskEntity
  | CommentEntity
  | BaseCustomFieldGroupEntity
  | CustomFieldGroupEntity
  | CustomFieldEntity;

export type SyncEntityKind =
  | 'list'
  | 'card'
  | 'label'
  | 'cardLabel'
  | 'cardAssignee'
  | 'taskList'
  | 'task'
  | 'comment'
  | 'baseCustomFieldGroup'
  | 'customFieldGroup'
  | 'customField';

export interface OpResponse {
  alreadyProcessed?: boolean;
  won?: boolean;
  reason?: 'LWW_STALE' | 'ENTITY_DELETED' | 'PARENT_DELETED' | 'ENTITY_ARCHIVED' | string;
  events?: BoardEvent[];
  currentEntity?: ReconcileEntity | null;
  serverTimeMs: number;
}

export interface EventsPage {
  events: BoardEvent[];
  hasMore: boolean;
  lastSeq: number;
  serverTimeMs: number;
}

export interface OutboxOp<T extends MutableOpType = MutableOpType> {
  /** IndexedDB auto-increment FIFO key (undefined before insert). */
  seq?: number;
  opId: string;
  boardId: string;
  clientId: string;
  actorUserId: string;
  type: T;
  hlc: string;
  payload: OpPayloadMap[T];
  createdAtMs: number;
  attempts: number;
}

export interface SyncNotice {
  id: string;
  boardId?: string;
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  createdAtMs: number;
}
