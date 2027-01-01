import type { BoardRole } from './auth';

export interface ListEntity {
  id: string;
  boardId: string;
  title: string;
  color?: string | null;
  isDone: boolean;
  position: number;
  placementHlc: string;
  placementActorId: string;
  titleHlc: string;
  titleActorId: string;
  colorHlc: string;
  colorActorId: string;
  isDoneHlc: string;
  isDoneActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CardEntity {
  id: string;
  boardId: string;
  listId: string;
  creatorUserId?: string | null;
  prevListId?: string | null;
  title: string;
  description?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  isDueCompleted: boolean;
  position: number;
  listChangedAt?: string | null;
  placementHlc: string;
  placementActorId: string;
  titleHlc: string;
  titleActorId: string;
  descriptionHlc: string;
  descriptionActorId: string;
  startDateHlc: string;
  startDateActorId: string;
  dueDateHlc: string;
  dueDateActorId: string;
  archivedAt?: string | null;
  archivedHlc: string;
  archivedActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface ArchivedCardSummary {
  card: CardEntity;
  prevListTitle?: string | null;
  prevListAlive: boolean;
  labelIds: string[];
  assigneeIds: string[];
  taskTotal: number;
  taskCompleted: number;
  commentCount: number;
}

export interface ArchivedCardsPage {
  cards: ArchivedCardSummary[];
  hasMore: boolean;
  nextCursor?: string | null;
  total: number;
}

export interface CardAttachmentEntity {
  id: string;
  boardId: string;
  cardId: string;
  uploaderUserId?: string | null;
  uploaderName: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  createdAt: string;
}

export interface CardAttachmentsResponse {
  attachments: CardAttachmentEntity[];
  maxFileSizeBytes: number;
  maxAttachmentsPerCard: number;
  allowedExtensions: string[];
}

export interface BaseCustomFieldTemplate {
  name: string;
  showOnFrontOfCard: boolean;
}

export interface BaseCustomFieldGroupEntity {
  id: string;
  boardId: string;
  name: string;
  fields: BaseCustomFieldTemplate[];
  position: number;
  metaHlc: string;
  metaActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CustomFieldGroupEntity {
  id: string;
  boardId: string;
  cardId: string;
  name: string;
  position: number;
  placementHlc: string;
  placementActorId: string;
  nameHlc: string;
  nameActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CustomFieldEntity {
  id: string;
  boardId: string;
  groupId: string;
  name: string;
  value: string;
  showOnFrontOfCard: boolean;
  position: number;
  nameHlc: string;
  nameActorId: string;
  valueHlc: string;
  valueActorId: string;
  showOnFrontHlc: string;
  showOnFrontActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface ArchivedCardDetail {
  card: CardEntity;
  prevListTitle?: string | null;
  prevListAlive: boolean;
  cardLabels: CardLabelEntity[];
  cardAssignees: CardAssigneeEntity[];
  taskLists: TaskListEntity[];
  tasks: TaskEntity[];
  comments: CommentEntity[];
  attachments: CardAttachmentEntity[];
  customFieldGroups: CustomFieldGroupEntity[];
  customFields: CustomFieldEntity[];
}

export interface LabelEntity {
  id: string;
  boardId: string;
  name: string;
  color: string;
  position: number;
  placementHlc: string;
  placementActorId: string;
  metaHlc: string;
  metaActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CardLabelEntity {
  boardId: string;
  cardId: string;
  labelId: string;
  updatedHlc: string;
  updatedActorId: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface CardAssigneeEntity {
  boardId: string;
  cardId: string;
  userId: string;
  updatedHlc: string;
  updatedActorId: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface TaskListEntity {
  id: string;
  boardId: string;
  cardId: string;
  name: string;
  position: number;
  placementHlc: string;
  placementActorId: string;
  nameHlc: string;
  nameActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface TaskEntity {
  id: string;
  boardId: string;
  taskListId: string;
  assigneeUserId?: string | null;
  linkedCardId?: string | null;
  name: string;
  isCompleted: boolean;
  position: number;
  placementHlc: string;
  placementActorId: string;
  nameHlc: string;
  nameActorId: string;
  completedHlc: string;
  completedActorId: string;
  assigneeHlc: string;
  assigneeActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface CommentEntity {
  id: string;
  boardId: string;
  cardId: string;
  authorUserId: string;
  body: string;
  bodyHlc: string;
  bodyActorId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export type CardActivityAction =
  | 'CARD_CREATED'
  | 'CARD_DUPLICATED'
  | 'CARD_MOVED'
  | 'CARD_ARCHIVED'
  | 'CARD_UNARCHIVED'
  | 'TITLE_CHANGED'
  | 'START_DATE_CHANGED'
  | 'DUE_DATE_CHANGED'
  | 'DUE_COMPLETED_CHANGED'
  | 'ASSIGNEE_ADDED'
  | 'ASSIGNEE_REMOVED'
  | 'LABEL_ATTACHED'
  | 'LABEL_DETACHED'
  | 'TASK_LIST_ADDED'
  | 'TASK_LIST_DELETED'
  | 'TASK_ADDED'
  | 'TASK_COMPLETED'
  | 'TASK_UNCOMPLETED'
  | 'TASK_DELETED'
  | 'COMMENT_ADDED'
  | 'COMMENT_DELETED'
  | 'ATTACHMENT_ADDED'
  | 'ATTACHMENT_DELETED';

export type CardActivityCategory = 'all' | 'moves' | 'comments' | 'changes';

export interface CardActivityEntity {
  id: number;
  boardId: string;
  cardId: string;
  actorUserId?: string | null;
  actorName: string;
  actorEmail?: string | null;
  action: CardActivityAction;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CardActivitiesPage {
  activities: CardActivityEntity[];
  hasMore: boolean;
  nextCursor?: string | null;
}

export interface MemberProfile {
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  role: BoardRole;
}

export interface BoardSnapshot {
  boardId: string;
  name: string;
  lastSeq: number;
  minSeq: number;
  serverTimeMs: number;
  effectiveRole: BoardRole;
  canComment: boolean;
  lists: ListEntity[];
  cards: CardEntity[];
  labels: LabelEntity[];
  cardLabels: CardLabelEntity[];
  cardAssignees: CardAssigneeEntity[];
  taskLists: TaskListEntity[];
  tasks: TaskEntity[];
  comments: CommentEntity[];
  baseCustomFieldGroups: BaseCustomFieldGroupEntity[];
  customFieldGroups: CustomFieldGroupEntity[];
  customFields: CustomFieldEntity[];
  members: MemberProfile[];
}
