import { describe, expect, it } from 'vitest';
import type { CardEntity, ListEntity, MemberProfile } from '../types/board';
import type { CardDisplayMeta } from '../components/board/KanbanCard';
import {
  buildMonthSpans,
  classifyTimelineCards,
  computeDraggedDates,
  computeTimelineBounds,
  dayIndexToIso,
  groupTimelineItems,
  isoToDayIndex,
  toDayIndex,
} from './timelineUtils';

function makeCard(overrides: Partial<CardEntity> & { id: string; title: string }): CardEntity {
  return {
    boardId: 'board-1',
    listId: 'list-1',
    isDueCompleted: false,
    position: 65536,
    placementHlc: '1700000000000:00000',
    placementActorId: 'u1:c1',
    titleHlc: '1700000000000:00000',
    titleActorId: 'u1:c1',
    descriptionHlc: '1700000000000:00000',
    descriptionActorId: 'u1:c1',
    startDateHlc: '1700000000000:00000',
    startDateActorId: 'u1:c1',
    dueDateHlc: '1700000000000:00000',
    dueDateActorId: 'u1:c1',
    archivedHlc: '1700000000000:00000',
    archivedActorId: 'u1:c1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('timelineUtils', () => {
  const baseDay = toDayIndex(new Date(2026, 11, 10)); // 10 Dec 2026

  it('classifies range bars, partial-date milestones, inverted LWW dates, and unscheduled cards', () => {
    const cards: CardEntity[] = [
      makeCard({
        id: 'c-range',
        title: 'Range Card',
        startDate: dayIndexToIso(baseDay, 0, 0),
        dueDate: dayIndexToIso(baseDay + 4, 17, 0),
      }),
      makeCard({
        id: 'c-start-only',
        title: 'Start Only',
        startDate: dayIndexToIso(baseDay + 1, 0, 0),
        dueDate: null,
      }),
      makeCard({
        id: 'c-due-only',
        title: 'Due Only',
        startDate: null,
        dueDate: dayIndexToIso(baseDay + 2, 17, 0),
      }),
      makeCard({
        id: 'c-inverted',
        title: 'Inverted Offline Race',
        startDate: dayIndexToIso(baseDay + 6, 0, 0),
        dueDate: dayIndexToIso(baseDay + 3, 17, 0),
      }),
      makeCard({
        id: 'c-none',
        title: 'Unscheduled',
        startDate: null,
        dueDate: null,
      }),
    ];

    const { scheduled, unscheduled } = classifyTimelineCards(cards);
    expect(unscheduled.map((c) => c.id)).toEqual(['c-none']);
    expect(scheduled).toHaveLength(4);

    const byId = new Map(scheduled.map((s) => [s.card.id, s]));
    expect(byId.get('c-range')).toMatchObject({
      kind: 'range',
      startDay: baseDay,
      endDay: baseDay + 4,
      inverted: false,
    });
    expect(byId.get('c-start-only')).toMatchObject({
      kind: 'milestone-start',
      startDay: baseDay + 1,
      endDay: baseDay + 1,
      inverted: false,
    });
    expect(byId.get('c-due-only')).toMatchObject({
      kind: 'milestone-due',
      startDay: baseDay + 2,
      endDay: baseDay + 2,
      inverted: false,
    });
    expect(byId.get('c-inverted')).toMatchObject({
      kind: 'range',
      startDay: baseDay + 3,
      endDay: baseDay + 6,
      inverted: true,
    });
  });

  it('computes move and clamped resize dates while preserving due time-of-day', () => {
    const startIso = dayIndexToIso(baseDay, 0, 0);
    const dueIso = dayIndexToIso(baseDay + 5, 17, 30);
    const [rangeItem] = classifyTimelineCards([
      makeCard({ id: 'c1', title: 'Task', startDate: startIso, dueDate: dueIso }),
    ]).scheduled;

    // Move +3 days
    const moved = computeDraggedDates(rangeItem, 'move', 3);
    expect(moved.startDay).toBe(baseDay + 3);
    expect(moved.endDay).toBe(baseDay + 8);
    expect(isoToDayIndex(moved.nextStartDate!)).toBe(baseDay + 3);
    expect(isoToDayIndex(moved.nextDueDate!)).toBe(baseDay + 8);
    const movedDue = new Date(moved.nextDueDate!);
    expect(movedDue.getHours()).toBe(17);
    expect(movedDue.getMinutes()).toBe(30);

    // Resize start past end clamps to endDay
    const clampedStart = computeDraggedDates(rangeItem, 'resize-start', 20);
    expect(clampedStart.startDay).toBe(baseDay + 5);
    expect(clampedStart.endDay).toBe(baseDay + 5);
    expect(isoToDayIndex(clampedStart.nextStartDate!)).toBe(baseDay + 5);

    // Resize end before start clamps to startDay
    const clampedEnd = computeDraggedDates(rangeItem, 'resize-end', -20);
    expect(clampedEnd.startDay).toBe(baseDay);
    expect(clampedEnd.endDay).toBe(baseDay);
    expect(isoToDayIndex(clampedEnd.nextDueDate!)).toBe(baseDay);
  });

  it('promotes partial-date milestones to full range bars when dragging their outer edge', () => {
    const [startOnly] = classifyTimelineCards([
      makeCard({ id: 'ms-s', title: 'Start', startDate: dayIndexToIso(baseDay, 0, 0) }),
    ]).scheduled;
    const expandedRight = computeDraggedDates(startOnly, 'resize-end', 4);
    expect(expandedRight.startDay).toBe(baseDay);
    expect(expandedRight.endDay).toBe(baseDay + 4);
    expect(expandedRight.nextStartDate).toBe(startOnly.card.startDate);
    expect(isoToDayIndex(expandedRight.nextDueDate!)).toBe(baseDay + 4);

    const [dueOnly] = classifyTimelineCards([
      makeCard({ id: 'ms-d', title: 'Due', dueDate: dayIndexToIso(baseDay + 4, 17, 0) }),
    ]).scheduled;
    const expandedLeft = computeDraggedDates(dueOnly, 'resize-start', -3);
    expect(expandedLeft.startDay).toBe(baseDay + 1);
    expect(expandedLeft.endDay).toBe(baseDay + 4);
    expect(isoToDayIndex(expandedLeft.nextStartDate!)).toBe(baseDay + 1);
    expect(expandedLeft.nextDueDate).toBe(dueOnly.card.dueDate);
  });

  it('groups scheduled items by list, flat, and assignee (with Unassigned bucket)', () => {
    const lists: ListEntity[] = [
      {
        id: 'list-1',
        boardId: 'board-1',
        title: 'Todo',
        position: 65536,
        placementHlc: '1:0',
        placementActorId: 'a',
        titleHlc: '1:0',
        titleActorId: 'a',
        colorHlc: '1:0',
        colorActorId: 'a',
        isDone: false,
        isDoneHlc: '1:0',
        isDoneActorId: 'a',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'list-2',
        boardId: 'board-1',
        title: 'Doing',
        position: 131072,
        placementHlc: '1:0',
        placementActorId: 'a',
        titleHlc: '1:0',
        titleActorId: 'a',
        colorHlc: '1:0',
        colorActorId: 'a',
        isDone: false,
        isDoneHlc: '1:0',
        isDoneActorId: 'a',
        createdAt: '',
        updatedAt: '',
      },
    ];
    const members: MemberProfile[] = [
      { userId: 'u1', name: 'Alice', email: 'a@x.com', role: 'owner' },
      { userId: 'u2', name: 'Bob', email: 'b@x.com', role: 'editor' },
    ];
    const cards = [
      makeCard({ id: 'c1', listId: 'list-1', title: 'A', dueDate: dayIndexToIso(baseDay, 17, 0) }),
      makeCard({ id: 'c2', listId: 'list-2', title: 'B', dueDate: dayIndexToIso(baseDay + 2, 17, 0) }),
    ];
    const { scheduled } = classifyTimelineCards(cards);
    const metaMap = new Map<string, CardDisplayMeta>([
      [
        'c1',
        {
          labels: [],
          assignees: [members[0]],
          commentCount: 0,
          totalTasks: 0,
          completedTasks: 0,
          hasPendingSync: false,
        },
      ],
      [
        'c2',
        {
          labels: [],
          assignees: [],
          commentCount: 0,
          totalTasks: 0,
          completedTasks: 0,
          hasPendingSync: false,
        },
      ],
    ]);

    expect(groupTimelineItems(scheduled, lists, metaMap, members, 'list').map((g) => g.label)).toEqual([
      'Todo',
      'Doing',
    ]);
    expect(groupTimelineItems(scheduled, lists, metaMap, members, 'flat')).toHaveLength(1);
    expect(
      groupTimelineItems(scheduled, lists, metaMap, members, 'assignee').map((g) => g.label),
    ).toEqual(['Alice', 'Unassigned']);
  });

  it('computes timeline bounds and contiguous month header spans', () => {
    const bounds = computeTimelineBounds([], baseDay, 'week');
    expect(bounds.startDay).toBeLessThan(baseDay);
    expect(bounds.endDay).toBeGreaterThan(baseDay);
    const spans = buildMonthSpans(bounds.startDay, bounds.totalDays);
    const summed = spans.reduce((acc, s) => acc + s.spanDays, 0);
    expect(summed).toBe(bounds.totalDays);
  });
});
