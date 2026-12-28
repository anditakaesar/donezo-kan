import type {
  BoardSnapshot,
  CardAssigneeEntity,
  CardEntity,
  CardLabelEntity,
  CommentEntity,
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

function removeCardsAndChildren(snapshot: BoardSnapshot, removedCardIds: Set<string>): BoardSnapshot {
  if (removedCardIds.size === 0) {
    return snapshot;
  }
  const removedTaskListIds = new Set(
    snapshot.taskLists.filter((tl) => removedCardIds.has(tl.cardId)).map((tl) => tl.id),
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

      return {
        ...next,
        cards: sortCards(upsertById(next.cards, card)),
        cardLabels,
        cardAssignees,
        taskLists: sortTaskLists(taskLists),
        tasks: sortTasks(tasks),
        comments: sortComments(comments),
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
      return 'list';
    case 'CARD_CREATED':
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
        position: p.position,
        placementHlc: op.hlc,
        placementActorId: actorId,
        titleHlc: op.hlc,
        titleActorId: actorId,
        colorHlc: op.hlc,
        colorActorId: actorId,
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
      if (!state.lists.some((l) => l.id === p.listId)) {
        return state;
      }
      return {
        ...state,
        cards: sortCards(
          state.cards.map((c) =>
            c.id === p.cardId
              ? {
                  ...c,
                  prevListId: c.listId !== p.listId ? c.listId : c.prevListId,
                  listChangedAt: c.listId !== p.listId ? nowIso : c.listChangedAt,
                  listId: p.listId,
                  position: p.position,
                  placementHlc: op.hlc,
                  placementActorId: actorId,
                  updatedAt: nowIso,
                }
              : c,
          ),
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
    members: [...snapshot.members],
  };

  for (const op of relevant) {
    derived = applyOptimisticOp(derived, op);
  }
  return derived;
}
