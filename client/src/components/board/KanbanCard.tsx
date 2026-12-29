import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlignLeft, Calendar, Check, Clock, CloudUpload, Copy, MessageSquare } from 'lucide-react';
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
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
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
      <p className="text-[13.5px] font-semibold leading-snug text-text-primary break-words">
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
  onOpen,
  onDuplicate,
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
  canWrite: boolean;
  onOpen: (cardId: string) => void;
  onDuplicate?: (cardId: string) => Promise<void>;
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
          <CardBody card={card} meta={meta} />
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
      className={`group relative bg-surface-modal p-3 shadow-block-xs border border-border-light hover:border-brand-primary/70 hover:shadow-block-sm transition-shadow select-none ${
        canWrite ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
      }`}
    >
      {canWrite && onDuplicate && (
        <button
          type="button"
          aria-label={`Duplicate ${card.title}`}
          title="Duplicate card"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void onDuplicate(card.id);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
            }
          }}
          className="absolute top-2 right-2 z-10 h-7 w-7 inline-flex items-center justify-center border border-border-light bg-surface-modal text-text-secondary hover:text-text-primary hover:border-brand-primary opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 transition-opacity cursor-pointer shadow-block-xs"
        >
          <Copy className="h-3.5 w-3.5" />
        </button>
      )}
      <CardBody card={card} meta={meta} />
    </div>
  );
}

export function KanbanCardOverlay({
  card,
  meta,
}: {
  card: CardEntity;
  meta: CardDisplayMeta;
}) {
  return (
    <div className="w-[268px] bg-surface-modal p-3 shadow-block-lg border-2 border-brand-action pointer-events-none">
      <CardBody card={card} meta={meta} />
    </div>
  );
}
