import { describe, expect, it } from 'vitest';
import type { BoardSnapshot } from '../types/board';
import type { BoardEvent, OutboxOp } from '../types/sync';
import { applyServerEvent, deriveVisibleBoard, entityKindForOpType, reconcileLostOp } from './reducer';

const BOARD_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000010';
const CLIENT_ID = '00000000-0000-4000-8000-000000000020';
const ACTOR_ID = `${USER_ID}:${CLIENT_ID}`;
const ISO = '2026-12-27T12:00:00.000Z';
const HLC1 = '1798372800000:00001';
const HLC2 = '1798372800000:00002';

function baseSnapshot(): BoardSnapshot {
  return {
    boardId: BOARD_ID,
    name: 'Product Board',
    lastSeq: 0,
    minSeq: 0,
    serverTimeMs: 1798372800000,
    effectiveRole: 'owner',
    canComment: true,
    lists: [],
    cards: [],
    labels: [],
    cardLabels: [],
    cardAssignees: [],
    taskLists: [],
    tasks: [],
    comments: [],
    baseCustomFieldGroups: [],
    customFieldGroups: [],
    customFields: [],
    members: [
      {
        userId: USER_ID,
        name: 'Alice',
        email: 'alice@example.com',
        role: 'owner',
      },
    ],
  };
}

function ev(seq: number, type: BoardEvent['type'], payload: Record<string, unknown>): BoardEvent {
  return {
    boardId: BOARD_ID,
    seq,
    type,
    payload,
    actorUserId: USER_ID,
    clientId: CLIENT_ID,
    createdAt: ISO,
  };
}

