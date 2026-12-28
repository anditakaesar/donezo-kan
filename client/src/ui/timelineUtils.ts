import type { CardEntity, ListEntity, MemberProfile } from '../types/board';
import type { CardDisplayMeta } from '../components/board/KanbanCard';

export const MS_PER_DAY = 86_400_000;

export type TimelineZoom = 'day' | 'week' | 'month';
export type TimelineGroupBy = 'list' | 'flat' | 'assignee';
export type TimelineDragMode = 'move' | 'resize-start' | 'resize-end';

export const ZOOM_DAY_WIDTH: Record<TimelineZoom, number> = {
  day: 44,
  week: 26,
  month: 12,
};

export interface ScheduledCardItem {
  card: CardEntity;
  kind: 'range' | 'milestone-start' | 'milestone-due';
  startDay: number;
  endDay: number;
  inverted: boolean;
}

export interface TimelineGroup {
  id: string;
  label: string;
  accentColor?: string;
  items: ScheduledCardItem[];
}

export interface TimelineBounds {
  startDay: number;
  endDay: number;
  totalDays: number;
}

export interface DraggedDateResult {
  startDay: number;
  endDay: number;
  nextStartDate: string | null;
  nextDueDate: string | null;
}

/**
 * Converts a local calendar date (year/month/day) to an integer UTC day index.
 * Avoids DST 23h/25h drift when computing day deltas.
 */
export function toDayIndex(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY);
}

export function isoToDayIndex(iso: string): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return toDayIndex(d);
}

export function dayIndexToLocalDate(dayIdx: number): Date {
  const utc = new Date(dayIdx * MS_PER_DAY);
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
}

export function dayIndexToIso(dayIdx: number, hours = 0, minutes = 0): string {
  const utc = new Date(dayIdx * MS_PER_DAY);
  const local = new Date(
    utc.getUTCFullYear(),
    utc.getUTCMonth(),
    utc.getUTCDate(),
    hours,
    minutes,
    0,
    0,
  );
  return local.toISOString();
}

export function shiftIsoByDays(iso: string, deltaDays: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const shifted = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + deltaDays,
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    d.getMilliseconds(),
  );
  return shifted.toISOString();
}

export function isWeekendDay(dayIdx: number): boolean {
  const dow = new Date(dayIdx * MS_PER_DAY).getUTCDay();
  return dow === 0 || dow === 6;
}

