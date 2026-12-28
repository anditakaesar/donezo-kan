import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  AlignLeft,
  Archive,
  ArrowLeft,
  Calendar,
  CheckSquare,
  MessageSquare,
  RotateCcw,
  Search,
  SquareCheckBig,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type {
  ArchivedCardDetail,
  ArchivedCardSummary,
  BoardSnapshot,
  LabelEntity,
  MemberProfile,
} from '../../types/board';
import type { MutableOpType, OpPayloadMap } from '../../types/sync';
import { SafeMarkdown } from '../../ui/markdown';
import {
  formatRelativeTime,
  formatShortDueDate,
  isLightHex,
} from '../../ui/presets';
import { Avatar } from '../ui/Primitives';
import { CardAttachmentsSection } from './CardAttachmentsSection';
import { CardCustomFieldsSection } from './CardCustomFieldsSection';

type EnqueueFn = <T extends MutableOpType>(type: T, payload: OpPayloadMap[T]) => Promise<unknown>;

export function ArchivedCardsDrawer({
  open,
  board,
  canWrite,
  isOnline,
  onClose,
  enqueueOp,
}: {
  open: boolean;
  board: BoardSnapshot;
  canWrite: boolean;
  isOnline: boolean;
  onClose: () => void;
  enqueueOp: EnqueueFn;
}) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [items, setItems] = useState<ArchivedCardSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Selected card for read-only preview
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ArchivedCardDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Restore target list selection (keyed per card or active preview)
  const [restoreTargetByCard, setRestoreTargetByCard] = useState<Record<string, string>>({});
  const [actionBusyCardId, setActionBusyCardId] = useState<string | null>(null);

  const labelMap = useMemo(() => {
    const m = new Map<string, LabelEntity>();
    for (const lb of board.labels) m.set(lb.id, lb);
    return m;
  }, [board.labels]);

  const memberMap = useMemo(() => {
    const m = new Map<string, MemberProfile>();
    for (const mem of board.members) m.set(mem.userId, mem);
    return m;
  }, [board.members]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedCardId) {
          setSelectedCardId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, selectedCardId, onClose]);

  const fetchPage = useCallback(
    async (cursor?: string) => {
      if (!open || !isOnline) return;
      if (cursor) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await defaultApiClient.listArchivedCards(board.boardId, {
          q: debouncedQuery || undefined,
          limit: 25,
          cursor,
        });
        setItems((prev) => (cursor ? [...prev, ...res.cards] : res.cards));
        setTotal(res.total);
        setHasMore(res.hasMore);
        setNextCursor(res.nextCursor ?? null);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load archived cards.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [open, isOnline, board.boardId, debouncedQuery],
  );

  useEffect(() => {
    if (!open) {
      setSelectedCardId(null);
      setDetail(null);
      return;
    }
    void fetchPage();
  }, [open, fetchPage]);

  useEffect(() => {
    if (!open || !selectedCardId || !isOnline) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    defaultApiClient
      .getArchivedCardDetail(board.boardId, selectedCardId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailError(
            err instanceof ApiError ? err.message : 'Failed to load archived card preview.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedCardId, isOnline, board.boardId]);

  if (!open) {
    return null;
  }

  function resolveRestoreListId(cardId: string, prevListId?: string | null, prevListAlive?: boolean): string {
    const explicit = restoreTargetByCard[cardId];
    if (explicit && board.lists.some((l) => l.id === explicit)) {
      return explicit;
    }
    if (prevListAlive && prevListId && board.lists.some((l) => l.id === prevListId)) {
      return prevListId;
    }
    return board.lists[0]?.id ?? '';
  }

  async function handleRestore(cardId: string, prevListId?: string | null, prevListAlive?: boolean) {
    if (!canWrite || !isOnline) return;
    const targetListId = resolveRestoreListId(cardId, prevListId, prevListAlive);
    if (!targetListId) {
      setError('Create an active list on the board before restoring this card.');
      return;
    }
    setActionBusyCardId(cardId);
    setError(null);
    try {
      await enqueueOp('CARD_UNARCHIVED', {
        cardId,
        listId: targetListId,
      });
      setItems((prev) => prev.filter((item) => item.card.id !== cardId));
      setTotal((t) => Math.max(0, t - 1));
      if (selectedCardId === cardId) {
        setSelectedCardId(null);
        setDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore card.');
    } finally {
      setActionBusyCardId(null);
    }
  }

  async function handlePermanentDelete(cardId: string, title: string) {
    if (!canWrite || !isOnline) return;
    if (!window.confirm(`Permanently delete archived card "${title}"?`)) return;
    setActionBusyCardId(cardId);
    setError(null);
    try {
      await enqueueOp('CARD_DELETED', { cardId });
      setItems((prev) => prev.filter((item) => item.card.id !== cardId));
      setTotal((t) => Math.max(0, t - 1));
      if (selectedCardId === cardId) {
        setSelectedCardId(null);
        setDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete archived card.');
    } finally {
      setActionBusyCardId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-950/45"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl h-full bg-surface-modal border-l border-border-light shadow-block-lg flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-border-light bg-surface-subtle shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {selectedCardId ? (
              <button
                type="button"
                onClick={() => setSelectedCardId(null)}
                className="h-8 px-2.5 inline-flex items-center gap-1.5 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
            ) : (
              <Archive className="h-4 w-4 text-text-secondary shrink-0" />
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-text-primary truncate">
                {selectedCardId ? 'Archived Card Preview' : 'Archived Cards'}
              </h2>
              {!selectedCardId && (
                <p className="text-[11px] text-text-muted">
                  {total} archived {total === 1 ? 'card' : 'cards'} · kept indefinitely
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close archived cards drawer"
            className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-modal text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer shadow-block-xs"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Offline Banner */}
        {!isOnline && (
          <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              Browsing and restoring archived cards requires an active connection. Archiving active
              cards still works offline.
            </span>
          </div>
        )}

        {error && (
          <div className="px-5 py-2.5 bg-red-50 border-b border-red-200 text-xs text-status-danger">
            {error}
          </div>
        )}

        {/* READ-ONLY DETAIL PREVIEW */}
        {selectedCardId ? (
          <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
            {detailLoading ? (
              <p className="text-xs text-text-muted">Loading archived card...</p>
            ) : detailError ? (
              <div className="border border-red-200 bg-red-50 p-3 text-xs text-status-danger">
                {detailError}
              </div>
            ) : detail ? (
              <>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="h-6 inline-flex items-center gap-1 border border-slate-300 bg-slate-100 px-2 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                      <Archive className="h-3 w-3" /> Read-only
                    </span>
                    {detail.prevListAlive && detail.prevListTitle ? (
                      <span className="h-6 inline-flex items-center border border-border-light bg-surface-subtle px-2 text-[11px] text-text-secondary">
                        From list: <strong className="ml-1 text-text-primary">{detail.prevListTitle}</strong>
                      </span>
                    ) : (
                      <span className="h-6 inline-flex items-center gap-1 border border-amber-200 bg-amber-50 px-2 text-[11px] text-amber-800">
                        <AlertTriangle className="h-3 w-3" />
                        {detail.prevListTitle
                          ? `Original list "${detail.prevListTitle}" deleted`
                          : 'Original list deleted'}
                      </span>
                    )}
                    {detail.card.archivedAt && (
                      <span className="text-[11px] text-text-muted">
                        Archived {formatRelativeTime(detail.card.archivedAt)}
                      </span>
                    )}
                  </div>
                  <h3 className="text-base font-bold text-text-primary break-words">
                    {detail.card.title}
                  </h3>
                </div>

                {/* Dates, Labels, Assignees */}
                {(detail.card.startDate ||
                  detail.card.dueDate ||
                  detail.cardLabels.length > 0 ||
                  detail.cardAssignees.length > 0) && (
                  <div className="flex flex-wrap items-start gap-4 border-y border-border-light py-3">
                    {detail.cardLabels.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1">
                          Labels
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {detail.cardLabels.map((cl) => {
                            const lb = labelMap.get(cl.labelId);
                            if (!lb) return null;
                            return (
                              <span
                                key={cl.labelId}
                                className={`h-6 inline-flex items-center px-2 text-[10px] font-bold uppercase ${
                                  isLightHex(lb.color) ? 'text-slate-900' : 'text-white'
                                }`}
                                style={{ backgroundColor: lb.color }}
                              >
                                {lb.name}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {detail.cardAssignees.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1">
                          Assignees
                        </p>
                        <div className="flex items-center gap-1">
                          {detail.cardAssignees.map((ca) => {
                            const mem = memberMap.get(ca.userId);
                            return (
                              <Avatar
                                key={ca.userId}
                                name={mem?.name ?? 'User'}
                                seed={ca.userId}
                                size="xs"
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {(detail.card.startDate || detail.card.dueDate) && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1">
                          Schedule
                        </p>
                        <span className="h-6 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle px-2 text-xs text-text-primary">
                          <Calendar className="h-3.5 w-3.5 text-text-secondary" />
                          {detail.card.startDate && detail.card.dueDate
                            ? `${formatShortDueDate(detail.card.startDate)} – ${formatShortDueDate(detail.card.dueDate)}`
                            : detail.card.dueDate
                              ? `Due ${formatShortDueDate(detail.card.dueDate)}`
                              : `Starts ${formatShortDueDate(detail.card.startDate!)}`}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Description */}
                <section className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                    <AlignLeft className="h-3.5 w-3.5 text-text-secondary" /> Description
                  </div>
                  {detail.card.description && detail.card.description.trim() ? (
                    <div className="border border-border-light bg-surface-subtle p-3 text-sm text-text-primary">
                      <SafeMarkdown content={detail.card.description} />
                    </div>
                  ) : (
                    <p className="text-xs text-text-muted">No description.</p>
                  )}
                </section>

                {/* Checklists */}
                {detail.taskLists.length > 0 && (
                  <section className="space-y-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                      <SquareCheckBig className="h-3.5 w-3.5 text-text-secondary" /> Checklists
                    </div>
                    {detail.taskLists.map((tl) => {
                      const tlTasks = detail.tasks.filter((t) => t.taskListId === tl.id);
                      const doneCount = tlTasks.filter((t) => t.isCompleted).length;
                      return (
                        <div key={tl.id} className="border border-border-light bg-surface-subtle p-3 space-y-2">
                          <div className="flex items-center justify-between text-xs font-semibold text-text-primary">
                            <span>{tl.name}</span>
                            <span className="text-[11px] font-medium text-text-muted tabular-nums">
                              {doneCount}/{tlTasks.length}
                            </span>
                          </div>
                          {tlTasks.length > 0 && (
                            <ul className="space-y-1">
                              {tlTasks.map((tk) => (
                                <li
                                  key={tk.id}
                                  className="flex items-center gap-2 text-xs text-text-primary"
                                >
                                  <CheckSquare
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      tk.isCompleted ? 'text-status-synced' : 'text-text-muted'
                                    }`}
                                  />
                                  <span className={tk.isCompleted ? 'line-through text-text-muted' : ''}>
                                    {tk.name}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </section>
                )}

                {/* Custom Fields (Read-Only) */}
                {(detail.customFieldGroups ?? []).length > 0 && (
                  <CardCustomFieldsSection
                    groups={detail.customFieldGroups ?? []}
                    fields={detail.customFields ?? []}
                    canWrite={false}
                    readOnly
                  />
                )}

                {/* Attachments (Read-Only) */}
                <CardAttachmentsSection
                  boardId={board.boardId}
                  cardId={detail.card.id}
                  isOnline={isOnline}
                  canWrite={false}
                  readOnly
                  preloadedAttachments={detail.attachments ?? []}
                />

                {/* Comments */}
                {detail.comments.length > 0 && (
                  <section className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                      <MessageSquare className="h-3.5 w-3.5 text-text-secondary" /> Comments (
                      {detail.comments.length})
                    </div>
                    <div className="space-y-2">
                      {detail.comments.map((cm) => {
                        const author = memberMap.get(cm.authorUserId);
                        return (
                          <div
                            key={cm.id}
                            className="border border-border-light bg-surface-subtle p-2.5 space-y-1"
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-semibold text-text-primary">
                                {author?.name ?? 'Member'}
                              </span>
                              <span className="text-text-muted">
                                {formatRelativeTime(cm.createdAt)}
                              </span>
                            </div>
                            <div className="text-xs text-text-primary">
                              <SafeMarkdown content={cm.body} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Restore / Delete Footer Actions */}
                {canWrite && (
                  <div className="border-t border-border-light pt-4 space-y-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                        Restore destination list
                      </label>
                      {board.lists.length === 0 ? (
                        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-2">
                          No active lists on this board. Create a list first to restore this card.
                        </p>
                      ) : (
                        <select
                          value={resolveRestoreListId(
                            detail.card.id,
                            detail.card.prevListId,
                            detail.prevListAlive,
                          )}
                          onChange={(e) =>
                            setRestoreTargetByCard((prev) => ({
                              ...prev,
                              [detail.card.id]: e.target.value,
                            }))
                          }
                          className="w-full h-9 border border-border-light bg-surface-modal px-2.5 text-xs text-text-primary focus:border-brand-action focus:outline-none"
                        >
                          {board.lists.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.title}
                              {detail.prevListAlive && detail.card.prevListId === l.id
                                ? ' (original list)'
                                : ''}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          !isOnline ||
                          board.lists.length === 0 ||
                          actionBusyCardId === detail.card.id
                        }
                        onClick={() =>
                          void handleRestore(
                            detail.card.id,
                            detail.card.prevListId,
                            detail.prevListAlive,
                          )
                        }
                        className="flex-1 h-9 inline-flex items-center justify-center gap-1.5 bg-brand-primary border border-brand-primary-hover px-3 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Restore to Board
                      </button>
                      <button
                        type="button"
                        disabled={!isOnline || actionBusyCardId === detail.card.id}
                        onClick={() =>
                          void handlePermanentDelete(detail.card.id, detail.card.title)
                        }
                        className="h-9 inline-flex items-center justify-center gap-1.5 border border-red-200 bg-red-50 px-3 text-xs font-medium text-status-danger hover:bg-red-100 disabled:opacity-50 cursor-pointer shadow-block-xs"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete Permanently
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : null}
          </div>
        ) : (
          /* ARCHIVED LIST VIEW */
          <>
            <div className="px-5 py-3 border-b border-border-light bg-surface-modal shrink-0">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search archived cards..."
                  disabled={!isOnline}
                  className="w-full h-8 border border-border-light bg-surface-subtle pl-8 pr-7 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:bg-surface-modal focus:outline-none disabled:opacity-50"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear archive search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2.5">
              {loading ? (
                <p className="text-xs text-text-muted">Loading archived cards...</p>
              ) : items.length === 0 ? (
                <div className="border border-dashed border-border-light bg-surface-subtle p-6 text-center space-y-1.5">
                  <Archive className="h-5 w-5 text-text-muted mx-auto" />
                  <p className="text-xs font-semibold text-text-primary">
                    {debouncedQuery ? 'No archived cards match your search' : 'No archived cards'}
                  </p>
                  <p className="text-[11px] text-text-muted">
                    Archive completed or inactive cards from their detail view to keep the board
                    focused.
                  </p>
                </div>
              ) : (
                <>
                  {items.map((item) => {
                    const busy = actionBusyCardId === item.card.id;
                    const needsTargetChoice = !item.prevListAlive;
                    return (
                      <div
                        key={item.card.id}
                        className="border border-border-light bg-surface-modal p-3 space-y-2 shadow-block-xs hover:border-slate-300"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedCardId(item.card.id)}
                            className="flex-1 text-left min-w-0 cursor-pointer group"
                          >
                            <p className="text-xs font-semibold text-text-primary group-hover:text-brand-primary break-words">
                              {item.card.title}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-text-muted">
                              {item.prevListAlive && item.prevListTitle ? (
                                <span>List: {item.prevListTitle}</span>
                              ) : (
                                <span className="text-amber-700 font-medium">
                                  Original list deleted
                                </span>
                              )}
                              {item.card.archivedAt && (
                                <span>· Archived {formatRelativeTime(item.card.archivedAt)}</span>
                              )}
                              {item.taskTotal > 0 && (
                                <span>
                                  · {item.taskCompleted}/{item.taskTotal} tasks
                                </span>
                              )}
                              {item.commentCount > 0 && (
                                <span>· {item.commentCount} comments</span>
                              )}
                            </div>
                          </button>
                        </div>

                        {item.labelIds.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {item.labelIds.map((lid) => {
                              const lb = labelMap.get(lid);
                              if (!lb) return null;
                              return (
                                <span
                                  key={lid}
                                  className={`px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                    isLightHex(lb.color) ? 'text-slate-900' : 'text-white'
                                  }`}
                                  style={{ backgroundColor: lb.color }}
                                >
                                  {lb.name}
                                </span>
                              );
                            })}
                          </div>
                        )}

                        {canWrite && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-border-light">
                            {needsTargetChoice && board.lists.length > 0 && (
                              <select
                                aria-label="Target list for restore"
                                value={resolveRestoreListId(
                                  item.card.id,
                                  item.card.prevListId,
                                  item.prevListAlive,
                                )}
                                onChange={(e) =>
                                  setRestoreTargetByCard((prev) => ({
                                    ...prev,
                                    [item.card.id]: e.target.value,
                                  }))
                                }
                                className="h-8 flex-1 min-w-[130px] border border-border-light bg-surface-subtle px-2 text-xs text-text-primary focus:border-brand-action focus:outline-none"
                              >
                                {board.lists.map((l) => (
                                  <option key={l.id} value={l.id}>
                                    Restore to: {l.title}
                                  </option>
                                ))}
                              </select>
                            )}
                            <button
                              type="button"
                              disabled={!isOnline || busy || board.lists.length === 0}
                              onClick={() =>
                                void handleRestore(
                                  item.card.id,
                                  item.card.prevListId,
                                  item.prevListAlive,
                                )
                              }
                              className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle hover:bg-surface-hover px-2.5 text-xs font-medium text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> Restore
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedCardId(item.card.id)}
                              className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-modal hover:bg-surface-hover px-2.5 text-xs font-medium text-text-secondary cursor-pointer shadow-block-xs"
                            >
                              Preview
                            </button>
                            <button
                              type="button"
                              disabled={!isOnline || busy}
                              onClick={() =>
                                void handlePermanentDelete(item.card.id, item.card.title)
                              }
                              aria-label={`Delete ${item.card.title} permanently`}
                              className="h-8 ml-auto inline-flex items-center gap-1 border border-red-200 bg-red-50 hover:bg-red-100 px-2.5 text-xs font-medium text-status-danger disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Delete
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {hasMore && nextCursor && (
                    <button
                      type="button"
                      disabled={loadingMore || !isOnline}
                      onClick={() => void fetchPage(nextCursor)}
                      className="w-full h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle hover:bg-surface-hover text-xs font-medium text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
                    >
                      {loadingMore ? 'Loading more...' : 'Load more archived cards'}
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
