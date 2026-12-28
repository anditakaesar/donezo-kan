import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  Clock,
  Crosshair,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react';
import type { BoardSnapshot, CardEntity, ListEntity } from '../../types/board';
import type { MutableOpType, OpPayloadMap } from '../../types/sync';
import { getDueStatus, getListPreset } from '../../ui/presets';
import {
  ZOOM_DAY_WIDTH,
  buildMonthSpans,
  classifyTimelineCards,
  computeDraggedDates,
  computeTimelineBounds,
  dayIndexToIso,
  dayIndexToLocalDate,
  formatDayShort,
  groupTimelineItems,
  isWeekendDay,
  toDayIndex,
  type ScheduledCardItem,
  type TimelineDragMode,
  type TimelineGroupBy,
  type TimelineZoom,
} from '../../ui/timelineUtils';
import { Avatar } from '../ui/Primitives';
import type { CardDisplayMeta } from './KanbanCard';

type EnqueueFn = <T extends MutableOpType>(type: T, payload: OpPayloadMap[T]) => Promise<unknown>;

interface ActiveDrag {
  item: ScheduledCardItem;
  mode: TimelineDragMode;
  startClientX: number;
  deltaDays: number;
  movedPixels: number;
}

const ROW_HEIGHT = 40;
const GROUP_HEADER_HEIGHT = 32;
const LEFT_RAIL_WIDTH_DESKTOP = 248;
const LEFT_RAIL_WIDTH_MOBILE = 148;

