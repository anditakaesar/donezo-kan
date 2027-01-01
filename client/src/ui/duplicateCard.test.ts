import { describe, expect, it } from 'vitest';
import type { BoardSnapshot } from '../types/board';
import { buildDuplicateCardPayload, buildDuplicateCardTitle } from './duplicateCard';

const BOARD_ID = '11111111-1111-1111-1111-111111111111';
const LIST_ID = '22222222-2222-2222-2222-222222222222';
const CARD_1_ID = '33333333-3333-3333-3333-333333333331';
const CARD_2_ID = '33333333-3333-3333-3333-333333333332';
const LABEL_ACTIVE = '44444444-4444-4444-4444-444444444441';
const LABEL_ORPHAN = '44444444-4444-4444-4444-444444444442';
const HLC = '1798372800000:00000';
const ACTOR = 'user:client';
const ISO = '2026-12-29T00:00:00.000Z';

function makeBoard(): BoardSnapshot {
  return {
    boardId: BOARD_ID,
    name: 'Test Board',
    lastSeq: 1,
    minSeq: 0,
    serverTimeMs: 1798372800000,
    effectiveRole: 'owner',
    canComment: true,
    lists: [
      {
        id: LIST_ID,
        boardId: BOARD_ID,
        title: 'Todo',
        isDone: false,
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        titleHlc: HLC,
        titleActorId: ACTOR,
        colorHlc: HLC,
        colorActorId: ACTOR,
        isDoneHlc: HLC,
        isDoneActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    cards: [
      {
        id: CARD_1_ID,
        boardId: BOARD_ID,
        listId: LIST_ID,
        title: 'Launch checklist',
        description: 'Release notes draft',
        startDate: '2026-12-28T00:00:00.000Z',
        dueDate: '2026-12-30T12:00:00.000Z',
        isDueCompleted: true,
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        titleHlc: HLC,
        titleActorId: ACTOR,
        descriptionHlc: HLC,
        descriptionActorId: ACTOR,
        startDateHlc: HLC,
        startDateActorId: ACTOR,
        dueDateHlc: HLC,
        dueDateActorId: ACTOR,
        archivedHlc: HLC,
        archivedActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
      {
        id: CARD_2_ID,
        boardId: BOARD_ID,
        listId: LIST_ID,
        title: 'Follow-up card',
        isDueCompleted: false,
        position: 131072,
        placementHlc: HLC,
        placementActorId: ACTOR,
        titleHlc: HLC,
        titleActorId: ACTOR,
        descriptionHlc: HLC,
        descriptionActorId: ACTOR,
        startDateHlc: HLC,
        startDateActorId: ACTOR,
        dueDateHlc: HLC,
        dueDateActorId: ACTOR,
        archivedHlc: HLC,
        archivedActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    labels: [
      {
        id: LABEL_ACTIVE,
        boardId: BOARD_ID,
        name: 'Priority',
        color: '#EF4444',
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        metaHlc: HLC,
        metaActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    cardLabels: [
      {
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        labelId: LABEL_ACTIVE,
        updatedHlc: HLC,
        updatedActorId: ACTOR,
        createdAt: ISO,
      },
      {
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        labelId: LABEL_ORPHAN,
        updatedHlc: HLC,
        updatedActorId: ACTOR,
        createdAt: ISO,
      },
    ],
    cardAssignees: [
      {
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        userId: '55555555-5555-5555-5555-555555555555',
        updatedHlc: HLC,
        updatedActorId: ACTOR,
        createdAt: ISO,
      },
    ],
    taskLists: [
      {
        id: '66666666-6666-6666-6666-666666666661',
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        name: 'QA Steps',
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        nameHlc: HLC,
        nameActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    tasks: [
      {
        id: '77777777-7777-7777-7777-777777777772',
        boardId: BOARD_ID,
        taskListId: '66666666-6666-6666-6666-666666666661',
        name: 'Second task',
        isCompleted: true,
        assigneeUserId: '55555555-5555-5555-5555-555555555555',
        linkedCardId: CARD_2_ID,
        position: 131072,
        placementHlc: HLC,
        placementActorId: ACTOR,
        nameHlc: HLC,
        nameActorId: ACTOR,
        completedHlc: HLC,
        completedActorId: ACTOR,
        assigneeHlc: HLC,
        assigneeActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
      {
        id: '77777777-7777-7777-7777-777777777771',
        boardId: BOARD_ID,
        taskListId: '66666666-6666-6666-6666-666666666661',
        name: 'First task',
        isCompleted: false,
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        nameHlc: HLC,
        nameActorId: ACTOR,
        completedHlc: HLC,
        completedActorId: ACTOR,
        assigneeHlc: HLC,
        assigneeActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    comments: [
      {
        id: '88888888-8888-8888-8888-888888888881',
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        authorUserId: '55555555-5555-5555-5555-555555555555',
        body: 'Original discussion',
        bodyHlc: HLC,
        bodyActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    baseCustomFieldGroups: [],
    customFieldGroups: [
      {
        id: '99999999-9999-9999-9999-999999999991',
        boardId: BOARD_ID,
        cardId: CARD_1_ID,
        name: 'Release Meta',
        position: 65536,
        placementHlc: HLC,
        placementActorId: ACTOR,
        nameHlc: HLC,
        nameActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    customFields: [
      {
        id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1',
        boardId: BOARD_ID,
        groupId: '99999999-9999-9999-9999-999999999991',
        name: 'Environment',
        value: 'Production',
        showOnFrontOfCard: true,
        position: 65536,
        nameHlc: HLC,
        nameActorId: ACTOR,
        valueHlc: HLC,
        valueActorId: ACTOR,
        showOnFrontHlc: HLC,
        showOnFrontActorId: ACTOR,
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
    members: [],
  };
}

describe('duplicateCard helpers', () => {
  it('truncates long Unicode titles so title + " (Copy)" stays within 200 code points', () => {
    const emojiTitle = '🚀'.repeat(200);
    const copy = buildDuplicateCardTitle(emojiTitle);
    expect([...copy].length).toBeLessThanOrEqual(200);
    expect(copy.endsWith(' (Copy)')).toBe(true);
    expect(buildDuplicateCardTitle('  Sprint Task  ')).toBe('Sprint Task (Copy)');
  });

  it('builds a minimal-content payload positioned directly below the source card', () => {
    let seq = 0;
    const genId = () => `new-id-${++seq}`;
    const board = makeBoard();

    const payload = buildDuplicateCardPayload(board, CARD_1_ID, genId);
    expect(payload).not.toBeNull();
    expect(payload!.listId).toBe(LIST_ID);
    expect(payload!.sourceCardId).toBe(CARD_1_ID);
    expect(payload!.sourceCardTitle).toBe('Launch checklist');
    expect(payload!.title).toBe('Launch checklist (Copy)');
    expect(payload!.description).toBe('Release notes draft');
    // Directly between 65536 and 131072
    expect(payload!.position).toBe(98304);
    // Only active labels copied
    expect(payload!.labelIds).toEqual([LABEL_ACTIVE]);
    // Tasks sorted by position, fresh UUIDs
    expect(payload!.taskLists).toHaveLength(1);
    expect(payload!.taskLists![0].name).toBe('QA Steps');
    expect(payload!.taskLists![0].tasks?.map((t) => t.name)).toEqual(['First task', 'Second task']);
    expect(payload!.taskLists![0].taskListId).not.toBe('66666666-6666-6666-6666-666666666661');
    // Custom field groups & fields preserved with values & showOnFrontOfCard
    expect(payload!.customFieldGroups).toHaveLength(1);
    expect(payload!.customFieldGroups![0].name).toBe('Release Meta');
    expect(payload!.customFieldGroups![0].fields).toEqual([
      {
        fieldId: expect.stringMatching(/^new-id-/),
        name: 'Environment',
        value: 'Production',
        showOnFrontOfCard: true,
        position: 65536,
      },
    ]);
  });

  it('places duplicate at bottom when source card is the last card in its list', () => {
    const board = makeBoard();
    const payload = buildDuplicateCardPayload(board, CARD_2_ID, () => 'new-last-card');
    expect(payload).not.toBeNull();
    expect(payload!.position).toBe(131072 + 65536);
  });
});
