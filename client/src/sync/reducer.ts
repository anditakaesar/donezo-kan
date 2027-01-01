import type {
  BaseCustomFieldGroupEntity,
  BoardSnapshot,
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
} from '../types/board';
import type {
  BoardEvent,
  MutableOpType,
  OpPayloadMap,
  OutboxOp,
  PositionedUpdate,
  ReconcileEntity,
  SyncEntityKind,
} from '../types/sync';
import { comparePositioned, DEFAULT_GAP, sortByPosition } from './position';

function upsertById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  const idx = items.findIndex((item) => item.id === next.id);
  if (idx === -1) {
    return [...items, next];
  }
  const copy = items.slice();
  copy[idx] = next;
  return copy;
}

function sortCards(cards: readonly CardEntity[]): CardEntity[] {
  return [...cards].sort((a, b) => {
    if (a.listId < b.listId) return -1;
    if (a.listId > b.listId) return 1;
    return comparePositioned(a, b);
  });
}

function sortTaskLists(taskLists: readonly TaskListEntity[]): TaskListEntity[] {
  return [...taskLists].sort((a, b) => {
    if (a.cardId < b.cardId) return -1;
    if (a.cardId > b.cardId) return 1;
    return comparePositioned(a, b);
  });
}

function sortTasks(tasks: readonly TaskEntity[]): TaskEntity[] {
  return [...tasks].sort((a, b) => {
    if (a.taskListId < b.taskListId) return -1;
    if (a.taskListId > b.taskListId) return 1;
    return comparePositioned(a, b);
  });
}

