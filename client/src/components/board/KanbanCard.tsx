import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlignLeft,
  Archive,
  Calendar,
  Check,
  Clock,
  CloudUpload,
  Copy,
  MessageSquare,
  MoreHorizontal,
  Trash2,
} from 'lucide-react';
import type { CardEntity, LabelEntity, MemberProfile } from '../../types/board';
import { formatShortDueDate, getDueStatus, isLightHex } from '../../ui/presets';
import { Avatar } from '../ui/Primitives';

export interface CardDisplayMeta {
  labels: LabelEntity[];
  assignees: MemberProfile[];
  commentCount: number;
  totalTasks: number;
  completedTasks: number;
  hasPendingSync: boolean;
  frontCustomFields?: Array<{ id: string; name: string; value: string }>;
}

export function CardBody({
  card,
  meta,
  isDoneList = false,
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
  isDoneList?: boolean;
}) {
  const dueStatus = card.dueDate ? getDueStatus(card.dueDate, card.isDueCompleted) : null;
  const dueClass =
    dueStatus === 'completed'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
      : dueStatus === 'overdue'
        ? 'bg-red-50 border-red-200 text-red-700'
        : dueStatus === 'soon'
          ? 'bg-amber-50 border-amber-200 text-amber-800'
          : 'bg-surface-subtle border-border-light text-text-secondary';

  const taskPct = meta.totalTasks > 0 ? Math.round((meta.completedTasks / meta.totalTasks) * 100) : 0;
  const allTasksDone = meta.totalTasks > 0 && meta.completedTasks === meta.totalTasks;
  const hasDesc = Boolean(card.description && card.description.trim().length > 0);
  const showFooter =
    Boolean(card.startDate) ||
    Boolean(card.dueDate) ||
    hasDesc ||
    meta.commentCount > 0 ||
    meta.assignees.length > 0 ||
    meta.hasPendingSync;

  return (
    <div className="space-y-2">
      {/* Labels */}
      {meta.labels.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {meta.labels.map((lb) => (
            <span
              key={lb.id}
              className={`px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide leading-tight ${
                isLightHex(lb.color) ? 'text-slate-900' : 'text-white'
              }`}
              style={{ backgroundColor: lb.color }}
            >
              {lb.name}
            </span>
          ))}
        </div>
      )}

      {/* Title */}
      <p
        className={`text-[13.5px] font-semibold leading-snug break-words ${
          isDoneList ? 'line-through text-text-secondary' : 'text-text-primary'
        }`}
      >
        {card.title}
      </p>

      {/* Front-of-card Custom Fields */}
      {meta.frontCustomFields && meta.frontCustomFields.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {meta.frontCustomFields.map((cf) => (
            <span
              key={cf.id}
              title={`${cf.name}: ${cf.value}`}
              className="inline-flex items-center gap-1 max-w-full border border-border-light bg-surface-subtle px-1.5 py-0.5 text-[11px] leading-tight"
            >
              <span className="text-text-muted shrink-0">{cf.name}:</span>
              <span className="font-medium text-text-primary truncate">{cf.value}</span>
            </span>
          ))}
        </div>
      )}

      {/* Checklist Progress Bar */}
      {meta.totalTasks > 0 && (
        <div className="flex items-center gap-2">
          <div className="flex-1 h-1.5 bg-slate-200 overflow-hidden">
            <div
              className={`h-full transition-all ${
                allTasksDone ? 'bg-status-synced' : 'bg-brand-action'
              }`}
              style={{ width: `${taskPct}%` }}
            />
          </div>
          <span
            className={`text-[11px] font-medium tabular-nums ${
              allTasksDone ? 'text-emerald-700' : 'text-text-secondary'
            }`}
          >
            {meta.completedTasks}/{meta.totalTasks}
          </span>
        </div>
      )}

      {/* Footer Metadata */}
      {showFooter && (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-secondary">
            {card.dueDate ? (
              <span
                className={`inline-flex items-center gap-1 border px-1.5 py-0.5 text-[11px] font-medium ${dueClass}`}
              >
                {dueStatus === 'completed' ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Clock className="h-3 w-3" />
                )}
                <span>
                  {card.startDate
                    ? `${formatShortDueDate(card.startDate)} – ${formatShortDueDate(card.dueDate)}`
                    : formatShortDueDate(card.dueDate)}
                  {dueStatus === 'overdue' ? ' · Overdue' : ''}
                </span>
              </span>
            ) : card.startDate ? (
              <span className="inline-flex items-center gap-1 border border-border-light bg-surface-subtle px-1.5 py-0.5 text-[11px] font-medium text-text-secondary">
                <Calendar className="h-3 w-3" />
                <span>Starts {formatShortDueDate(card.startDate)}</span>
              </span>
            ) : null}
            {hasDesc && (
              <span title="Has description" className="inline-flex items-center text-text-muted">
                <AlignLeft className="h-3.5 w-3.5" />
              </span>
            )}
            {meta.commentCount > 0 && (
              <span
                title={`${meta.commentCount} comments`}
                className="inline-flex items-center gap-1 text-text-secondary"
              >
                <MessageSquare className="h-3.5 w-3.5 text-text-muted" />
                <span>{meta.commentCount}</span>
              </span>
            )}
            {meta.hasPendingSync && (
              <span
                title="Queued offline — waiting to sync"
                className="inline-flex items-center text-status-offline"
              >
                <CloudUpload className="h-3.5 w-3.5" />
              </span>
            )}
          </div>

          {meta.assignees.length > 0 && (
            <div className="flex items-center gap-1 shrink-0">
              {meta.assignees.slice(0, 3).map((m) => (
                <Avatar key={m.userId} name={m.name} seed={m.userId} size="xs" />
              ))}
              {meta.assignees.length > 3 && (
                <span className="h-5 min-w-5 px-1 bg-slate-200 text-[9px] font-bold text-slate-700 flex items-center justify-center">
                  +{meta.assignees.length - 3}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function KanbanCard({
  card,
  meta,
  canWrite,
  isDoneList = false,
  onOpen,
  onDuplicate,
  onArchive,
  onDelete,
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
  canWrite: boolean;
  isDoneList?: boolean;
  onOpen: (cardId: string) => void;
  onDuplicate?: (cardId: string) => Promise<void>;
  onArchive?: (cardId: string) => Promise<void>;
  onDelete?: (cardId: string) => Promise<void>;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: card.id,
    disabled: !canWrite,
    data: {
      type: 'card',
      card,
      listId: card.listId,
    },
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const hasQuickActions = canWrite && Boolean(onDuplicate || onArchive || onDelete);

  useEffect(() => {
    if (isDragging && menuOpen) {
      setMenuOpen(false);
    }
  }, [isDragging, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;

    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const menuWidth = 160;
      const estimatedMenuHeight = 128;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < estimatedMenuHeight + 8 && rect.top > estimatedMenuHeight + 8;
      const top = openUpward ? Math.max(8, rect.top - estimatedMenuHeight - 4) : rect.bottom + 4;
      const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
      setMenuPos({ top, left });
    };

    updatePosition();

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    const onScrollOrResize = () => {
      setMenuOpen(false);
    };

    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuOpen]);

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  if (isDragging) {
    // Crisp dashed blocky shell placeholder while card is lifted
    return (
      <div
        ref={setNodeRef}
        style={style}
        className="border-2 border-dashed border-border-light bg-surface-subtle/70 p-3 min-h-[68px]"
      >
        <div className="opacity-0 pointer-events-none">
          <CardBody card={card} meta={meta} isDoneList={isDoneList} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onClick={() => onOpen(card.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(card.id);
        }
      }}
      className={`group relative p-3 shadow-block-xs border border-border-light hover:border-brand-primary/70 hover:shadow-block-sm transition-shadow select-none ${
        isDoneList ? 'bg-surface-subtle/90 opacity-75 hover:opacity-100' : 'bg-surface-modal'
      } ${canWrite ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
    >
      {hasQuickActions && (
        <button
          ref={triggerRef}
          type="button"
          aria-label={`Card actions for ${card.title}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Card actions"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((v) => !v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
            }
          }}
          className={`absolute top-2 right-2 z-10 h-7 w-7 inline-flex items-center justify-center border bg-surface-modal hover:text-text-primary hover:border-brand-primary transition-opacity cursor-pointer shadow-block-xs ${
            menuOpen
              ? 'opacity-100 border-brand-primary text-text-primary'
              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 border-border-light text-text-secondary'
          }`}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      )}

      {menuOpen &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Actions for ${card.title}`}
            style={{ position: 'fixed', top: menuPos.top, left: menuPos.left }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="w-40 bg-surface-modal shadow-block-lg border border-border-light py-1 z-50"
          >
            {onDuplicate && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void onDuplicate(card.id);
                }}
                className="w-full h-8 px-3 text-left text-xs font-medium text-text-primary hover:bg-surface-hover inline-flex items-center gap-2 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5 text-text-secondary shrink-0" />
                <span>Duplicate</span>
              </button>
            )}
            {onArchive && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void onArchive(card.id);
                }}
                className="w-full h-8 px-3 text-left text-xs font-medium text-text-primary hover:bg-surface-hover inline-flex items-center gap-2 cursor-pointer"
              >
                <Archive className="h-3.5 w-3.5 text-text-secondary shrink-0" />
                <span>Archive</span>
              </button>
            )}
            {onDelete && (
              <>
                {(onDuplicate || onArchive) && (
                  <div className="border-t border-border-light my-1" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    if (window.confirm(`Delete card "${card.title}"?`)) {
                      void onDelete(card.id);
                    }
                  }}
                  className="w-full h-8 px-3 text-left text-xs font-medium text-status-danger hover:bg-red-50 inline-flex items-center gap-2 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Delete</span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )}

      <CardBody card={card} meta={meta} isDoneList={isDoneList} />
    </div>
  );
}

export function KanbanCardOverlay({
  card,
  meta,
  isDoneList = false,
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
  isDoneList?: boolean;
}) {
  return (
    <div
      className={`w-[268px] p-3 shadow-block-lg border-2 border-brand-action pointer-events-none ${
        isDoneList ? 'bg-surface-subtle/95' : 'bg-surface-modal'
      }`}
    >
      <CardBody card={card} meta={meta} isDoneList={isDoneList} />
    </div>
  );
}