export function formatDayShort(dayIdx: number): string {
  const d = dayIndexToLocalDate(dayIdx);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function classifyTimelineCards(cards: readonly CardEntity[]): {
  scheduled: ScheduledCardItem[];
  unscheduled: CardEntity[];
} {
  const scheduled: ScheduledCardItem[] = [];
  const unscheduled: CardEntity[] = [];

  for (const card of cards) {
    const startDay = card.startDate ? isoToDayIndex(card.startDate) : null;
    const dueDay = card.dueDate ? isoToDayIndex(card.dueDate) : null;

    if (startDay !== null && dueDay !== null) {
      const inverted = startDay > dueDay;
      scheduled.push({
        card,
        kind: 'range',
        startDay: inverted ? dueDay : startDay,
        endDay: inverted ? startDay : dueDay,
        inverted,
      });
    } else if (startDay !== null) {
      scheduled.push({
        card,
        kind: 'milestone-start',
        startDay,
        endDay: startDay,
        inverted: false,
      });
    } else if (dueDay !== null) {
      scheduled.push({
        card,
        kind: 'milestone-due',
        startDay: dueDay,
        endDay: dueDay,
        inverted: false,
      });
    } else {
      unscheduled.push(card);
    }
  }

  scheduled.sort((a, b) => {
    if (a.startDay !== b.startDay) return a.startDay - b.startDay;
    if (a.endDay !== b.endDay) return a.endDay - b.endDay;
    return a.card.title.localeCompare(b.card.title);
  });

  return { scheduled, unscheduled };
}

export function computeTimelineBounds(
  scheduled: readonly ScheduledCardItem[],
  todayDay: number,
  zoom: TimelineZoom,
): TimelineBounds {
  const padBefore = zoom === 'day' ? 14 : zoom === 'week' ? 21 : 45;
  const padAfter = zoom === 'day' ? 35 : zoom === 'week' ? 60 : 120;

  let minDay = todayDay - padBefore;
  let maxDay = todayDay + padAfter;

  for (const item of scheduled) {
    if (item.startDay - 10 < minDay) minDay = item.startDay - 10;
    if (item.endDay + 14 > maxDay) maxDay = item.endDay + 14;
  }

  return {
    startDay: minDay,
    endDay: maxDay,
    totalDays: Math.max(1, maxDay - minDay + 1),
  };
}

export function computeDraggedDates(
  item: ScheduledCardItem,
  mode: TimelineDragMode,
  deltaDays: number,
): DraggedDateResult {
  if (mode === 'move') {
    const startDay = item.startDay + deltaDays;
    const endDay = item.endDay + deltaDays;
    if (item.kind === 'range') {
      const startIso = item.inverted ? item.card.dueDate! : item.card.startDate!;
      const dueIso = item.inverted ? item.card.startDate! : item.card.dueDate!;
      return {
        startDay,
        endDay,
        nextStartDate: shiftIsoByDays(startIso, deltaDays),
        nextDueDate: shiftIsoByDays(dueIso, deltaDays),
      };
    }
    if (item.kind === 'milestone-start') {
      return {
        startDay,
        endDay,
        nextStartDate: shiftIsoByDays(item.card.startDate!, deltaDays),
        nextDueDate: null,
      };
    }
    return {
      startDay,
      endDay,
      nextStartDate: null,
      nextDueDate: shiftIsoByDays(item.card.dueDate!, deltaDays),
    };
  }

  if (mode === 'resize-start') {
    const nextStart = Math.min(item.startDay + deltaDays, item.endDay);
    if (item.kind === 'range') {
      const startIso = item.inverted ? item.card.dueDate! : item.card.startDate!;
      const dueIso = item.inverted ? item.card.startDate! : item.card.dueDate!;
      const actualDelta = nextStart - item.startDay;
      return {
        startDay: nextStart,
        endDay: item.endDay,
        nextStartDate: shiftIsoByDays(startIso, actualDelta),
        nextDueDate: dueIso,
      };
    }
    if (item.kind === 'milestone-due') {
      // Pulling left edge of a due-only milestone creates a full start -> due range.
      if (nextStart < item.endDay) {
        return {
          startDay: nextStart,
          endDay: item.endDay,
          nextStartDate: dayIndexToIso(nextStart, 0, 0),
          nextDueDate: item.card.dueDate!,
        };
      }
      return {
        startDay: item.endDay,
        endDay: item.endDay,
        nextStartDate: null,
        nextDueDate: item.card.dueDate!,
      };
    }
    // milestone-start
    return {
      startDay: nextStart,
      endDay: nextStart,
      nextStartDate: shiftIsoByDays(item.card.startDate!, nextStart - item.startDay),
      nextDueDate: null,
    };
  }

  // resize-end
  const nextEnd = Math.max(item.endDay + deltaDays, item.startDay);
  if (item.kind === 'range') {
    const startIso = item.inverted ? item.card.dueDate! : item.card.startDate!;
    const dueIso = item.inverted ? item.card.startDate! : item.card.dueDate!;
    const actualDelta = nextEnd - item.endDay;
    return {
      startDay: item.startDay,
      endDay: nextEnd,
      nextStartDate: startIso,
      nextDueDate: shiftIsoByDays(dueIso, actualDelta),
    };
  }
  if (item.kind === 'milestone-start') {
    // Pulling right edge of a start-only milestone creates a full start -> due range.
    if (nextEnd > item.startDay) {
      return {
        startDay: item.startDay,
        endDay: nextEnd,
        nextStartDate: item.card.startDate!,
        nextDueDate: dayIndexToIso(nextEnd, 17, 0),
      };
    }
    return {
      startDay: item.startDay,
      endDay: item.startDay,
      nextStartDate: item.card.startDate!,
      nextDueDate: null,
    };
  }
  // milestone-due
  return {
    startDay: nextEnd,
    endDay: nextEnd,
    nextStartDate: null,
    nextDueDate: shiftIsoByDays(item.card.dueDate!, nextEnd - item.endDay),
  };
}

export function groupTimelineItems(
  scheduled: readonly ScheduledCardItem[],
  lists: readonly ListEntity[],
  cardMetaMap: ReadonlyMap<string, CardDisplayMeta>,
  members: readonly MemberProfile[],
  groupBy: TimelineGroupBy,
): TimelineGroup[] {
  if (groupBy === 'flat') {
    return scheduled.length > 0
      ? [{ id: 'all', label: 'All Scheduled Cards', items: [...scheduled] }]
      : [];
  }

  if (groupBy === 'list') {
    const buckets = new Map<string, ScheduledCardItem[]>();
    for (const item of scheduled) {
      const arr = buckets.get(item.card.listId) ?? [];
      arr.push(item);
      buckets.set(item.card.listId, arr);
    }
    const groups: TimelineGroup[] = [];
    for (const list of lists) {
      const items = buckets.get(list.id);
      if (items && items.length > 0) {
        groups.push({
          id: list.id,
          label: list.title,
          accentColor: list.color ?? undefined,
          items,
        });
      }
    }
    return groups;
  }

  // groupBy === 'assignee'
  const byUser = new Map<string, ScheduledCardItem[]>();
  const unassigned: ScheduledCardItem[] = [];
  for (const item of scheduled) {
    const assignees = cardMetaMap.get(item.card.id)?.assignees ?? [];
    if (assignees.length === 0) {
      unassigned.push(item);
      continue;
    }
    for (const a of assignees) {
      const arr = byUser.get(a.userId) ?? [];
      arr.push(item);
      byUser.set(a.userId, arr);
    }
  }

  const groups: TimelineGroup[] = [];
  for (const m of members) {
    const items = byUser.get(m.userId);
    if (items && items.length > 0) {
      groups.push({
        id: m.userId,
        label: m.name,
        items,
      });
    }
  }
  if (unassigned.length > 0) {
    groups.push({
      id: '__unassigned__',
      label: 'Unassigned',
      items: unassigned,
    });
  }
  return groups;
}

export interface MonthHeaderSpan {
  key: string;
  label: string;
  startOffsetDays: number;
  spanDays: number;
}

export function buildMonthSpans(startDay: number, totalDays: number): MonthHeaderSpan[] {
  const spans: MonthHeaderSpan[] = [];
  let i = 0;
  while (i < totalDays) {
    const d = dayIndexToLocalDate(startDay + i);
    const y = d.getFullYear();
    const m = d.getMonth();
    const key = `${y}-${m}`;
    const label = d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    let count = 1;
    while (i + count < totalDays) {
      const next = dayIndexToLocalDate(startDay + i + count);
      if (next.getFullYear() !== y || next.getMonth() !== m) break;
      count++;
    }
    spans.push({ key, label, startOffsetDays: i, spanDays: count });
    i += count;
  }
  return spans;
}