function sortComments(comments: readonly CommentEntity[]): CommentEntity[] {
  return [...comments].sort((a, b) => {
    if (a.cardId < b.cardId) return -1;
    if (a.cardId > b.cardId) return 1;
    if (a.createdAt < b.createdAt) return -1;
    if (a.createdAt > b.createdAt) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

function sortCustomFieldGroups(
  groups: readonly CustomFieldGroupEntity[],
): CustomFieldGroupEntity[] {
  return [...groups].sort((a, b) => {
    if (a.cardId < b.cardId) return -1;
    if (a.cardId > b.cardId) return 1;
    return comparePositioned(a, b);
  });
}

function sortCustomFields(fields: readonly CustomFieldEntity[]): CustomFieldEntity[] {
  return [...fields].sort((a, b) => {
    if (a.groupId < b.groupId) return -1;
    if (a.groupId > b.groupId) return 1;
    return comparePositioned(a, b);
  });
}

function removeCardsAndChildren(snapshot: BoardSnapshot, removedCardIds: Set<string>): BoardSnapshot {
  if (removedCardIds.size === 0) {
    return snapshot;
  }
  const removedTaskListIds = new Set(
    snapshot.taskLists.filter((tl) => removedCardIds.has(tl.cardId)).map((tl) => tl.id),
  );
  const removedGroupIds = new Set(
    (snapshot.customFieldGroups ?? [])
      .filter((g) => removedCardIds.has(g.cardId))
      .map((g) => g.id),
  );
  return {
    ...snapshot,
    cards: snapshot.cards.filter((c) => !removedCardIds.has(c.id)),
    cardLabels: snapshot.cardLabels.filter((cl) => !removedCardIds.has(cl.cardId)),
    cardAssignees: snapshot.cardAssignees.filter((ca) => !removedCardIds.has(ca.cardId)),
    taskLists: snapshot.taskLists.filter((tl) => !removedCardIds.has(tl.cardId)),
    tasks: snapshot.tasks
      .filter((t) => !removedTaskListIds.has(t.taskListId))
      .map((t) =>
        t.linkedCardId && removedCardIds.has(t.linkedCardId) ? { ...t, linkedCardId: null } : t,
      ),
    comments: snapshot.comments.filter((cm) => !removedCardIds.has(cm.cardId)),
    customFieldGroups: (snapshot.customFieldGroups ?? []).filter(
      (g) => !removedCardIds.has(g.cardId),
    ),
    customFields: (snapshot.customFields ?? []).filter((f) => !removedGroupIds.has(f.groupId)),
  };
}

function removeListAndChildren(snapshot: BoardSnapshot, listId: string): BoardSnapshot {
  const removedCardIds = new Set(
    snapshot.cards.filter((c) => c.listId === listId).map((c) => c.id),
  );
  const next = removeCardsAndChildren(snapshot, removedCardIds);
  return {
    ...next,
    lists: next.lists.filter((l) => l.id !== listId),
  };
}

function removeLabelAndAttachments(snapshot: BoardSnapshot, labelId: string): BoardSnapshot {
  return {
    ...snapshot,
    labels: snapshot.labels.filter((lb) => lb.id !== labelId),
    cardLabels: snapshot.cardLabels.filter((cl) => cl.labelId !== labelId),
  };
}

function removeTaskListAndTasks(snapshot: BoardSnapshot, taskListId: string): BoardSnapshot {
  return {
    ...snapshot,
    taskLists: snapshot.taskLists.filter((tl) => tl.id !== taskListId),
    tasks: snapshot.tasks.filter((t) => t.taskListId !== taskListId),
  };
}

function removeCustomFieldGroupAndFields(snapshot: BoardSnapshot, groupId: string): BoardSnapshot {
  return {
    ...snapshot,
    customFieldGroups: (snapshot.customFieldGroups ?? []).filter((g) => g.id !== groupId),
    customFields: (snapshot.customFields ?? []).filter((f) => f.groupId !== groupId),
  };
}

function applyPositions<T extends { id: string; position: number }>(
  items: readonly T[],
  updates: readonly PositionedUpdate[],
): T[] {
  const map = new Map<string, number>();
  for (const u of updates) {
    map.set(u.id, u.position);
  }
  return items.map((item) => {
    const nextPos = map.get(item.id);
    return nextPos !== undefined ? { ...item, position: nextPos } : item;
  });
}

function upsertCardLabel(items: readonly CardLabelEntity[], next: CardLabelEntity): CardLabelEntity[] {
  const filtered = items.filter(
    (cl) => !(cl.cardId === next.cardId && cl.labelId === next.labelId),
  );
  if (next.deletedAt) {
    return filtered;
  }
  return [...filtered, next];
}

function upsertCardAssignee(
  items: readonly CardAssigneeEntity[],
  next: CardAssigneeEntity,
): CardAssigneeEntity[] {
  const filtered = items.filter((ca) => !(ca.cardId === next.cardId && ca.userId === next.userId));
  if (next.deletedAt) {
    return filtered;
  }
  return [...filtered, next];
}

/**
 * Pure, immutable state transition applying an authoritative server BoardEvent
 * to `snapshot`. Duplicate or stale events (`event.seq <= snapshot.lastSeq`) are ignored.
 */
export function applyServerEvent(snapshot: BoardSnapshot, event: BoardEvent): BoardSnapshot {
  if (event.boardId !== snapshot.boardId || event.seq <= snapshot.lastSeq) {
    return snapshot;
  }

  const p = event.payload;
  let next: BoardSnapshot = {
    ...snapshot,
    lastSeq: event.seq,
  };

  switch (event.type) {
    case 'LIST_CREATED':
    case 'LIST_UPDATED':
    case 'LIST_MOVED': {
      const list = p.list as ListEntity | undefined;
      if (list) {
        next = {
          ...next,
          lists: sortByPosition(upsertById(next.lists, list)),
        };
      }
      return next;
    }

    case 'LIST_DELETED': {
      const listId = p.listId as string | undefined;
      if (listId) {
        next = removeListAndChildren(next, listId);
      }
      return next;
    }

    case 'LIST_CARDS_ARCHIVED': {
      const cardIds = p.cardIds as string[] | undefined;
      if (Array.isArray(cardIds) && cardIds.length > 0) {
        next = removeCardsAndChildren(next, new Set(cardIds));
      }
      return next;
    }

    case 'LIST_REBALANCED': {
      const scope = p.scope as string | undefined;
      const positions = (p.positions as PositionedUpdate[] | undefined) ?? [];
      if (scope === 'lists') {
        next = {
          ...next,
          lists: sortByPosition(applyPositions(next.lists, positions)),
        };
      } else if (scope === 'cards') {
        next = {
          ...next,
          cards: sortCards(applyPositions(next.cards, positions)),
        };
      }
      return next;
    }

    case 'CARD_CREATED':
    case 'CARD_UPDATED':
    case 'CARD_MOVED': {
      const card = p.card as CardEntity | undefined;
      if (card) {
        next = {
          ...next,
          cards: sortCards(upsertById(next.cards, card)),
        };
      }
      return next;
    }

    case 'CARD_DUPLICATED': {
      const card = p.card as CardEntity | undefined;
      if (!card) {
        return next;
      }
      const dupCardLabels = (p.cardLabels as CardLabelEntity[] | undefined) ?? [];
      const dupTaskLists = (p.taskLists as TaskListEntity[] | undefined) ?? [];
      const dupTasks = (p.tasks as TaskEntity[] | undefined) ?? [];
      const dupGroups = (p.customFieldGroups as CustomFieldGroupEntity[] | undefined) ?? [];
      const dupFields = (p.customFields as CustomFieldEntity[] | undefined) ?? [];

      let cardLabels = next.cardLabels;
      for (const cl of dupCardLabels) {
        cardLabels = upsertCardLabel(cardLabels, cl);
      }
      let taskLists = next.taskLists;
      for (const tl of dupTaskLists) {
        taskLists = upsertById(taskLists, tl);
      }
      let tasks = next.tasks;
      for (const tk of dupTasks) {
        tasks = upsertById(tasks, tk);
      }
      let customFieldGroups = next.customFieldGroups ?? [];
      for (const grp of dupGroups) {
        customFieldGroups = upsertById(customFieldGroups, grp);
      }
      let customFields = next.customFields ?? [];
      for (const cf of dupFields) {
        customFields = upsertById(customFields, cf);
      }

      return {
        ...next,
        cards: sortCards(upsertById(next.cards, card)),
        cardLabels,
        taskLists: sortTaskLists(taskLists),
        tasks: sortTasks(tasks),
        customFieldGroups: sortCustomFieldGroups(customFieldGroups),
        customFields: sortCustomFields(customFields),
      };
    }

    case 'CARD_DELETED':
    case 'CARD_ARCHIVED': {
      const cardId = p.cardId as string | undefined;
      if (cardId) {
        next = removeCardsAndChildren(next, new Set([cardId]));
      }
      return next;
    }

    case 'CARD_UNARCHIVED': {
      const card = p.card as CardEntity | undefined;
      if (!card) {
        return next;
      }
      const restoredCardLabels = (p.cardLabels as CardLabelEntity[] | undefined) ?? [];
      const restoredCardAssignees = (p.cardAssignees as CardAssigneeEntity[] | undefined) ?? [];
      const restoredTaskLists = (p.taskLists as TaskListEntity[] | undefined) ?? [];
      const restoredTasks = (p.tasks as TaskEntity[] | undefined) ?? [];
      const restoredComments = (p.comments as CommentEntity[] | undefined) ?? [];

      let cardLabels = next.cardLabels;
      for (const cl of restoredCardLabels) {
        cardLabels = upsertCardLabel(cardLabels, cl);
      }
      let cardAssignees = next.cardAssignees;
      for (const ca of restoredCardAssignees) {
        cardAssignees = upsertCardAssignee(cardAssignees, ca);
      }
      let taskLists = next.taskLists;
      for (const tl of restoredTaskLists) {
        taskLists = upsertById(taskLists, tl);
      }
      let tasks = next.tasks;
      for (const tk of restoredTasks) {
        tasks = upsertById(tasks, tk);
      }
      let comments = next.comments;
      for (const cm of restoredComments) {
        comments = upsertById(comments, cm);
      }
      const restoredGroups = (p.customFieldGroups as CustomFieldGroupEntity[] | undefined) ?? [];
      const restoredFields = (p.customFields as CustomFieldEntity[] | undefined) ?? [];
      let customFieldGroups = next.customFieldGroups ?? [];
      for (const grp of restoredGroups) {
        customFieldGroups = upsertById(customFieldGroups, grp);
      }
      let customFields = next.customFields ?? [];
      for (const cf of restoredFields) {
        customFields = upsertById(customFields, cf);
      }

      return {
        ...next,
        cards: sortCards(upsertById(next.cards, card)),
        cardLabels,
        cardAssignees,
        taskLists: sortTaskLists(taskLists),
        tasks: sortTasks(tasks),
        comments: sortComments(comments),
        customFieldGroups: sortCustomFieldGroups(customFieldGroups),
        customFields: sortCustomFields(customFields),
      };
    }

    case 'LABEL_CREATED':
    case 'LABEL_UPDATED': {
      const label = p.label as LabelEntity | undefined;
      if (label) {
        next = {
          ...next,
          labels: sortByPosition(upsertById(next.labels, label)),
        };
      }
      return next;
    }

    case 'LABEL_DELETED': {
      const labelId = p.labelId as string | undefined;
      if (labelId) {
        next = removeLabelAndAttachments(next, labelId);
      }
      return next;
    }

    case 'CARD_LABEL_ATTACHED': {
      const cardLabel = p.cardLabel as CardLabelEntity | undefined;
      if (cardLabel) {
        next = {
          ...next,
          cardLabels: upsertCardLabel(next.cardLabels, cardLabel),
        };
      }
      return next;
    }

    case 'CARD_LABEL_DETACHED': {
      const cardLabel = p.cardLabel as CardLabelEntity | undefined;
      if (cardLabel) {
        next = {
          ...next,
          cardLabels: next.cardLabels.filter(
            (cl) => !(cl.cardId === cardLabel.cardId && cl.labelId === cardLabel.labelId),
          ),
        };
      }
      return next;
    }

    case 'CARD_ASSIGNEE_ADDED': {
      const cardAssignee = p.cardAssignee as CardAssigneeEntity | undefined;
      if (cardAssignee) {
        next = {
          ...next,
          cardAssignees: upsertCardAssignee(next.cardAssignees, cardAssignee),
        };
      }
      return next;
    }

    case 'CARD_ASSIGNEE_REMOVED': {
      const cardAssignee = p.cardAssignee as CardAssigneeEntity | undefined;
      if (cardAssignee) {
        next = {
          ...next,
          cardAssignees: next.cardAssignees.filter(
            (ca) => !(ca.cardId === cardAssignee.cardId && ca.userId === cardAssignee.userId),
          ),
        };
      }
      return next;
    }

    case 'TASK_LIST_CREATED':
    case 'TASK_LIST_UPDATED':
    case 'TASK_LIST_MOVED': {
      const taskList = p.taskList as TaskListEntity | undefined;
      if (taskList) {
        next = {
          ...next,
          taskLists: sortTaskLists(upsertById(next.taskLists, taskList)),
        };
      }
      return next;
    }

    case 'TASK_LIST_REBALANCED': {
      const positions = (p.positions as PositionedUpdate[] | undefined) ?? [];
      next = {
        ...next,
        taskLists: sortTaskLists(applyPositions(next.taskLists, positions)),
      };
      return next;
    }

    case 'TASK_LIST_DELETED': {
      const taskListId = p.taskListId as string | undefined;
      if (taskListId) {
        next = removeTaskListAndTasks(next, taskListId);
      }
      return next;
    }

    case 'TASK_CREATED':
    case 'TASK_UPDATED':
    case 'TASK_MOVED': {
      const task = p.task as TaskEntity | undefined;
      if (task) {
        next = {
          ...next,
          tasks: sortTasks(upsertById(next.tasks, task)),
        };
      }
      return next;
    }

    case 'TASK_REBALANCED': {
      const positions = (p.positions as PositionedUpdate[] | undefined) ?? [];
      next = {
        ...next,
        tasks: sortTasks(applyPositions(next.tasks, positions)),
      };
      return next;
    }

    case 'TASK_DELETED': {
      const taskId = p.taskId as string | undefined;
      if (taskId) {
        next = {
          ...next,
          tasks: next.tasks.filter((t) => t.id !== taskId),
        };
      }
      return next;
    }

    case 'COMMENT_CREATED':
    case 'COMMENT_UPDATED': {
      const comment = p.comment as CommentEntity | undefined;
      if (comment) {
        next = {
          ...next,
          comments: sortComments(upsertById(next.comments, comment)),
        };
      }
      return next;
    }

    case 'COMMENT_DELETED': {
      const commentId = p.commentId as string | undefined;
      if (commentId) {
        next = {
          ...next,
          comments: next.comments.filter((cm) => cm.id !== commentId),
        };
      }
      return next;
    }

    case 'BASE_CUSTOM_FIELD_GROUP_CREATED':
    case 'BASE_CUSTOM_FIELD_GROUP_UPDATED': {
      const baseGroup = p.baseGroup as BaseCustomFieldGroupEntity | undefined;
      if (baseGroup) {
        next = {
          ...next,
          baseCustomFieldGroups: sortByPosition(
            upsertById(next.baseCustomFieldGroups ?? [], baseGroup),
          ),
        };
      }
      return next;
    }

    case 'BASE_CUSTOM_FIELD_GROUP_DELETED': {
      const baseGroupId = p.baseGroupId as string | undefined;
      if (baseGroupId) {
        next = {
          ...next,
          baseCustomFieldGroups: (next.baseCustomFieldGroups ?? []).filter(
            (bg) => bg.id !== baseGroupId,
          ),
        };
      }
      return next;
    }

    case 'CUSTOM_FIELD_GROUP_CREATED': {
      const group = p.customFieldGroup as CustomFieldGroupEntity | undefined;
      const clonedFields = (p.customFields as CustomFieldEntity[] | undefined) ?? [];
      if (group) {
        let fields = next.customFields ?? [];
        for (const cf of clonedFields) {
          fields = upsertById(fields, cf);
        }
        next = {
          ...next,
          customFieldGroups: sortCustomFieldGroups(
            upsertById(next.customFieldGroups ?? [], group),
          ),
          customFields: sortCustomFields(fields),
        };
      }
      return next;
    }

    case 'CUSTOM_FIELD_GROUP_UPDATED':
    case 'CUSTOM_FIELD_GROUP_MOVED': {
      const group = p.customFieldGroup as CustomFieldGroupEntity | undefined;
      if (group) {
        next = {
          ...next,
          customFieldGroups: sortCustomFieldGroups(
            upsertById(next.customFieldGroups ?? [], group),
          ),
        };
      }
      return next;
    }

    case 'CUSTOM_FIELD_GROUP_REBALANCED': {
      const updates = (p.groups as PositionedUpdate[] | undefined) ?? [];
      next = {
        ...next,
        customFieldGroups: sortCustomFieldGroups(
          applyPositions(next.customFieldGroups ?? [], updates),
        ),
      };
      return next;
    }

    case 'CUSTOM_FIELD_GROUP_DELETED': {
      const groupId = p.groupId as string | undefined;
      if (groupId) {
        next = removeCustomFieldGroupAndFields(next, groupId);
      }
      return next;
    }

    case 'CUSTOM_FIELD_CREATED':
    case 'CUSTOM_FIELD_UPDATED': {
      const cf = p.customField as CustomFieldEntity | undefined;
      if (cf) {
        next = {
          ...next,
          customFields: sortCustomFields(upsertById(next.customFields ?? [], cf)),
        };
      }
      return next;
    }

    case 'CUSTOM_FIELD_DELETED': {
      const fieldId = p.fieldId as string | undefined;
      if (fieldId) {
        next = {
          ...next,
          customFields: (next.customFields ?? []).filter((f) => f.id !== fieldId),
        };
      }
      return next;
    }

    default:
      return next;
  }
}

export function entityKindForOpType(opType: MutableOpType): SyncEntityKind {
  switch (opType) {
    case 'LIST_CREATED':
    case 'LIST_UPDATED':
    case 'LIST_MOVED':
    case 'LIST_DELETED':
    case 'LIST_CARDS_ARCHIVED':
      return 'list';
    case 'CARD_CREATED':
    case 'CARD_DUPLICATED':
    case 'CARD_UPDATED':
    case 'CARD_MOVED':
    case 'CARD_DELETED':
    case 'CARD_ARCHIVED':
    case 'CARD_UNARCHIVED':
      return 'card';
    case 'LABEL_CREATED':
    case 'LABEL_UPDATED':
    case 'LABEL_DELETED':
      return 'label';
    case 'CARD_LABEL_ATTACHED':
    case 'CARD_LABEL_DETACHED':
      return 'cardLabel';
    case 'CARD_ASSIGNEE_ADDED':
    case 'CARD_ASSIGNEE_REMOVED':
      return 'cardAssignee';
    case 'TASK_LIST_CREATED':
    case 'TASK_LIST_UPDATED':
    case 'TASK_LIST_MOVED':
    case 'TASK_LIST_DELETED':
      return 'taskList';
    case 'TASK_CREATED':
    case 'TASK_UPDATED':
    case 'TASK_MOVED':
    case 'TASK_DELETED':
      return 'task';
    case 'COMMENT_CREATED':
    case 'COMMENT_UPDATED':
    case 'COMMENT_DELETED':
      return 'comment';
    case 'BASE_CUSTOM_FIELD_GROUP_CREATED':
    case 'BASE_CUSTOM_FIELD_GROUP_UPDATED':
    case 'BASE_CUSTOM_FIELD_GROUP_DELETED':
      return 'baseCustomFieldGroup';
    case 'CUSTOM_FIELD_GROUP_CREATED':
    case 'CUSTOM_FIELD_GROUP_UPDATED':
    case 'CUSTOM_FIELD_GROUP_MOVED':
    case 'CUSTOM_FIELD_GROUP_DELETED':
      return 'customFieldGroup';
    case 'CUSTOM_FIELD_CREATED':
    case 'CUSTOM_FIELD_UPDATED':
    case 'CUSTOM_FIELD_DELETED':
      return 'customField';
  }
}

/**
 * Reconciles `snapshot` when POST /ops returns `{ won: false, currentEntity, reason }`.
 * Snaps the authoritative server row into `snapshot` or prunes it if tombstoned.
 */
export function reconcileLostOp(
  snapshot: BoardSnapshot,
  currentEntity: ReconcileEntity | null | undefined,
  entityKind: SyncEntityKind,
  fallbackDeleteId?: string,
): BoardSnapshot {
  if (!currentEntity) {
    if (!fallbackDeleteId) {
      return snapshot;
    }
    switch (entityKind) {
      case 'list':
        return removeListAndChildren(snapshot, fallbackDeleteId);
      case 'card':
        return removeCardsAndChildren(snapshot, new Set([fallbackDeleteId]));
      case 'label':
        return removeLabelAndAttachments(snapshot, fallbackDeleteId);
      case 'taskList':
        return removeTaskListAndTasks(snapshot, fallbackDeleteId);
      case 'task':
        return { ...snapshot, tasks: snapshot.tasks.filter((t) => t.id !== fallbackDeleteId) };
      case 'comment':
        return {
          ...snapshot,
          comments: snapshot.comments.filter((cm) => cm.id !== fallbackDeleteId),
        };
      case 'baseCustomFieldGroup':
        return {
          ...snapshot,
          baseCustomFieldGroups: (snapshot.baseCustomFieldGroups ?? []).filter(
            (bg) => bg.id !== fallbackDeleteId,
          ),
        };
      case 'customFieldGroup':
        return removeCustomFieldGroupAndFields(snapshot, fallbackDeleteId);
      case 'customField':
        return {
          ...snapshot,
          customFields: (snapshot.customFields ?? []).filter((f) => f.id !== fallbackDeleteId),
        };
      default:
        return snapshot;
    }
  }

  switch (entityKind) {
    case 'list': {
      const list = currentEntity as ListEntity;
      if (list.deletedAt) {
        return removeListAndChildren(snapshot, list.id);
      }
      return { ...snapshot, lists: sortByPosition(upsertById(snapshot.lists, list)) };
    }
    case 'card': {
      const card = currentEntity as CardEntity;
      if (card.deletedAt || card.archivedAt) {
        return removeCardsAndChildren(snapshot, new Set([card.id]));
      }
      return { ...snapshot, cards: sortCards(upsertById(snapshot.cards, card)) };
    }
    case 'label': {
      const label = currentEntity as LabelEntity;
      if (label.deletedAt) {
        return removeLabelAndAttachments(snapshot, label.id);
      }
      return { ...snapshot, labels: sortByPosition(upsertById(snapshot.labels, label)) };
    }
    case 'cardLabel': {
      const cl = currentEntity as CardLabelEntity;
      return { ...snapshot, cardLabels: upsertCardLabel(snapshot.cardLabels, cl) };
    }
    case 'cardAssignee': {
      const ca = currentEntity as CardAssigneeEntity;
      return { ...snapshot, cardAssignees: upsertCardAssignee(snapshot.cardAssignees, ca) };
    }
    case 'taskList': {
      const tl = currentEntity as TaskListEntity;
      if (tl.deletedAt) {
        return removeTaskListAndTasks(snapshot, tl.id);
      }
      return { ...snapshot, taskLists: sortTaskLists(upsertById(snapshot.taskLists, tl)) };
    }
    case 'task': {
      const tk = currentEntity as TaskEntity;
      if (tk.deletedAt) {
        return { ...snapshot, tasks: snapshot.tasks.filter((t) => t.id !== tk.id) };
      }
      return { ...snapshot, tasks: sortTasks(upsertById(snapshot.tasks, tk)) };
    }
    case 'comment': {
      const cm = currentEntity as CommentEntity;
      if (cm.deletedAt) {
        return { ...snapshot, comments: snapshot.comments.filter((c) => c.id !== cm.id) };
      }
      return { ...snapshot, comments: sortComments(upsertById(snapshot.comments, cm)) };
    }
    case 'baseCustomFieldGroup': {
      const bg = currentEntity as BaseCustomFieldGroupEntity;
      if (bg.deletedAt) {
        return {
          ...snapshot,
          baseCustomFieldGroups: (snapshot.baseCustomFieldGroups ?? []).filter(
            (b) => b.id !== bg.id,
          ),
        };
      }
      return {
        ...snapshot,
        baseCustomFieldGroups: sortByPosition(upsertById(snapshot.baseCustomFieldGroups ?? [], bg)),
      };
    }
    case 'customFieldGroup': {
      const grp = currentEntity as CustomFieldGroupEntity;
      if (grp.deletedAt) {
        return removeCustomFieldGroupAndFields(snapshot, grp.id);
      }
      return {
        ...snapshot,
        customFieldGroups: sortCustomFieldGroups(
          upsertById(snapshot.customFieldGroups ?? [], grp),
        ),
      };
    }
    case 'customField': {
      const cf = currentEntity as CustomFieldEntity;
      if (cf.deletedAt) {
        return {
          ...snapshot,
          customFields: (snapshot.customFields ?? []).filter((f) => f.id !== cf.id),
        };
      }
      return {
        ...snapshot,
        customFields: sortCustomFields(upsertById(snapshot.customFields ?? [], cf)),
      };
    }
  }
}

function applyOptimisticOp(state: BoardSnapshot, op: OutboxOp): BoardSnapshot {
  const actorId = `${op.actorUserId}:${op.clientId}`;
  const nowIso = new Date(op.createdAtMs).toISOString();

  switch (op.type) {
    case 'LIST_CREATED': {
      const p = op.payload as OpPayloadMap['LIST_CREATED'];
      const list: ListEntity = {
        id: p.listId,
        boardId: op.boardId,
        title: p.title,
        color: p.color ?? null,
        isDone: false,
        position: p.position,
        placementHlc: op.hlc,
        placementActorId: actorId,
        titleHlc: op.hlc,
        titleActorId: actorId,
        colorHlc: op.hlc,
        colorActorId: actorId,
        isDoneHlc: op.hlc,
        isDoneActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, lists: sortByPosition(upsertById(state.lists, list)) };
    }

    case 'LIST_UPDATED': {
      const p = op.payload as OpPayloadMap['LIST_UPDATED'];
      return {
        ...state,
        lists: state.lists.map((l) =>
          l.id === p.listId
            ? {
                ...l,
                title: p.title !== undefined ? p.title : l.title,
                titleHlc: p.title !== undefined ? op.hlc : l.titleHlc,
                titleActorId: p.title !== undefined ? actorId : l.titleActorId,
                color: p.color !== undefined ? p.color : l.color,
                colorHlc: p.color !== undefined ? op.hlc : l.colorHlc,
                colorActorId: p.color !== undefined ? actorId : l.colorActorId,
                isDone: p.isDone !== undefined ? p.isDone : l.isDone,
                isDoneHlc: p.isDone !== undefined ? op.hlc : l.isDoneHlc,
                isDoneActorId: p.isDone !== undefined ? actorId : l.isDoneActorId,
                updatedAt: nowIso,
              }
            : l,
        ),
      };
    }

    case 'LIST_MOVED': {
      const p = op.payload as OpPayloadMap['LIST_MOVED'];
      return {
        ...state,
        lists: sortByPosition(
          state.lists.map((l) =>
            l.id === p.listId
              ? {
                  ...l,
                  position: p.position,
                  placementHlc: op.hlc,
                  placementActorId: actorId,
                  updatedAt: nowIso,
                }
              : l,
          ),
        ),
      };
    }

    case 'LIST_DELETED': {
      const p = op.payload as OpPayloadMap['LIST_DELETED'];
      return removeListAndChildren(state, p.listId);
    }

    case 'LIST_CARDS_ARCHIVED': {
      const p = op.payload as OpPayloadMap['LIST_CARDS_ARCHIVED'];
      return removeCardsAndChildren(state, new Set(p.cardIds));
    }

    case 'CARD_CREATED': {
      const p = op.payload as OpPayloadMap['CARD_CREATED'];
      if (!state.lists.some((l) => l.id === p.listId)) {
        return state;
      }
      const card: CardEntity = {
        id: p.cardId,
        boardId: op.boardId,
        listId: p.listId,
        creatorUserId: op.actorUserId,
        prevListId: null,
        title: p.title,
        description: p.description ?? null,
        startDate: p.startDate ?? null,
        dueDate: p.dueDate ?? null,
        isDueCompleted: p.isDueCompleted ?? false,
        position: p.position,
        listChangedAt: nowIso,
        placementHlc: op.hlc,
        placementActorId: actorId,
        titleHlc: op.hlc,
        titleActorId: actorId,
        descriptionHlc: op.hlc,
        descriptionActorId: actorId,
        startDateHlc: op.hlc,
        startDateActorId: actorId,
        dueDateHlc: op.hlc,
        dueDateActorId: actorId,
        archivedAt: null,
        archivedHlc: op.hlc,
        archivedActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, cards: sortCards(upsertById(state.cards, card)) };
    }

    case 'CARD_DUPLICATED': {
      const p = op.payload as OpPayloadMap['CARD_DUPLICATED'];
      if (!state.lists.some((l) => l.id === p.listId)) {
        return state;
      }
      const card: CardEntity = {
        id: p.cardId,
        boardId: op.boardId,
        listId: p.listId,
        creatorUserId: op.actorUserId,
        prevListId: null,
        title: p.title,
        description: p.description ?? null,
        startDate: null,
        dueDate: null,
        isDueCompleted: false,
        position: p.position,
        listChangedAt: nowIso,
        placementHlc: op.hlc,
        placementActorId: actorId,
        titleHlc: op.hlc,
        titleActorId: actorId,
        descriptionHlc: op.hlc,
        descriptionActorId: actorId,
        startDateHlc: op.hlc,
        startDateActorId: actorId,
        dueDateHlc: op.hlc,
        dueDateActorId: actorId,
        archivedAt: null,
        archivedHlc: op.hlc,
        archivedActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };

      const validLabelIds = new Set(state.labels.map((lb) => lb.id));
      let cardLabels = state.cardLabels;
      for (const labelId of p.labelIds ?? []) {
        if (!validLabelIds.has(labelId)) continue;
        const cl: CardLabelEntity = {
          boardId: op.boardId,
          cardId: p.cardId,
          labelId,
          updatedHlc: op.hlc,
          updatedActorId: actorId,
          createdAt: nowIso,
          deletedAt: null,
        };
        cardLabels = upsertCardLabel(cardLabels, cl);
      }

      let taskLists = state.taskLists;
      let tasks = state.tasks;
      for (const tlIn of p.taskLists ?? []) {
        const tl: TaskListEntity = {
          id: tlIn.taskListId,
          boardId: op.boardId,
          cardId: p.cardId,
          name: tlIn.name,
          position: tlIn.position,
          placementHlc: op.hlc,
          placementActorId: actorId,
          nameHlc: op.hlc,
          nameActorId: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };
        taskLists = upsertById(taskLists, tl);
        for (const tkIn of tlIn.tasks ?? []) {
          const tk: TaskEntity = {
            id: tkIn.taskId,
            boardId: op.boardId,
            taskListId: tlIn.taskListId,
            assigneeUserId: null,
            linkedCardId: null,
            name: tkIn.name,
            isCompleted: false,
            position: tkIn.position,
            placementHlc: op.hlc,
            placementActorId: actorId,
            nameHlc: op.hlc,
            nameActorId: actorId,
            completedHlc: op.hlc,
            completedActorId: actorId,
            assigneeHlc: op.hlc,
            assigneeActorId: actorId,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          };
          tasks = upsertById(tasks, tk);
        }
      }

      let customFieldGroups = state.customFieldGroups ?? [];
      let customFields = state.customFields ?? [];
      for (const grpIn of p.customFieldGroups ?? []) {
        const grp: CustomFieldGroupEntity = {
          id: grpIn.groupId,
          boardId: op.boardId,
          cardId: p.cardId,
          name: grpIn.name,
          position: grpIn.position,
          placementHlc: op.hlc,
          placementActorId: actorId,
          nameHlc: op.hlc,
          nameActorId: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };
        customFieldGroups = upsertById(customFieldGroups, grp);
        for (const fIn of grpIn.fields ?? []) {
          const cf: CustomFieldEntity = {
            id: fIn.fieldId,
            boardId: op.boardId,
            groupId: grpIn.groupId,
            name: fIn.name,
            value: fIn.value,
            showOnFrontOfCard: fIn.showOnFrontOfCard,
            position: fIn.position,
            nameHlc: op.hlc,
            nameActorId: actorId,
            valueHlc: op.hlc,
            valueActorId: actorId,
            showOnFrontHlc: op.hlc,
            showOnFrontActorId: actorId,
            createdAt: nowIso,
            updatedAt: nowIso,
            deletedAt: null,
          };
          customFields = upsertById(customFields, cf);
        }
      }

      return {
        ...state,
        cards: sortCards(upsertById(state.cards, card)),
        cardLabels,
        taskLists: sortTaskLists(taskLists),
        tasks: sortTasks(tasks),
        customFieldGroups: sortCustomFieldGroups(customFieldGroups),
        customFields: sortCustomFields(customFields),
      };
    }

    case 'CARD_UPDATED': {
      const p = op.payload as OpPayloadMap['CARD_UPDATED'];
      return {
        ...state,
        cards: state.cards.map((c) =>
          c.id === p.cardId
            ? {
                ...c,
                title: p.title !== undefined ? p.title : c.title,
                titleHlc: p.title !== undefined ? op.hlc : c.titleHlc,
                titleActorId: p.title !== undefined ? actorId : c.titleActorId,
                description: p.description !== undefined ? p.description : c.description,
                descriptionHlc: p.description !== undefined ? op.hlc : c.descriptionHlc,
                descriptionActorId: p.description !== undefined ? actorId : c.descriptionActorId,
                startDate: p.startDate !== undefined ? p.startDate : c.startDate,
                startDateHlc: p.startDate !== undefined ? op.hlc : c.startDateHlc,
                startDateActorId: p.startDate !== undefined ? actorId : c.startDateActorId,
                dueDate: p.dueDate !== undefined ? p.dueDate : c.dueDate,
                isDueCompleted:
                  p.isDueCompleted !== undefined ? p.isDueCompleted : c.isDueCompleted,
                dueDateHlc:
                  p.dueDate !== undefined || p.isDueCompleted !== undefined
                    ? op.hlc
                    : c.dueDateHlc,
                dueDateActorId:
                  p.dueDate !== undefined || p.isDueCompleted !== undefined
                    ? actorId
                    : c.dueDateActorId,
                updatedAt: nowIso,
              }
            : c,
        ),
      };
    }

    case 'CARD_MOVED': {
      const p = op.payload as OpPayloadMap['CARD_MOVED'];
      const targetList = state.lists.find((l) => l.id === p.listId);
      if (!targetList) {
        return state;
      }
      return {
        ...state,
        cards: sortCards(
          state.cards.map((c) => {
            if (c.id !== p.cardId) {
              return c;
            }
            const movedAcrossLists = c.listId !== p.listId;
            const autoCompleteDue =
              movedAcrossLists && targetList.isDone && Boolean(c.dueDate) && !c.isDueCompleted;
            return {
              ...c,
              prevListId: movedAcrossLists ? c.listId : c.prevListId,
              listChangedAt: movedAcrossLists ? nowIso : c.listChangedAt,
              listId: p.listId,
              position: p.position,
              placementHlc: op.hlc,
              placementActorId: actorId,
              isDueCompleted: autoCompleteDue ? true : c.isDueCompleted,
              dueDateHlc: autoCompleteDue ? op.hlc : c.dueDateHlc,
              dueDateActorId: autoCompleteDue ? actorId : c.dueDateActorId,
              updatedAt: nowIso,
            };
          }),
        ),
      };
    }

    case 'CARD_DELETED': {
      const p = op.payload as OpPayloadMap['CARD_DELETED'];
      return removeCardsAndChildren(state, new Set([p.cardId]));
    }

    case 'CARD_ARCHIVED': {
      const p = op.payload as OpPayloadMap['CARD_ARCHIVED'];
      return removeCardsAndChildren(state, new Set([p.cardId]));
    }

    case 'CARD_UNARCHIVED': {
      // Restored card + children arrive authoritatively in the CARD_UNARCHIVED server event.
      return state;
    }

    case 'LABEL_CREATED': {
      const p = op.payload as OpPayloadMap['LABEL_CREATED'];
      const label: LabelEntity = {
        id: p.labelId,
        boardId: op.boardId,
        name: p.name,
        color: p.color,
        position: p.position ?? DEFAULT_GAP,
        placementHlc: op.hlc,
        placementActorId: actorId,
        metaHlc: op.hlc,
        metaActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, labels: sortByPosition(upsertById(state.labels, label)) };
    }

    case 'LABEL_UPDATED': {
      const p = op.payload as OpPayloadMap['LABEL_UPDATED'];
      return {
        ...state,
        labels: sortByPosition(
          state.labels.map((lb) =>
            lb.id === p.labelId
              ? {
                  ...lb,
                  name: p.name !== undefined ? p.name : lb.name,
                  color: p.color !== undefined ? p.color : lb.color,
                  metaHlc: p.name !== undefined || p.color !== undefined ? op.hlc : lb.metaHlc,
                  metaActorId:
                    p.name !== undefined || p.color !== undefined ? actorId : lb.metaActorId,
                  position: p.position !== undefined ? p.position : lb.position,
                  placementHlc: p.position !== undefined ? op.hlc : lb.placementHlc,
                  placementActorId: p.position !== undefined ? actorId : lb.placementActorId,
                  updatedAt: nowIso,
                }
              : lb,
          ),
        ),
      };
    }

    case 'LABEL_DELETED': {
      const p = op.payload as OpPayloadMap['LABEL_DELETED'];
      return removeLabelAndAttachments(state, p.labelId);
    }

    case 'CARD_LABEL_ATTACHED': {
      const p = op.payload as OpPayloadMap['CARD_LABEL_ATTACHED'];
      if (
        !state.cards.some((c) => c.id === p.cardId) ||
        !state.labels.some((lb) => lb.id === p.labelId)
      ) {
        return state;
      }
      const cl: CardLabelEntity = {
        boardId: op.boardId,
        cardId: p.cardId,
        labelId: p.labelId,
        updatedHlc: op.hlc,
        updatedActorId: actorId,
        createdAt: nowIso,
        deletedAt: null,
      };
      return { ...state, cardLabels: upsertCardLabel(state.cardLabels, cl) };
    }

    case 'CARD_LABEL_DETACHED': {
      const p = op.payload as OpPayloadMap['CARD_LABEL_DETACHED'];
      return {
        ...state,
        cardLabels: state.cardLabels.filter(
          (cl) => !(cl.cardId === p.cardId && cl.labelId === p.labelId),
        ),
      };
    }

    case 'CARD_ASSIGNEE_ADDED': {
      const p = op.payload as OpPayloadMap['CARD_ASSIGNEE_ADDED'];
      if (!state.cards.some((c) => c.id === p.cardId)) {
        return state;
      }
      const ca: CardAssigneeEntity = {
        boardId: op.boardId,
        cardId: p.cardId,
        userId: p.assigneeUserId,
        updatedHlc: op.hlc,
        updatedActorId: actorId,
        createdAt: nowIso,
        deletedAt: null,
      };
      return { ...state, cardAssignees: upsertCardAssignee(state.cardAssignees, ca) };
    }

    case 'CARD_ASSIGNEE_REMOVED': {
      const p = op.payload as OpPayloadMap['CARD_ASSIGNEE_REMOVED'];
      return {
        ...state,
        cardAssignees: state.cardAssignees.filter(
          (ca) => !(ca.cardId === p.cardId && ca.userId === p.assigneeUserId),
        ),
      };
    }

    case 'TASK_LIST_CREATED': {
      const p = op.payload as OpPayloadMap['TASK_LIST_CREATED'];
      if (!state.cards.some((c) => c.id === p.cardId)) {
        return state;
      }
      const tl: TaskListEntity = {
        id: p.taskListId,
        boardId: op.boardId,
        cardId: p.cardId,
        name: p.name,
        position: p.position,
        placementHlc: op.hlc,
        placementActorId: actorId,
        nameHlc: op.hlc,
        nameActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, taskLists: sortTaskLists(upsertById(state.taskLists, tl)) };
    }

    case 'TASK_LIST_UPDATED': {
      const p = op.payload as OpPayloadMap['TASK_LIST_UPDATED'];
      return {
        ...state,
        taskLists: state.taskLists.map((tl) =>
          tl.id === p.taskListId
            ? { ...tl, name: p.name, nameHlc: op.hlc, nameActorId: actorId, updatedAt: nowIso }
            : tl,
        ),
      };
    }

    case 'TASK_LIST_MOVED': {
      const p = op.payload as OpPayloadMap['TASK_LIST_MOVED'];
      return {
        ...state,
        taskLists: sortTaskLists(
          state.taskLists.map((tl) =>
            tl.id === p.taskListId
              ? {
                  ...tl,
                  position: p.position,
                  placementHlc: op.hlc,
                  placementActorId: actorId,
                  updatedAt: nowIso,
                }
              : tl,
          ),
        ),
      };
    }

    case 'TASK_LIST_DELETED': {
      const p = op.payload as OpPayloadMap['TASK_LIST_DELETED'];
      return removeTaskListAndTasks(state, p.taskListId);
    }

    case 'TASK_CREATED': {
      const p = op.payload as OpPayloadMap['TASK_CREATED'];
      if (!state.taskLists.some((tl) => tl.id === p.taskListId)) {
        return state;
      }
      const task: TaskEntity = {
        id: p.taskId,
        boardId: op.boardId,
        taskListId: p.taskListId,
        assigneeUserId: p.assigneeUserId ?? null,
        linkedCardId: p.linkedCardId ?? null,
        name: p.name,
        isCompleted: p.isCompleted ?? false,
        position: p.position,
        placementHlc: op.hlc,
        placementActorId: actorId,
        nameHlc: op.hlc,
        nameActorId: actorId,
        completedHlc: op.hlc,
        completedActorId: actorId,
        assigneeHlc: op.hlc,
        assigneeActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, tasks: sortTasks(upsertById(state.tasks, task)) };
    }

    case 'TASK_UPDATED': {
      const p = op.payload as OpPayloadMap['TASK_UPDATED'];
      return {
        ...state,
        tasks: state.tasks.map((tk) =>
          tk.id === p.taskId
            ? {
                ...tk,
                name: p.name !== undefined ? p.name : tk.name,
                nameHlc: p.name !== undefined ? op.hlc : tk.nameHlc,
                nameActorId: p.name !== undefined ? actorId : tk.nameActorId,
                isCompleted: p.isCompleted !== undefined ? p.isCompleted : tk.isCompleted,
                completedHlc: p.isCompleted !== undefined ? op.hlc : tk.completedHlc,
                completedActorId: p.isCompleted !== undefined ? actorId : tk.completedActorId,
                assigneeUserId:
                  p.assigneeUserId !== undefined ? p.assigneeUserId : tk.assigneeUserId,
                linkedCardId: p.linkedCardId !== undefined ? p.linkedCardId : tk.linkedCardId,
                assigneeHlc:
                  p.assigneeUserId !== undefined || p.linkedCardId !== undefined
                    ? op.hlc
                    : tk.assigneeHlc,
                assigneeActorId:
                  p.assigneeUserId !== undefined || p.linkedCardId !== undefined
                    ? actorId
                    : tk.assigneeActorId,
                updatedAt: nowIso,
              }
            : tk,
        ),
      };
    }

    case 'TASK_MOVED': {
      const p = op.payload as OpPayloadMap['TASK_MOVED'];
      if (p.taskListId && !state.taskLists.some((tl) => tl.id === p.taskListId)) {
        return state;
      }
      return {
        ...state,
        tasks: sortTasks(
          state.tasks.map((tk) =>
            tk.id === p.taskId
              ? {
                  ...tk,
                  taskListId: p.taskListId ?? tk.taskListId,
                  position: p.position,
                  placementHlc: op.hlc,
                  placementActorId: actorId,
                  updatedAt: nowIso,
                }
              : tk,
          ),
        ),
      };
    }

    case 'TASK_DELETED': {
      const p = op.payload as OpPayloadMap['TASK_DELETED'];
      return { ...state, tasks: state.tasks.filter((tk) => tk.id !== p.taskId) };
    }

    case 'COMMENT_CREATED': {
      const p = op.payload as OpPayloadMap['COMMENT_CREATED'];
      if (!state.cards.some((c) => c.id === p.cardId)) {
        return state;
      }
      const cm: CommentEntity = {
        id: p.commentId,
        boardId: op.boardId,
        cardId: p.cardId,
        authorUserId: op.actorUserId,
        body: p.body,
        bodyHlc: op.hlc,
        bodyActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return { ...state, comments: sortComments(upsertById(state.comments, cm)) };
    }

    case 'COMMENT_UPDATED': {
      const p = op.payload as OpPayloadMap['COMMENT_UPDATED'];
      return {
        ...state,
        comments: state.comments.map((cm) =>
          cm.id === p.commentId
            ? { ...cm, body: p.body, bodyHlc: op.hlc, bodyActorId: actorId, updatedAt: nowIso }
            : cm,
        ),
      };
    }

    case 'COMMENT_DELETED': {
      const p = op.payload as OpPayloadMap['COMMENT_DELETED'];
      return { ...state, comments: state.comments.filter((cm) => cm.id !== p.commentId) };
    }

    case 'BASE_CUSTOM_FIELD_GROUP_CREATED': {
      const p = op.payload as OpPayloadMap['BASE_CUSTOM_FIELD_GROUP_CREATED'];
      const existing = state.baseCustomFieldGroups ?? [];
      const fallbackPos =
        existing.length > 0 ? existing[existing.length - 1].position + DEFAULT_GAP : DEFAULT_GAP;
      const bg: BaseCustomFieldGroupEntity = {
        id: p.baseGroupId,
        boardId: op.boardId,
        name: p.name,
        fields: p.fields,
        position: p.position ?? fallbackPos,
        metaHlc: op.hlc,
        metaActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return {
        ...state,
        baseCustomFieldGroups: sortByPosition(upsertById(existing, bg)),
      };
    }

    case 'BASE_CUSTOM_FIELD_GROUP_UPDATED': {
      const p = op.payload as OpPayloadMap['BASE_CUSTOM_FIELD_GROUP_UPDATED'];
      return {
        ...state,
        baseCustomFieldGroups: sortByPosition(
          (state.baseCustomFieldGroups ?? []).map((bg) =>
            bg.id === p.baseGroupId
              ? {
                  ...bg,
                  name: p.name !== undefined ? p.name : bg.name,
                  fields: p.fields !== undefined ? p.fields : bg.fields,
                  position: p.position !== undefined ? p.position : bg.position,
                  metaHlc: op.hlc,
                  metaActorId: actorId,
                  updatedAt: nowIso,
                }
              : bg,
          ),
        ),
      };
    }

    case 'BASE_CUSTOM_FIELD_GROUP_DELETED': {
      const p = op.payload as OpPayloadMap['BASE_CUSTOM_FIELD_GROUP_DELETED'];
      return {
        ...state,
        baseCustomFieldGroups: (state.baseCustomFieldGroups ?? []).filter(
          (bg) => bg.id !== p.baseGroupId,
        ),
      };
    }

    case 'CUSTOM_FIELD_GROUP_CREATED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_GROUP_CREATED'];
      if (!state.cards.some((c) => c.id === p.cardId)) {
        return state;
      }
      const grp: CustomFieldGroupEntity = {
        id: p.groupId,
        boardId: op.boardId,
        cardId: p.cardId,
        name: p.name,
        position: p.position,
        placementHlc: op.hlc,
        placementActorId: actorId,
        nameHlc: op.hlc,
        nameActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      let nextFields = state.customFields ?? [];
      for (const sf of p.fields ?? []) {
        const cf: CustomFieldEntity = {
          id: sf.fieldId,
          boardId: op.boardId,
          groupId: p.groupId,
          name: sf.name,
          value: '',
          showOnFrontOfCard: sf.showOnFrontOfCard,
          position: sf.position,
          nameHlc: op.hlc,
          nameActorId: actorId,
          valueHlc: op.hlc,
          valueActorId: actorId,
          showOnFrontHlc: op.hlc,
          showOnFrontActorId: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };
        nextFields = upsertById(nextFields, cf);
      }
      return {
        ...state,
        customFieldGroups: sortCustomFieldGroups(
          upsertById(state.customFieldGroups ?? [], grp),
        ),
        customFields: sortCustomFields(nextFields),
      };
    }

    case 'CUSTOM_FIELD_GROUP_UPDATED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_GROUP_UPDATED'];
      return {
        ...state,
        customFieldGroups: (state.customFieldGroups ?? []).map((g) =>
          g.id === p.groupId
            ? { ...g, name: p.name, nameHlc: op.hlc, nameActorId: actorId, updatedAt: nowIso }
            : g,
        ),
      };
    }

    case 'CUSTOM_FIELD_GROUP_MOVED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_GROUP_MOVED'];
      return {
        ...state,
        customFieldGroups: sortCustomFieldGroups(
          (state.customFieldGroups ?? []).map((g) =>
            g.id === p.groupId
              ? {
                  ...g,
                  position: p.position,
                  placementHlc: op.hlc,
                  placementActorId: actorId,
                  updatedAt: nowIso,
                }
              : g,
          ),
        ),
      };
    }

    case 'CUSTOM_FIELD_GROUP_DELETED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_GROUP_DELETED'];
      return removeCustomFieldGroupAndFields(state, p.groupId);
    }

    case 'CUSTOM_FIELD_CREATED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_CREATED'];
      if (!(state.customFieldGroups ?? []).some((g) => g.id === p.groupId)) {
        return state;
      }
      const cf: CustomFieldEntity = {
        id: p.fieldId,
        boardId: op.boardId,
        groupId: p.groupId,
        name: p.name,
        value: p.value ?? '',
        showOnFrontOfCard: p.showOnFrontOfCard ?? false,
        position: p.position,
        nameHlc: op.hlc,
        nameActorId: actorId,
        valueHlc: op.hlc,
        valueActorId: actorId,
        showOnFrontHlc: op.hlc,
        showOnFrontActorId: actorId,
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
      };
      return {
        ...state,
        customFields: sortCustomFields(upsertById(state.customFields ?? [], cf)),
      };
    }

    case 'CUSTOM_FIELD_UPDATED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_UPDATED'];
      return {
        ...state,
        customFields: (state.customFields ?? []).map((f) =>
          f.id === p.fieldId
            ? {
                ...f,
                name: p.name !== undefined ? p.name : f.name,
                nameHlc: p.name !== undefined ? op.hlc : f.nameHlc,
                nameActorId: p.name !== undefined ? actorId : f.nameActorId,
                value: p.value !== undefined ? p.value : f.value,
                valueHlc: p.value !== undefined ? op.hlc : f.valueHlc,
                valueActorId: p.value !== undefined ? actorId : f.valueActorId,
                showOnFrontOfCard:
                  p.showOnFrontOfCard !== undefined ? p.showOnFrontOfCard : f.showOnFrontOfCard,
                showOnFrontHlc: p.showOnFrontOfCard !== undefined ? op.hlc : f.showOnFrontHlc,
                showOnFrontActorId:
                  p.showOnFrontOfCard !== undefined ? actorId : f.showOnFrontActorId,
                updatedAt: nowIso,
              }
            : f,
        ),
      };
    }

    case 'CUSTOM_FIELD_DELETED': {
      const p = op.payload as OpPayloadMap['CUSTOM_FIELD_DELETED'];
      return {
        ...state,
        customFields: (state.customFields ?? []).filter((f) => f.id !== p.fieldId),
      };
    }

    default:
      return state;
  }
}

