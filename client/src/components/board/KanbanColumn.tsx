import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Archive, CheckCircle2, MoreHorizontal, Plus, Trash2, X } from 'lucide-react';
import type { CardEntity, ListEntity } from '../../types/board';
import { LIST_COLOR_PRESETS, getListPreset } from '../../ui/presets';
import { CardBody, KanbanCard, type CardDisplayMeta } from './KanbanCard';

/**
 * Blocky bright blue horizontal insertion indicator bar with square end-caps.
 */
function DropInsertionBar() {
  return (
    <div className="relative flex items-center py-0.5 pointer-events-none" aria-hidden="true">
      <span className="h-2 w-2 bg-brand-action shrink-0 -mr-0.5" />
      <div className="h-1 flex-1 bg-brand-action" />
      <span className="h-2 w-2 bg-brand-action shrink-0 -ml-0.5" />
    </div>
  );
}

const EMPTY_META: CardDisplayMeta = {
  labels: [],
  assignees: [],
  commentCount: 0,
  totalTasks: 0,
  completedTasks: 0,
  hasPendingSync: false,
  frontCustomFields: [],
};

export function KanbanColumn({
  list,
  cards,
  cardMetaMap,
  canWrite,
  dropIndicatorIndex,
  fullWidthMobile = false,
  onOpenCard,
  onCreateCard,
  onDuplicateCard,
  onArchiveCard,
  onDeleteCard,
  onRenameList,
  onChangeListColor,
  onToggleListDone,
  onArchiveListCards,
  onDeleteList,
}: {
  list: ListEntity;
  cards: CardEntity[];
  cardMetaMap: Map<string, CardDisplayMeta>;
  canWrite: boolean;
  dropIndicatorIndex: number | null;
  fullWidthMobile?: boolean;
  onOpenCard: (cardId: string) => void;
  onCreateCard: (listId: string, title: string) => Promise<void>;
  onDuplicateCard?: (cardId: string) => Promise<void>;
  onArchiveCard?: (cardId: string) => Promise<void>;
  onDeleteCard?: (cardId: string) => Promise<void>;
  onRenameList: (listId: string, title: string) => Promise<void>;
  onChangeListColor: (listId: string, color: string | null) => Promise<void>;
  onToggleListDone: (listId: string, isDone: boolean) => Promise<void>;
  onArchiveListCards: (listId: string, cardIds: string[]) => Promise<void>;
  onDeleteList: (listId: string) => Promise<void>;
}) {
  const preset = getListPreset(list.color);

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: `list:${list.id}`,
    disabled: !canWrite,
    data: {
      type: 'list',
      list,
    },
  });

  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(list.title);

  const [addingCard, setAddingCard] = useState(false);
  const [newCardTitle, setNewCardTitle] = useState('');
  const [creatingCard, setCreatingCard] = useState(false);

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setTitleDraft(list.title);
  }, [list.title]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  async function commitRename() {
    const trimmed = titleDraft.trim();
    setRenaming(false);
    if (!trimmed || trimmed === list.title) {
      setTitleDraft(list.title);
      return;
    }
    await onRenameList(list.id, trimmed);
  }

  async function handleAddCardSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = newCardTitle.trim();
    if (!trimmed || creatingCard) return;
    setCreatingCard(true);
    try {
      await onCreateCard(list.id, trimmed);
      setNewCardTitle('');
    } finally {
      setCreatingCard(false);
    }
  }

  // Empty dashed shell hint showing exactly where the dragged list will land
  if (isDragging) {
    return (
      <section
        ref={setNodeRef}
        data-kanban-column="true"
        style={{
          transform: CSS.Translate.toString(transform),
          transition,
        }}
        aria-label={`Drop zone for ${list.title}`}
        className={`${
          fullWidthMobile ? 'w-full' : 'w-[292px] shrink-0'
        } cursor-default relative p-3 flex flex-col max-h-full min-h-[160px] border-2 border-dashed border-brand-accent/80 bg-black/25`}
      >
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="border border-brand-accent/50 bg-bg-topbar-board/95 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-brand-accent shadow-block-xs">
            Drop &ldquo;{list.title}&rdquo; here
          </span>
        </div>
        {/* Invisible height-preserving mirror so the empty shell matches the dragged column's height */}
        <div className="opacity-0 pointer-events-none select-none overflow-hidden">
          <div className="h-7 mb-2.5" />
          <div className="space-y-2.5">
            {cards.map((card) => (
              <div key={card.id} className="p-3 border border-transparent">
                <CardBody
                  card={card}
                  meta={cardMetaMap.get(card.id) ?? EMPTY_META}
                  isDoneList={list.isDone}
                />
              </div>
            ))}
          </div>
          {canWrite && <div className="mt-2.5 h-8" />}
        </div>
      </section>
    );
  }

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
    backgroundColor: preset.surface,
  };

  return (
    <section
      ref={setNodeRef}
      data-kanban-column="true"
      style={style}
      className={`${
        fullWidthMobile ? 'w-full' : 'w-[292px] shrink-0'
      } cursor-default p-3 flex flex-col max-h-full shadow-block-md border border-border-light`}
    >
      {/* Column Header (Drag Handle) */}
      <div className="flex items-center justify-between gap-2 mb-2.5 px-0.5">
        <div
          {...(renaming ? {} : attributes)}
          {...(renaming ? {} : listeners)}
          className={`flex items-center gap-2 min-w-0 flex-1 h-7 ${
            canWrite && !renaming ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
        >
          <span
            className="h-2.5 w-2.5 shrink-0"
            style={{ backgroundColor: preset.dot }}
          />
          {renaming ? (
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitRename();
                if (e.key === 'Escape') {
                  setTitleDraft(list.title);
                  setRenaming(false);
                }
              }}
              autoFocus
              className="flex-1 min-w-0 h-7 border border-brand-action bg-surface-modal px-2 text-sm font-semibold text-text-primary focus:outline-none"
            />
          ) : (
            <h3
              onDoubleClick={() => {
                if (canWrite) setRenaming(true);
              }}
              className="text-sm font-semibold text-text-primary truncate"
            >
              {list.title}
            </h3>
          )}
          <span className="text-xs font-medium text-text-secondary tabular-nums shrink-0">
            {cards.length}
          </span>
          {list.isDone && (
            <span
              title="Done list — cards moved here are marked completed and can be bulk-archived"
              className="inline-flex items-center gap-1 border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800 shrink-0"
            >
              <CheckCircle2 className="h-3 w-3" />
              <span>Done</span>
            </span>
          )}
        </div>

        {canWrite && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label={`List actions for ${list.title}`}
              className="h-7 w-7 inline-flex items-center justify-center text-text-secondary hover:bg-black/10 hover:text-text-primary cursor-pointer"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-full mt-1 w-52 bg-surface-modal shadow-block-lg border border-border-light py-1.5 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setRenaming(true);
                  }}
                  className="w-full h-8 flex items-center px-3 text-left text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                >
                  Rename list
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void onToggleListDone(list.id, !list.isDone);
                  }}
                  className="w-full h-8 px-3 text-left text-xs font-medium text-text-primary hover:bg-surface-hover inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2
                    className={`h-3.5 w-3.5 shrink-0 ${
                      list.isDone ? 'text-emerald-700' : 'text-text-secondary'
                    }`}
                  />
                  <span>{list.isDone ? 'Unmark as Done list' : 'Mark as Done list'}</span>
                </button>

                {list.isDone && cards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      const label = cards.length === 1 ? 'card' : 'cards';
                      if (
                        window.confirm(
                          `Archive all ${cards.length} ${label} in "${list.title}"?`,
                        )
                      ) {
                        void onArchiveListCards(
                          list.id,
                          cards.map((c) => c.id),
                        );
                      }
                    }}
                    className="w-full h-8 px-3 text-left text-xs font-medium text-text-primary hover:bg-surface-hover inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="h-3.5 w-3.5 text-text-secondary shrink-0" />
                    <span>Archive all cards ({cards.length})</span>
                  </button>
                )}

                <div className="px-3 py-2 border-y border-border-light my-1">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-2">
                    List color
                  </p>
                  <div className="grid grid-cols-6 gap-2">
                    {LIST_COLOR_PRESETS.map((p) => {
                      const active = preset.hex.toUpperCase() === p.hex.toUpperCase();
                      return (
                        <button
                          key={p.hex}
                          type="button"
                          title={p.name}
                          onClick={() => {
                            setMenuOpen(false);
                            void onChangeListColor(list.id, p.hex);
                          }}
                          className={`h-6 w-6 border cursor-pointer transition-transform hover:scale-105 ${
                            active ? 'ring-2 ring-brand-action ring-offset-1' : ''
                          }`}
                          style={{ backgroundColor: p.hex, borderColor: p.border }}
                        />
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    if (window.confirm(`Delete list "${list.title}" and all cards inside it?`)) {
                      void onDeleteList(list.id);
                    }
                  }}
                  className="w-full h-8 px-3 text-left text-xs font-medium text-status-danger hover:bg-red-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete list
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Cards Stack */}
      <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <div className="flex-1 overflow-y-auto space-y-2.5 min-h-[16px] pr-0.5">
          {cards.map((card, idx) => {
            const meta = cardMetaMap.get(card.id) ?? EMPTY_META;
            return (
              <Fragment key={card.id}>
                {dropIndicatorIndex === idx && <DropInsertionBar />}
                <KanbanCard
                  card={card}
                  meta={meta}
                  canWrite={canWrite}
                  isDoneList={list.isDone}
                  onOpen={onOpenCard}
                  onDuplicate={onDuplicateCard}
                  onArchive={onArchiveCard}
                  onDelete={onDeleteCard}
                />
              </Fragment>
            );
          })}
          {dropIndicatorIndex !== null && dropIndicatorIndex >= cards.length && <DropInsertionBar />}
        </div>
      </SortableContext>

      {/* Inline Add Card Composer — hidden for viewers */}
      {canWrite && (
        <div className="mt-2.5 pt-0.5">
          {addingCard ? (
            <form onSubmit={handleAddCardSubmit} className="space-y-2">
              <textarea
                rows={3}
                value={newCardTitle}
                onChange={(e) => setNewCardTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleAddCardSubmit(e);
                  }
                  if (e.key === 'Escape') {
                    setAddingCard(false);
                    setNewCardTitle('');
                  }
                }}
                placeholder="Enter card title..."
                autoFocus
                className="w-full border-2 border-brand-action bg-surface-modal px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none resize-none shadow-block-xs"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={creatingCard || !newCardTitle.trim()}
                  className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
                >
                  Add card
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingCard(false);
                    setNewCardTitle('');
                  }}
                  aria-label="Cancel add card"
                  className="h-8 w-8 inline-flex items-center justify-center border border-black/10 bg-black/5 text-text-secondary hover:bg-black/10 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingCard(true)}
              className="w-full h-8 flex items-center gap-1.5 bg-surface-modal/65 hover:bg-surface-modal border border-border-light px-3 text-xs font-medium text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {cards.length > 0 ? 'Add another card' : 'Add a card'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * Floating DragOverlay preview when dragging an entire Kanban list column.
 */
export function KanbanColumnOverlay({
  list,
  cards,
  cardMetaMap,
}: {
  list: ListEntity;
  cards: CardEntity[];
  cardMetaMap: Map<string, CardDisplayMeta>;
}) {
  const preset = getListPreset(list.color);
  return (
    <div
      style={{ backgroundColor: preset.surface }}
      className="w-[292px] p-3 flex flex-col max-h-[75vh] overflow-hidden shadow-block-lg border-2 border-brand-action pointer-events-none"
    >
      <div className="flex items-center gap-2 mb-2.5 px-0.5 h-7">
        <span className="h-2.5 w-2.5 shrink-0" style={{ backgroundColor: preset.dot }} />
        <h3 className="text-sm font-semibold text-text-primary truncate">{list.title}</h3>
        <span className="text-xs font-medium text-text-secondary tabular-nums shrink-0">
          {cards.length}
        </span>
        {list.isDone && (
          <span className="inline-flex items-center gap-1 border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800 shrink-0">
            <CheckCircle2 className="h-3 w-3" />
            <span>Done</span>
          </span>
        )}
      </div>
      <div className="space-y-2.5 overflow-hidden">
        {cards.slice(0, 6).map((card) => (
          <div
            key={card.id}
            className={`p-3 shadow-block-xs border border-border-light ${
              list.isDone ? 'bg-surface-subtle/90 opacity-75' : 'bg-surface-modal'
            }`}
          >
            <CardBody
              card={card}
              meta={cardMetaMap.get(card.id) ?? EMPTY_META}
              isDoneList={list.isDone}
            />
          </div>
        ))}
        {cards.length > 6 && (
          <div className="text-center py-1 text-[11px] font-medium text-text-secondary">
            +{cards.length - 6} more cards
          </div>
        )}
      </div>
    </div>
  );
}