export function BoardTimelineView({
  board,
  lists,
  filteredCards,
  cardMetaMap,
  canWrite,
  onOpenCard,
  enqueueOp,
}: {
  board: BoardSnapshot;
  lists: ListEntity[];
  filteredCards: CardEntity[];
  cardMetaMap: Map<string, CardDisplayMeta>;
  canWrite: boolean;
  onOpenCard: (cardId: string) => void;
  enqueueOp: EnqueueFn;
}) {
  const [zoom, setZoom] = useState<TimelineZoom>('week');
  const [groupBy, setGroupBy] = useState<TimelineGroupBy>('list');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  );
  const [unscheduledOpen, setUnscheduledOpen] = useState(
    () => (typeof window !== 'undefined' ? window.innerWidth >= 768 : true),
  );
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const leftRailWidth = isMobileViewport ? LEFT_RAIL_WIDTH_MOBILE : LEFT_RAIL_WIDTH_DESKTOP;

  const scrollRef = useRef<HTMLDivElement>(null);
  const didInitialScrollRef = useRef(false);
  const suppressClickUntilRef = useRef(0);

  const todayDay = useMemo(() => toDayIndex(new Date()), []);
  const dayWidth = ZOOM_DAY_WIDTH[zoom];

  const { scheduled, unscheduled } = useMemo(
    () => classifyTimelineCards(filteredCards),
    [filteredCards],
  );

  const groups = useMemo(
    () => groupTimelineItems(scheduled, lists, cardMetaMap, board.members, groupBy),
    [scheduled, lists, cardMetaMap, board.members, groupBy],
  );

  const bounds = useMemo(
    () => computeTimelineBounds(scheduled, todayDay, zoom),
    [scheduled, todayDay, zoom],
  );

  const monthSpans = useMemo(
    () => buildMonthSpans(bounds.startDay, bounds.totalDays),
    [bounds.startDay, bounds.totalDays],
  );

  const listById = useMemo(() => {
    const m = new Map<string, ListEntity>();
    for (const l of lists) m.set(l.id, l);
    return m;
  }, [lists]);

  const totalGridWidth = bounds.totalDays * dayWidth;
  const todayOffsetPx = (todayDay - bounds.startDay) * dayWidth;

  const scrollToToday = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      const el = scrollRef.current;
      if (!el) return;
      const viewportWidth = Math.max(200, el.clientWidth - leftRailWidth);
      const targetLeft = Math.max(0, todayOffsetPx - viewportWidth * 0.25);
      el.scrollTo({ left: targetLeft, behavior });
    },
    [todayOffsetPx, leftRailWidth],
  );

  useEffect(() => {
    if (!didInitialScrollRef.current) {
      didInitialScrollRef.current = true;
      scrollToToday('auto');
    }
  }, [scrollToToday]);

  // Pointer drag lifecycle for bar move / resize
  useEffect(() => {
    if (!activeDrag) return;

    const handlePointerMove = (e: PointerEvent) => {
      const dx = e.clientX - activeDrag.startClientX;
      const deltaDays = Math.round(dx / dayWidth);
      setActiveDrag((prev) =>
        prev
          ? {
              ...prev,
              deltaDays,
              movedPixels: Math.max(prev.movedPixels, Math.abs(dx)),
            }
          : null,
      );
    };

    const handlePointerUp = () => {
      const current = activeDrag;
      setActiveDrag(null);
      if (current.movedPixels >= 4) {
        suppressClickUntilRef.current = Date.now() + 250;
      }
      if (current.deltaDays === 0) {
        return;
      }
      const res = computeDraggedDates(current.item, current.mode, current.deltaDays);
      void enqueueOp('CARD_UPDATED', {
        cardId: current.item.card.id,
        startDate: res.nextStartDate,
        dueDate: res.nextDueDate,
      });
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp, { once: true });
    window.addEventListener('pointercancel', handlePointerUp, { once: true });
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [activeDrag, dayWidth, enqueueOp]);

  function startDrag(e: React.PointerEvent, item: ScheduledCardItem, mode: TimelineDragMode) {
    if (!canWrite || e.button !== 0) return;
    e.stopPropagation();
    setActiveDrag({
      item,
      mode,
      startClientX: e.clientX,
      deltaDays: 0,
      movedPixels: 0,
    });
  }

  async function handleQuickSchedule(card: CardEntity) {
    if (!canWrite) return;
    const startIso = dayIndexToIso(todayDay, 0, 0);
    const dueIso = dayIndexToIso(todayDay + 3, 17, 0);
    await enqueueOp('CARD_UPDATED', {
      cardId: card.id,
      startDate: startIso,
      dueDate: dueIso,
    });
  }

  function handleBarClick(cardId: string) {
    if (Date.now() < suppressClickUntilRef.current) return;
    onOpenCard(cardId);
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-surface-modal border-t border-white/10">
      {/* Timeline Sub-Toolbar — uniform h-8 controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-surface-subtle border-b border-border-light shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          {/* Zoom switcher */}
          <div className="inline-flex border border-border-light bg-surface-modal shadow-block-xs">
            {(['day', 'week', 'month'] as TimelineZoom[]).map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setZoom(z)}
                className={`h-8 px-3 text-xs font-medium capitalize cursor-pointer border-r last:border-r-0 border-border-light ${
                  zoom === z
                    ? 'bg-brand-primary text-white'
                    : 'bg-surface-modal text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                }`}
              >
                {z}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => scrollToToday('smooth')}
            className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-modal hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
          >
            <Crosshair className="h-3.5 w-3.5 text-brand-primary" /> Today
          </button>

          {/* Grouping selector */}
          <div className="inline-flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-text-muted ml-1" />
            <select
              aria-label="Group timeline rows by"
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as TimelineGroupBy)}
              className="h-8 border border-border-light bg-surface-modal px-2.5 text-xs font-medium text-text-primary focus:border-brand-action focus:outline-none cursor-pointer shadow-block-xs"
            >
              <option value="list">Group: By List</option>
              <option value="flat">Group: Flat</option>
              <option value="assignee">Group: By Assignee</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden sm:inline text-[11px] text-text-muted">
            {scheduled.length} scheduled · {unscheduled.length} unscheduled
            {canWrite ? ' · Drag bars or edges to reschedule' : ''}
          </span>
          <button
            type="button"
            onClick={() => setUnscheduledOpen((v) => !v)}
            className={`h-8 inline-flex items-center gap-1.5 border px-3 text-xs font-medium cursor-pointer shadow-block-xs ${
              unscheduledOpen
                ? 'border-brand-primary bg-teal-50 text-brand-primary'
                : 'border-border-light bg-surface-modal text-text-primary hover:bg-surface-hover'
            }`}
          >
            {unscheduledOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" />
            )}
            Unscheduled ({unscheduled.length})
          </button>
        </div>
      </div>

      {/* Main Split: Gantt Area + Collapsible Unscheduled Panel */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Scrollable Gantt Grid */}
        <div ref={scrollRef} className="flex-1 overflow-auto relative bg-surface-modal select-none">
          <div style={{ minWidth: leftRailWidth + totalGridWidth }}>
            {/* Sticky Calendar Header */}
            <div className="sticky top-0 z-20 flex border-b border-border-light bg-surface-subtle">
              {/* Top-left corner cell */}
              <div
                style={{ width: leftRailWidth }}
                className="sticky left-0 z-30 shrink-0 border-r border-border-light bg-surface-subtle px-3 py-2 flex items-end"
              >
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Card
                </span>
              </div>

              {/* Month + Day ticks */}
              <div style={{ width: totalGridWidth }} className="relative shrink-0">
                {/* Month row */}
                <div className="flex h-6 border-b border-border-light">
                  {monthSpans.map((span) => (
                    <div
                      key={span.key}
                      style={{ width: span.spanDays * dayWidth }}
                      className="shrink-0 border-r border-border-light px-2 flex items-center text-[11px] font-semibold text-text-primary truncate"
                    >
                      {span.label}
                    </div>
                  ))}
                </div>

                {/* Day / Week tick row */}
                <div className="flex h-6">
                  {Array.from({ length: bounds.totalDays }, (_, idx) => {
                    const dayIdx = bounds.startDay + idx;
                    const d = dayIndexToLocalDate(dayIdx);
                    const isToday = dayIdx === todayDay;
                    const isWeekend = isWeekendDay(dayIdx);
                    const isMonday = d.getDay() === 1;
                    const showLabel =
                      zoom === 'day' ||
                      (zoom === 'week' && (isMonday || d.getDate() === 1 || isToday)) ||
                      (zoom === 'month' && (d.getDate() === 1 || d.getDate() === 15));
                    return (
                      <div
                        key={dayIdx}
                        style={{ width: dayWidth }}
                        className={`shrink-0 border-r border-border-light/60 flex items-center justify-center text-[10px] tabular-nums ${
                          isToday
                            ? 'bg-brand-primary text-white font-bold'
                            : isWeekend
                              ? 'bg-slate-100 text-text-muted'
                              : 'text-text-secondary'
                        }`}
                      >
                        {showLabel ? d.getDate() : ''}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Gantt Body Rows */}
            {groups.length === 0 ? (
              <div className="flex items-center justify-center p-12 text-center">
                <div className="max-w-sm border border-dashed border-border-light bg-surface-subtle p-6 space-y-2">
                  <Calendar className="h-6 w-6 text-text-muted mx-auto" />
                  <p className="text-sm font-semibold text-text-primary">No scheduled cards yet</p>
                  <p className="text-xs text-text-muted">
                    Add a Start Date or Due Date to any card—or click{' '}
                    <strong>Schedule</strong> in the Unscheduled panel—to place it on the Gantt
                    timeline.
                  </p>
                </div>
              </div>
            ) : (
              <div className="relative">
                {groups.map((group) => {
                  const isCollapsed = Boolean(collapsedGroups[group.id]);
                  const preset = group.accentColor ? getListPreset(group.accentColor) : null;
                  return (
                    <div key={group.id}>
                      {/* Group Header Row */}
                      <div
                        style={{ height: GROUP_HEADER_HEIGHT }}
                        className="flex border-b border-border-light bg-slate-50"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedGroups((prev) => ({
                              ...prev,
                              [group.id]: !prev[group.id],
                            }))
                          }
                          style={{ width: leftRailWidth }}
                          className="sticky left-0 z-10 shrink-0 border-r border-border-light bg-slate-50 hover:bg-slate-100 px-3 flex items-center gap-2 text-left cursor-pointer"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-3.5 w-3.5 text-text-muted shrink-0" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 text-text-muted shrink-0" />
                          )}
                          {preset && (
                            <span
                              className="h-2.5 w-2.5 shrink-0 border border-black/15"
                              style={{ backgroundColor: preset.dot }}
                            />
                          )}
                          <span className="text-xs font-semibold text-text-primary truncate">
                            {group.label}
                          </span>
                          <span className="ml-auto text-[10px] font-semibold text-text-muted tabular-nums">
                            {group.items.length}
                          </span>
                        </button>
                        <div style={{ width: totalGridWidth }} className="relative shrink-0">
                          {/* Today vertical line */}
                          <div
                            style={{ left: todayOffsetPx + Math.floor(dayWidth / 2) }}
                            className="absolute top-0 bottom-0 w-px bg-brand-primary/50 pointer-events-none"
                          />
                        </div>
                      </div>

                      {/* Card Rows */}
                      {!isCollapsed &&
                        group.items.map((item) => {
                          const meta = cardMetaMap.get(item.card.id);
                          const cardList = listById.get(item.card.listId);
                          const listPreset = getListPreset(cardList?.color);
                          const dueStatus = item.card.dueDate
                            ? getDueStatus(item.card.dueDate, item.card.isDueCompleted)
                            : null;

                          const isBeingDragged = activeDrag?.item.card.id === item.card.id;
                          const preview = isBeingDragged
                            ? computeDraggedDates(item, activeDrag.mode, activeDrag.deltaDays)
                            : null;
                          const dispStart = preview ? preview.startDay : item.startDay;
                          const dispEnd = preview ? preview.endDay : item.endDay;
                          const isMilestone =
                            item.kind !== 'range' && dispStart === dispEnd;

                          const barLeft = (dispStart - bounds.startDay) * dayWidth;
                          const barWidth = Math.max(
                            dayWidth,
                            (dispEnd - dispStart + 1) * dayWidth,
                          );

                          const barToneClass =
                            dueStatus === 'completed'
                              ? 'bg-emerald-600 border-emerald-700 text-white'
                              : dueStatus === 'overdue'
                                ? 'bg-red-600 border-red-700 text-white'
                                : dueStatus === 'soon'
                                  ? 'bg-amber-500 border-amber-600 text-slate-950'
                                  : 'bg-brand-primary border-brand-primary-hover text-white';

                          return (
                            <div
                              key={`${group.id}:${item.card.id}`}
                              style={{ height: ROW_HEIGHT }}
                              className="flex border-b border-border-light/80 hover:bg-slate-50/70"
                            >
                              {/* Sticky Left Rail Cell */}
                              <button
                                type="button"
                                onClick={() => onOpenCard(item.card.id)}
                                style={{ width: leftRailWidth }}
                                className="sticky left-0 z-10 shrink-0 border-r border-border-light bg-surface-modal hover:bg-surface-subtle px-3 flex items-center justify-between gap-2 text-left cursor-pointer"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="h-2 w-2 shrink-0"
                                    style={{ backgroundColor: listPreset.dot }}
                                  />
                                  <span className="text-xs font-medium text-text-primary truncate">
                                    {item.card.title}
                                  </span>
                                  {item.inverted && (
                                    <span title="Start date is after due date">
                                      <AlertTriangle className="h-3 w-3 text-amber-600 shrink-0" />
                                    </span>
                                  )}
                                </div>
                                {meta && meta.assignees.length > 0 && (
                                  <div className="flex items-center gap-0.5 shrink-0">
                                    {meta.assignees.slice(0, 2).map((m) => (
                                      <Avatar
                                        key={m.userId}
                                        name={m.name}
                                        seed={m.userId}
                                        size="xs"
                                      />
                                    ))}
                                  </div>
                                )}
                              </button>

                              {/* Timeline Track */}
                              <div
                                style={{ width: totalGridWidth }}
                                className="relative shrink-0 overflow-hidden"
                              >
                                {/* Weekend column background shading */}
                                {Array.from({ length: bounds.totalDays }, (_, idx) => {
                                  const dIdx = bounds.startDay + idx;
                                  if (!isWeekendDay(dIdx)) return null;
                                  return (
                                    <div
                                      key={dIdx}
                                      style={{ left: idx * dayWidth, width: dayWidth }}
                                      className="absolute top-0 bottom-0 bg-slate-100/60 pointer-events-none"
                                    />
                                  );
                                })}

                                {/* Today vertical marker */}
                                <div
                                  style={{ left: todayOffsetPx + Math.floor(dayWidth / 2) }}
                                  className="absolute top-0 bottom-0 w-px bg-brand-primary/50 pointer-events-none"
                                />

                                {/* Bar or 1-day Milestone */}
                                {isMilestone ? (
                                  <div
                                    style={{
                                      left: barLeft + Math.max(0, Math.floor((dayWidth - 22) / 2)),
                                      width: 22,
                                      top: 9,
                                      height: 22,
                                    }}
                                    onPointerDown={(e) => startDrag(e, item, 'move')}
                                    onClick={() => handleBarClick(item.card.id)}
                                    title={`${item.card.title} (${
                                      item.kind === 'milestone-start' ? 'Starts' : 'Due'
                                    } ${formatDayShort(dispStart)})`}
                                    className={`group absolute flex items-center justify-center border shadow-block-xs ${barToneClass} ${
                                      canWrite ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                    } ${isBeingDragged ? 'ring-2 ring-brand-action z-20' : 'z-10'}`}
                                  >
                                    {/* Left resize edge for due-only milestone */}
                                    {canWrite && item.kind === 'milestone-due' && (
                                      <div
                                        onPointerDown={(e) => startDrag(e, item, 'resize-start')}
                                        title="Drag left to set a start date"
                                        className="absolute -left-1 top-0 bottom-0 w-2 cursor-ew-resize"
                                      />
                                    )}
                                    <Clock className="h-3 w-3 pointer-events-none" />
                                    {/* Right resize edge for start-only milestone */}
                                    {canWrite && item.kind === 'milestone-start' && (
                                      <div
                                        onPointerDown={(e) => startDrag(e, item, 'resize-end')}
                                        title="Drag right to set a due date"
                                        className="absolute -right-1 top-0 bottom-0 w-2 cursor-ew-resize"
                                      />
                                    )}
                                  </div>
                                ) : (
                                  <div
                                    style={{
                                      left: barLeft,
                                      width: barWidth,
                                      top: 7,
                                      height: 26,
                                    }}
                                    onPointerDown={(e) => startDrag(e, item, 'move')}
                                    onClick={() => handleBarClick(item.card.id)}
                                    title={`${item.card.title}: ${formatDayShort(dispStart)} – ${formatDayShort(dispEnd)}`}
                                    className={`group absolute flex items-center border px-2 text-[11px] font-medium shadow-block-xs ${barToneClass} ${
                                      canWrite ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
                                    } ${isBeingDragged ? 'ring-2 ring-brand-action z-20 opacity-95' : 'z-10'}`}
                                  >
                                    {canWrite && (
                                      <div
                                        onPointerDown={(e) => startDrag(e, item, 'resize-start')}
                                        title="Resize start date"
                                        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-black/20"
                                      />
                                    )}
                                    <span className="truncate pointer-events-none px-1">
                                      {item.card.title}
                                      {isBeingDragged && (
                                        <span className="ml-1.5 opacity-90 font-normal">
                                          ({formatDayShort(dispStart)} – {formatDayShort(dispEnd)})
                                        </span>
                                      )}
                                    </span>
                                    {canWrite && (
                                      <div
                                        onPointerDown={(e) => startDrag(e, item, 'resize-end')}
                                        title="Resize due date"
                                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-black/20"
                                      />
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Collapsible Unscheduled Cards Side Panel (overlay on < md, side panel on >= md) */}
        {unscheduledOpen && (
          <aside className="absolute inset-y-0 right-0 z-30 w-full max-w-[300px] shadow-block-lg md:static md:w-72 md:max-w-none md:shadow-none shrink-0 border-l border-border-light bg-surface-subtle flex flex-col overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-border-light bg-surface-modal flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-text-primary">
                  Unscheduled ({unscheduled.length})
                </p>
                <p className="text-[10px] text-text-muted">Cards without start or due dates</p>
              </div>
              <button
                type="button"
                onClick={() => setUnscheduledOpen(false)}
                aria-label="Close unscheduled panel"
                className="md:hidden h-7 w-7 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-text-secondary hover:bg-surface-hover cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {unscheduled.length === 0 ? (
                <p className="text-xs text-text-muted text-center py-6">
                  All filtered cards are scheduled.
                </p>
              ) : (
                unscheduled.map((card) => {
                  const list = listById.get(card.listId);
                  return (
                    <div
                      key={card.id}
                      className="border border-border-light bg-surface-modal p-2.5 space-y-2 shadow-block-xs"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenCard(card.id)}
                        className="w-full text-left cursor-pointer group"
                      >
                        <p className="text-xs font-semibold text-text-primary group-hover:text-brand-primary break-words">
                          {card.title}
                        </p>
                        {list && (
                          <p className="text-[10px] text-text-muted mt-0.5 truncate">
                            {list.title}
                          </p>
                        )}
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => void handleQuickSchedule(card)}
                          className="w-full h-8 inline-flex items-center justify-center gap-1.5 border border-border-light bg-surface-subtle hover:bg-surface-hover text-[11px] font-medium text-text-primary cursor-pointer"
                        >
                          <CalendarPlus className="h-3.5 w-3.5 text-brand-primary" />
                          Schedule Today + 3d
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