describe('reducer', () => {
  it('handles all 29 board event types and ignores duplicate/stale seq', () => {
    let snap = baseSnapshot();

    // 1-4: LIST_CREATED, LIST_UPDATED, LIST_MOVED, LIST_REBALANCED (lists)
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-1',
          boardId: BOARD_ID,
          title: 'Backlog',
          color: '#3b82f6',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(2, 'LIST_CREATED', {
        list: {
          id: 'list-2',
          boardId: BOARD_ID,
          title: 'Doing',
          color: null,
          position: 131072,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    // Duplicate seq=2 must be ignored
    const afterDup = applyServerEvent(
      snap,
      ev(2, 'LIST_UPDATED', {
        list: { ...snap.lists[0], title: 'SHOULD NOT APPLY' },
      }),
    );
    expect(afterDup).toBe(snap);

    snap = applyServerEvent(
      snap,
      ev(3, 'LIST_UPDATED', {
        list: { ...snap.lists[0], title: 'To Do', titleHlc: HLC2 },
      }),
    );
    expect(snap.lists[0].title).toBe('To Do');

    snap = applyServerEvent(
      snap,
      ev(4, 'LIST_MOVED', {
        list: { ...snap.lists[1], position: 32768, placementHlc: HLC2 },
      }),
    );
    expect(snap.lists.map((l) => l.id)).toEqual(['list-2', 'list-1']);

    snap = applyServerEvent(
      snap,
      ev(5, 'LIST_REBALANCED', {
        scope: 'lists',
        positions: [
          { id: 'list-2', position: 65536 },
          { id: 'list-1', position: 131072 },
        ],
      }),
    );
    expect(snap.lists.map((l) => l.position)).toEqual([65536, 131072]);

    // 5-8: CARD_CREATED, CARD_UPDATED, CARD_MOVED, LIST_REBALANCED (cards)
    snap = applyServerEvent(
      snap,
      ev(6, 'CARD_CREATED', {
        card: {
          id: 'card-1',
          boardId: BOARD_ID,
          listId: 'list-1',
          creatorUserId: USER_ID,
          title: 'Initial Card',
          description: null,
          dueDate: null,
          isDueCompleted: false,
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          descriptionHlc: HLC1,
          descriptionActorId: ACTOR_ID,
          dueDateHlc: HLC1,
          dueDateActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(7, 'CARD_UPDATED', {
        card: { ...snap.cards[0], title: 'Updated Card', description: 'Hello **md**' },
      }),
    );
    expect(snap.cards[0].title).toBe('Updated Card');

    snap = applyServerEvent(
      snap,
      ev(8, 'CARD_MOVED', {
        card: { ...snap.cards[0], listId: 'list-2', position: 32768 },
      }),
    );
    expect(snap.cards[0].listId).toBe('list-2');

    snap = applyServerEvent(
      snap,
      ev(9, 'LIST_REBALANCED', {
        scope: 'cards',
        listId: 'list-2',
        positions: [{ id: 'card-1', position: 65536 }],
      }),
    );
    expect(snap.cards[0].position).toBe(65536);

    // 9-13: LABEL_CREATED, LABEL_UPDATED, CARD_LABEL_ATTACHED, CARD_LABEL_DETACHED, LABEL_DELETED
    snap = applyServerEvent(
      snap,
      ev(10, 'LABEL_CREATED', {
        label: {
          id: 'label-1',
          boardId: BOARD_ID,
          name: 'Bug',
          color: '#ef4444',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          metaHlc: HLC1,
          metaActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(11, 'LABEL_UPDATED', {
        label: { ...snap.labels[0], name: 'Critical Bug' },
      }),
    );
    expect(snap.labels[0].name).toBe('Critical Bug');

    snap = applyServerEvent(
      snap,
      ev(12, 'CARD_LABEL_ATTACHED', {
        cardLabel: {
          boardId: BOARD_ID,
          cardId: 'card-1',
          labelId: 'label-1',
          updatedHlc: HLC1,
          updatedActorId: ACTOR_ID,
          createdAt: ISO,
        },
      }),
    );
    expect(snap.cardLabels).toHaveLength(1);

    snap = applyServerEvent(
      snap,
      ev(13, 'CARD_LABEL_DETACHED', {
        cardLabel: {
          boardId: BOARD_ID,
          cardId: 'card-1',
          labelId: 'label-1',
          updatedHlc: HLC2,
          updatedActorId: ACTOR_ID,
          createdAt: ISO,
          deletedAt: ISO,
        },
      }),
    );
    expect(snap.cardLabels).toHaveLength(0);

    // Re-attach then verify LABEL_DELETED cascades attachment removal
    snap = applyServerEvent(
      snap,
      ev(14, 'CARD_LABEL_ATTACHED', {
        cardLabel: {
          boardId: BOARD_ID,
          cardId: 'card-1',
          labelId: 'label-1',
          updatedHlc: HLC2,
          updatedActorId: ACTOR_ID,
          createdAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(snap, ev(15, 'LABEL_DELETED', { labelId: 'label-1', deletedAt: ISO }));
    expect(snap.labels).toHaveLength(0);
    expect(snap.cardLabels).toHaveLength(0);

    // 14-15: CARD_ASSIGNEE_ADDED / REMOVED
    snap = applyServerEvent(
      snap,
      ev(16, 'CARD_ASSIGNEE_ADDED', {
        cardAssignee: {
          boardId: BOARD_ID,
          cardId: 'card-1',
          userId: USER_ID,
          updatedHlc: HLC1,
          updatedActorId: ACTOR_ID,
          createdAt: ISO,
        },
      }),
    );
    expect(snap.cardAssignees).toHaveLength(1);

    snap = applyServerEvent(
      snap,
      ev(17, 'CARD_ASSIGNEE_REMOVED', {
        cardAssignee: {
          boardId: BOARD_ID,
          cardId: 'card-1',
          userId: USER_ID,
          updatedHlc: HLC2,
          updatedActorId: ACTOR_ID,
          createdAt: ISO,
          deletedAt: ISO,
        },
      }),
    );
    expect(snap.cardAssignees).toHaveLength(0);

    // 16-20: TASK_LIST_CREATED / UPDATED / MOVED / REBALANCED / DELETED
    snap = applyServerEvent(
      snap,
      ev(18, 'TASK_LIST_CREATED', {
        taskList: {
          id: 'tl-1',
          boardId: BOARD_ID,
          cardId: 'card-1',
          name: 'Checklist',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          nameHlc: HLC1,
          nameActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(19, 'TASK_LIST_UPDATED', {
        taskList: { ...snap.taskLists[0], name: 'Launch Checklist' },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(20, 'TASK_LIST_MOVED', {
        taskList: { ...snap.taskLists[0], position: 32768 },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(21, 'TASK_LIST_REBALANCED', {
        scope: 'task_lists',
        cardId: 'card-1',
        positions: [{ id: 'tl-1', position: 65536 }],
      }),
    );
    expect(snap.taskLists[0].name).toBe('Launch Checklist');
    expect(snap.taskLists[0].position).toBe(65536);

    // 21-25: TASK_CREATED / UPDATED / MOVED / REBALANCED / DELETED
    snap = applyServerEvent(
      snap,
      ev(22, 'TASK_CREATED', {
        task: {
          id: 'task-1',
          boardId: BOARD_ID,
          taskListId: 'tl-1',
          name: 'Write tests',
          isCompleted: false,
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          nameHlc: HLC1,
          nameActorId: ACTOR_ID,
          completedHlc: HLC1,
          completedActorId: ACTOR_ID,
          assigneeHlc: HLC1,
          assigneeActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(23, 'TASK_UPDATED', {
        task: { ...snap.tasks[0], isCompleted: true },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(24, 'TASK_MOVED', {
        task: { ...snap.tasks[0], position: 32768 },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(25, 'TASK_REBALANCED', {
        scope: 'tasks',
        taskListId: 'tl-1',
        positions: [{ id: 'task-1', position: 65536 }],
      }),
    );
    expect(snap.tasks[0].isCompleted).toBe(true);
    expect(snap.tasks[0].position).toBe(65536);

    snap = applyServerEvent(
      snap,
      ev(26, 'TASK_DELETED', { taskId: 'task-1', taskListId: 'tl-1', deletedAt: ISO }),
    );
    expect(snap.tasks).toHaveLength(0);

    snap = applyServerEvent(
      snap,
      ev(27, 'TASK_LIST_DELETED', { taskListId: 'tl-1', cardId: 'card-1', deletedAt: ISO }),
    );
    expect(snap.taskLists).toHaveLength(0);

    // 26-28: COMMENT_CREATED / UPDATED / DELETED
    snap = applyServerEvent(
      snap,
      ev(28, 'COMMENT_CREATED', {
        comment: {
          id: 'cm-1',
          boardId: BOARD_ID,
          cardId: 'card-1',
          authorUserId: USER_ID,
          body: 'First comment',
          bodyHlc: HLC1,
          bodyActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(29, 'COMMENT_UPDATED', {
        comment: { ...snap.comments[0], body: 'Edited comment' },
      }),
    );
    expect(snap.comments[0].body).toBe('Edited comment');

    snap = applyServerEvent(
      snap,
      ev(30, 'COMMENT_DELETED', { commentId: 'cm-1', cardId: 'card-1', deletedAt: ISO }),
    );
    expect(snap.comments).toHaveLength(0);

    // 29: CARD_DELETED & LIST_DELETED
    snap = applyServerEvent(
      snap,
      ev(31, 'CARD_DELETED', { cardId: 'card-1', listId: 'list-2', deletedAt: ISO }),
    );
    expect(snap.cards).toHaveLength(0);

    snap = applyServerEvent(snap, ev(32, 'LIST_DELETED', { listId: 'list-2', deletedAt: ISO }));
    expect(snap.lists.map((l) => l.id)).toEqual(['list-1']);
    expect(snap.lastSeq).toBe(32);
  });

  it('reconciles losing ops by snapping authoritative row or pruning tombstones', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-1',
          boardId: BOARD_ID,
          title: 'Local',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    const snapped = reconcileLostOp(
      snap,
      { ...snap.lists[0], title: 'Remote Winner' },
      'list',
    );
    expect(snapped.lists[0].title).toBe('Remote Winner');

    const tombstoned = reconcileLostOp(
      snapped,
      { ...snapped.lists[0], deletedAt: ISO },
      'list',
    );
    expect(tombstoned.lists).toHaveLength(0);
  });

  it('purely derives offline optimistic workflow (create card, rename, add checklist + task, drag) without mutating snapshot', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-a',
          boardId: BOARD_ID,
          title: 'Todo',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(2, 'LIST_CREATED', {
        list: {
          id: 'list-b',
          boardId: BOARD_ID,
          title: 'Done',
          position: 131072,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    const outbox: OutboxOp[] = [
      {
        seq: 1,
        opId: 'op-1',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_CREATED',
        hlc: '1798372800001:00000',
        payload: { cardId: 'card-off', listId: 'list-a', title: 'Draft', position: 65536 },
        createdAtMs: 1798372800001,
        attempts: 0,
      },
      {
        seq: 2,
        opId: 'op-2',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_UPDATED',
        hlc: '1798372800002:00000',
        payload: { cardId: 'card-off', title: 'Offline Shipped' },
        createdAtMs: 1798372800002,
        attempts: 0,
      },
      {
        seq: 3,
        opId: 'op-3',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'TASK_LIST_CREATED',
        hlc: '1798372800003:00000',
        payload: { taskListId: 'tl-off', cardId: 'card-off', name: 'QA', position: 65536 },
        createdAtMs: 1798372800003,
        attempts: 0,
      },
      {
        seq: 4,
        opId: 'op-4',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'TASK_CREATED',
        hlc: '1798372800004:00000',
        payload: {
          taskId: 'task-off',
          taskListId: 'tl-off',
          name: 'Verify IDB tx',
          isCompleted: true,
          position: 65536,
        },
        createdAtMs: 1798372800004,
        attempts: 0,
      },
      {
        seq: 5,
        opId: 'op-5',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_MOVED',
        hlc: '1798372800005:00000',
        payload: { cardId: 'card-off', listId: 'list-b', position: 32768 },
        createdAtMs: 1798372800005,
        attempts: 0,
      },
    ];

    const visible = deriveVisibleBoard(snap, outbox);

    // Original authoritative snapshot remains untouched
    expect(snap.cards).toHaveLength(0);
    expect(snap.taskLists).toHaveLength(0);
    expect(snap.tasks).toHaveLength(0);

    // Derived visible board reflects the entire offline sequence
    expect(visible.cards).toHaveLength(1);
    expect(visible.cards[0].title).toBe('Offline Shipped');
    expect(visible.cards[0].listId).toBe('list-b');
    expect(visible.cards[0].position).toBe(32768);
    expect(visible.taskLists).toHaveLength(1);
    expect(visible.taskLists[0].name).toBe('QA');
    expect(visible.tasks).toHaveLength(1);
    expect(visible.tasks[0].name).toBe('Verify IDB tx');
    expect(visible.tasks[0].isCompleted).toBe(true);
  });

  it('handles startDate updates, CARD_ARCHIVED removal, CARD_UNARCHIVED restoration, and archived reconciliation', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-1',
          boardId: BOARD_ID,
          title: 'Active',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    const card = {
      id: 'card-arch',
      boardId: BOARD_ID,
      listId: 'list-1',
      title: 'Timeline Card',
      startDate: '2026-12-01T00:00:00.000Z',
      dueDate: '2026-12-10T17:00:00.000Z',
      isDueCompleted: false,
      position: 65536,
      placementHlc: HLC1,
      placementActorId: ACTOR_ID,
      titleHlc: HLC1,
      titleActorId: ACTOR_ID,
      descriptionHlc: HLC1,
      descriptionActorId: ACTOR_ID,
      startDateHlc: HLC1,
      startDateActorId: ACTOR_ID,
      dueDateHlc: HLC1,
      dueDateActorId: ACTOR_ID,
      archivedHlc: HLC1,
      archivedActorId: ACTOR_ID,
      createdAt: ISO,
      updatedAt: ISO,
    };

    snap = applyServerEvent(snap, ev(2, 'CARD_CREATED', { card }));
    snap = applyServerEvent(
      snap,
      ev(3, 'COMMENT_CREATED', {
        comment: {
          id: 'cm-arch',
          boardId: BOARD_ID,
          cardId: 'card-arch',
          authorUserId: USER_ID,
          body: 'Keep me on restore',
          bodyHlc: HLC1,
          bodyActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    // Optimistic startDate update & archive
    const withUpdatedDates = deriveVisibleBoard(snap, [
      {
        seq: 1,
        opId: 'op-start',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_UPDATED',
        hlc: '1798372800005:00000',
        payload: { cardId: 'card-arch', startDate: '2026-12-03T00:00:00.000Z' },
        createdAtMs: 1798372800005,
        attempts: 0,
      },
    ]);
    expect(withUpdatedDates.cards[0].startDate).toBe('2026-12-03T00:00:00.000Z');

    const optArchived = deriveVisibleBoard(snap, [
      {
        seq: 2,
        opId: 'op-arch',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_ARCHIVED',
        hlc: '1798372800006:00000',
        payload: { cardId: 'card-arch' },
        createdAtMs: 1798372800006,
        attempts: 0,
      },
    ]);
    expect(optArchived.cards).toHaveLength(0);
    expect(optArchived.comments).toHaveLength(0);

    // Server CARD_ARCHIVED removes card & children; CARD_UNARCHIVED restores them atomically.
    const serverArchived = applyServerEvent(
      snap,
      ev(4, 'CARD_ARCHIVED', { cardId: 'card-arch', prevListId: 'list-1', archivedAt: ISO }),
    );
    expect(serverArchived.cards).toHaveLength(0);
    expect(serverArchived.comments).toHaveLength(0);

    const serverRestored = applyServerEvent(
      serverArchived,
      ev(5, 'CARD_UNARCHIVED', {
        card,
        cardLabels: [],
        cardAssignees: [],
        taskLists: [],
        tasks: [],
        comments: snap.comments,
      }),
    );
    expect(serverRestored.cards).toHaveLength(1);
    expect(serverRestored.comments).toHaveLength(1);

    // reconcileLostOp removes card if authoritative server row has archivedAt set.
    const reconciled = reconcileLostOp(
      serverRestored,
      { ...card, archivedAt: ISO },
      'card',
    );
    expect(reconciled.cards).toHaveLength(0);
    expect(reconciled.comments).toHaveLength(0);
  });

  it('handles Base Groups, atomic copy-on-attach Custom Field Groups, inline edits, group rebalance, and archive restore', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-1',
          boardId: BOARD_ID,
          title: 'Active',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    const card = {
      id: 'card-cf',
      boardId: BOARD_ID,
      listId: 'list-1',
      title: 'Role Card',
      isDueCompleted: false,
      position: 65536,
      placementHlc: HLC1,
      placementActorId: ACTOR_ID,
      titleHlc: HLC1,
      titleActorId: ACTOR_ID,
      descriptionHlc: HLC1,
      descriptionActorId: ACTOR_ID,
      startDateHlc: HLC1,
      startDateActorId: ACTOR_ID,
      dueDateHlc: HLC1,
      dueDateActorId: ACTOR_ID,
      archivedHlc: HLC1,
      archivedActorId: ACTOR_ID,
      createdAt: ISO,
      updatedAt: ISO,
    };
    snap = applyServerEvent(snap, ev(2, 'CARD_CREATED', { card }));

    // Optimistic copy-on-attach + inline edit + group move
    const visible = deriveVisibleBoard(snap, [
      {
        seq: 1,
        opId: 'op-bg',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'BASE_CUSTOM_FIELD_GROUP_CREATED',
        hlc: '1798372800010:00000',
        payload: {
          baseGroupId: 'bg-1',
          name: 'Fields',
          fields: [{ name: 'Role', showOnFrontOfCard: true }],
        },
        createdAtMs: 1798372800010,
        attempts: 0,
      },
      {
        seq: 2,
        opId: 'op-grp',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CUSTOM_FIELD_GROUP_CREATED',
        hlc: '1798372800011:00000',
        payload: {
          groupId: 'grp-1',
          cardId: 'card-cf',
          name: 'Fields',
          position: 65536,
          fields: [
            { fieldId: 'cf-1', name: 'Role', showOnFrontOfCard: true, position: 65536 },
          ],
        },
        createdAtMs: 1798372800011,
        attempts: 0,
      },
      {
        seq: 3,
        opId: 'op-val',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CUSTOM_FIELD_UPDATED',
        hlc: '1798372800012:00000',
        payload: { fieldId: 'cf-1', value: 'Software Engineer' },
        createdAtMs: 1798372800012,
        attempts: 0,
      },
    ]);

    expect(visible.baseCustomFieldGroups).toHaveLength(1);
    expect(visible.customFieldGroups).toHaveLength(1);
    expect(visible.customFields).toHaveLength(1);
    expect(visible.customFields[0].value).toBe('Software Engineer');
    expect(visible.customFields[0].showOnFrontOfCard).toBe(true);

    // Server events: create group + cloned field, rebalance, archive, and unarchive restore
    const serverGroup = visible.customFieldGroups[0];
    const serverField = visible.customFields[0];
    snap = applyServerEvent(
      snap,
      ev(3, 'CUSTOM_FIELD_GROUP_CREATED', {
        customFieldGroup: serverGroup,
        customFields: [serverField],
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(4, 'CUSTOM_FIELD_GROUP_REBALANCED', {
        cardId: 'card-cf',
        groups: [{ id: 'grp-1', position: 131072 }],
      }),
    );
    expect(snap.customFieldGroups[0].position).toBe(131072);

    const archived = applyServerEvent(
      snap,
      ev(5, 'CARD_ARCHIVED', { cardId: 'card-cf', prevListId: 'list-1', archivedAt: ISO }),
    );
    expect(archived.customFieldGroups).toHaveLength(0);
    expect(archived.customFields).toHaveLength(0);

    const restored = applyServerEvent(
      archived,
      ev(6, 'CARD_UNARCHIVED', {
        card,
        cardLabels: [],
        cardAssignees: [],
        taskLists: [],
        tasks: [],
        comments: [],
        customFieldGroups: [snap.customFieldGroups[0]],
        customFields: [snap.customFields[0]],
      }),
    );
    expect(restored.customFieldGroups).toHaveLength(1);
    expect(restored.customFields).toHaveLength(1);
    expect(restored.customFields[0].value).toBe('Software Engineer');

    // Deleting group removes its fields too
    const afterDelete = applyServerEvent(
      restored,
      ev(7, 'CUSTOM_FIELD_GROUP_DELETED', { groupId: 'grp-1', cardId: 'card-cf', deletedAt: ISO }),
    );
    expect(afterDelete.customFieldGroups).toHaveLength(0);
    expect(afterDelete.customFields).toHaveLength(0);
  });

  it('handles CARD_DUPLICATED optimistically, via server event, and lost-op reconciliation', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-1',
          boardId: BOARD_ID,
          title: 'Todo',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDone: false,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(2, 'LABEL_CREATED', {
        label: {
          id: 'label-1',
          boardId: BOARD_ID,
          name: 'Urgent',
          color: '#EF4444',
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          metaHlc: HLC1,
          metaActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    expect(entityKindForOpType('CARD_DUPLICATED')).toBe('card');

    const dupVisible = deriveVisibleBoard(snap, [
      {
        seq: 1,
        opId: 'op-dup-1',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_DUPLICATED',
        hlc: '1798372800020:00000',
        payload: {
          cardId: 'card-copy',
          sourceCardId: 'card-src',
          sourceCardTitle: 'Original',
          listId: 'list-1',
          title: 'Original (Copy)',
          description: 'Specs',
          position: 98304,
          labelIds: ['label-1', 'label-missing'],
          taskLists: [
            {
              taskListId: 'tl-copy',
              name: 'Checklist',
              position: 65536,
              tasks: [{ taskId: 'tk-copy', name: 'Step 1', position: 65536 }],
            },
          ],
          customFieldGroups: [
            {
              groupId: 'grp-copy',
              name: 'Meta',
              position: 65536,
              fields: [
                {
                  fieldId: 'cf-copy',
                  name: 'Owner',
                  value: 'Platform',
                  showOnFrontOfCard: true,
                  position: 65536,
                },
              ],
            },
          ],
        },
        createdAtMs: 1798372800020,
        attempts: 0,
      },
    ]);

    expect(dupVisible.cards).toHaveLength(1);
    expect(dupVisible.cards[0].id).toBe('card-copy');
    expect(dupVisible.cards[0].title).toBe('Original (Copy)');
    expect(dupVisible.cards[0].dueDate).toBeNull();
    expect(dupVisible.cardLabels).toHaveLength(1);
    expect(dupVisible.cardLabels[0].labelId).toBe('label-1');
    expect(dupVisible.taskLists).toHaveLength(1);
    expect(dupVisible.tasks).toHaveLength(1);
    expect(dupVisible.tasks[0].isCompleted).toBe(false);
    expect(dupVisible.customFieldGroups).toHaveLength(1);
    expect(dupVisible.customFields[0].value).toBe('Platform');

    // Authoritative server event application
    const serverApplied = applyServerEvent(
      snap,
      ev(3, 'CARD_DUPLICATED', {
        card: dupVisible.cards[0],
        cardLabels: dupVisible.cardLabels,
        taskLists: dupVisible.taskLists,
        tasks: dupVisible.tasks,
        customFieldGroups: dupVisible.customFieldGroups,
        customFields: dupVisible.customFields,
      }),
    );
    expect(serverApplied.cards).toHaveLength(1);
    expect(serverApplied.tasks).toHaveLength(1);
    expect(serverApplied.customFields).toHaveLength(1);

    // Lost op reconciliation prunes card + children
    const reconciled = reconcileLostOp(serverApplied, null, 'card', 'card-copy');
    expect(reconciled.cards).toHaveLength(0);
    expect(reconciled.cardLabels).toHaveLength(0);
    expect(reconciled.taskLists).toHaveLength(0);
    expect(reconciled.tasks).toHaveLength(0);
    expect(reconciled.customFieldGroups).toHaveLength(0);
    expect(reconciled.customFields).toHaveLength(0);
  });

  it('handles Done list toggle, auto-completing due date on move into Done list, and atomic LIST_CARDS_ARCHIVED', () => {
    let snap = baseSnapshot();
    snap = applyServerEvent(
      snap,
      ev(1, 'LIST_CREATED', {
        list: {
          id: 'list-todo',
          boardId: BOARD_ID,
          title: 'Todo',
          isDone: false,
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(2, 'LIST_CREATED', {
        list: {
          id: 'list-done',
          boardId: BOARD_ID,
          title: 'Done',
          isDone: false,
          position: 131072,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          colorHlc: HLC1,
          colorActorId: ACTOR_ID,
          isDoneHlc: HLC1,
          isDoneActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(3, 'CARD_CREATED', {
        card: {
          id: 'card-due',
          boardId: BOARD_ID,
          listId: 'list-todo',
          title: 'Ship release',
          dueDate: '2027-01-10T12:00:00Z',
          isDueCompleted: false,
          position: 65536,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          descriptionHlc: HLC1,
          descriptionActorId: ACTOR_ID,
          startDateHlc: HLC1,
          startDateActorId: ACTOR_ID,
          dueDateHlc: HLC1,
          dueDateActorId: ACTOR_ID,
          archivedHlc: HLC1,
          archivedActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );
    snap = applyServerEvent(
      snap,
      ev(4, 'CARD_CREATED', {
        card: {
          id: 'card-nodue',
          boardId: BOARD_ID,
          listId: 'list-todo',
          title: 'No due date',
          dueDate: null,
          isDueCompleted: false,
          position: 131072,
          placementHlc: HLC1,
          placementActorId: ACTOR_ID,
          titleHlc: HLC1,
          titleActorId: ACTOR_ID,
          descriptionHlc: HLC1,
          descriptionActorId: ACTOR_ID,
          startDateHlc: HLC1,
          startDateActorId: ACTOR_ID,
          dueDateHlc: HLC1,
          dueDateActorId: ACTOR_ID,
          archivedHlc: HLC1,
          archivedActorId: ACTOR_ID,
          createdAt: ISO,
          updatedAt: ISO,
        },
      }),
    );

    expect(entityKindForOpType('LIST_CARDS_ARCHIVED')).toBe('list');

    // Optimistically mark list-done as Done, move both cards into it, and verify auto-completion.
    const visibleAfterMove = deriveVisibleBoard(snap, [
      {
        seq: 1,
        opId: 'op-done-flag',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'LIST_UPDATED',
        hlc: '1798372800010:00000',
        payload: { listId: 'list-done', isDone: true },
        createdAtMs: 1798372800010,
        attempts: 0,
      },
      {
        seq: 2,
        opId: 'op-move-due',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_MOVED',
        hlc: '1798372800011:00000',
        payload: { cardId: 'card-due', listId: 'list-done', position: 65536 },
        createdAtMs: 1798372800011,
        attempts: 0,
      },
      {
        seq: 3,
        opId: 'op-move-nodue',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_MOVED',
        hlc: '1798372800012:00000',
        payload: { cardId: 'card-nodue', listId: 'list-done', position: 131072 },
        createdAtMs: 1798372800012,
        attempts: 0,
      },
    ]);

    expect(visibleAfterMove.lists.find((l) => l.id === 'list-done')?.isDone).toBe(true);
    expect(visibleAfterMove.cards.find((c) => c.id === 'card-due')?.isDueCompleted).toBe(true);
    expect(visibleAfterMove.cards.find((c) => c.id === 'card-nodue')?.isDueCompleted).toBe(false);

    // Moving back out of Done list leaves isDueCompleted untouched (true).
    const visibleAfterMoveBack = deriveVisibleBoard(visibleAfterMove, [
      {
        seq: 4,
        opId: 'op-move-back',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'CARD_MOVED',
        hlc: '1798372800013:00000',
        payload: { cardId: 'card-due', listId: 'list-todo', position: 65536 },
        createdAtMs: 1798372800013,
        attempts: 0,
      },
    ]);
    expect(visibleAfterMoveBack.cards.find((c) => c.id === 'card-due')?.isDueCompleted).toBe(true);

    // Optimistic LIST_CARDS_ARCHIVED removes only the specified cardIds.
    const visibleAfterBulk = deriveVisibleBoard(visibleAfterMove, [
      {
        seq: 5,
        opId: 'op-bulk-archive',
        boardId: BOARD_ID,
        clientId: CLIENT_ID,
        actorUserId: USER_ID,
        type: 'LIST_CARDS_ARCHIVED',
        hlc: '1798372800014:00000',
        payload: { listId: 'list-done', cardIds: ['card-due'] },
        createdAtMs: 1798372800014,
        attempts: 0,
      },
    ]);
    expect(visibleAfterBulk.cards.map((c) => c.id)).toEqual(['card-nodue']);

    // Server event LIST_CARDS_ARCHIVED removes all archived cardIds.
    const serverBulk = applyServerEvent(
      visibleAfterMove,
      ev(5, 'LIST_CARDS_ARCHIVED', {
        listId: 'list-done',
        cardIds: ['card-due', 'card-nodue'],
        archivedAt: ISO,
      }),
    );
    expect(serverBulk.cards).toHaveLength(0);
  });
});