/**
 * Purely projects pending FIFO outbox ops onto an immutable `BoardSnapshot`
 * for 0 ms optimistic UI without ever mutating `snapshot` or needing manual rollback logic.
 */
export function deriveVisibleBoard(
  snapshot: BoardSnapshot,
  boardOutbox: readonly OutboxOp[],
): BoardSnapshot {
  const relevant = boardOutbox
    .filter((op) => op.boardId === snapshot.boardId)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  let derived: BoardSnapshot = {
    ...snapshot,
    lists: sortByPosition(snapshot.lists),
    cards: sortCards(snapshot.cards),
    labels: sortByPosition(snapshot.labels),
    cardLabels: [...snapshot.cardLabels],
    cardAssignees: [...snapshot.cardAssignees],
    taskLists: sortTaskLists(snapshot.taskLists),
    tasks: sortTasks(snapshot.tasks),
    comments: sortComments(snapshot.comments),
    baseCustomFieldGroups: sortByPosition(snapshot.baseCustomFieldGroups ?? []),
    customFieldGroups: sortCustomFieldGroups(snapshot.customFieldGroups ?? []),
    customFields: sortCustomFields(snapshot.customFields ?? []),
    members: [...snapshot.members],
  };

  for (const op of relevant) {
    derived = applyOptimisticOp(derived, op);
  }
  return derived;
}
