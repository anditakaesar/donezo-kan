import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type RefObject,
} from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  AlignLeft,
  Archive,
  ArrowRightLeft,
  ArrowUpRight,
  Calendar,
  Check,
  CheckSquare,
  Copy,
  Download,
  ExternalLink,
  GripVertical,
  History,
  ImagePlus,
  LayoutList,
  Link2,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  SquareCheckBig,
  Tag,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { User } from '../../types/auth';
import type {
  BoardSnapshot,
  CardActivityCategory,
  CardActivityEntity,
  CardAttachmentEntity,
  CardEntity,
  LabelEntity,
  MemberProfile,
  TaskEntity,
  TaskListEntity,
} from '../../types/board';
import type { MutableOpType, OpPayloadMap } from '../../types/sync';
import { DEFAULT_GAP, computeInsertPosition, positionAtBottom, sortByPosition } from '../../sync/position';
import { formatCardActivity, type ActivityIconKind } from '../../ui/activityFormat';
import {
  INLINE_IMAGE_ACCEPT_ATTR,
  buildInlineImageMarkdown,
  extractPastedImageFiles,
  normalizeInlineImageFile,
  validateInlineImageFile,
} from '../../ui/attachments';
import { SafeMarkdown } from '../../ui/markdown';
import {
  LABEL_COLOR_PRESETS,
  formatRelativeTime,
  formatShortDueDate,
  getDueStatus,
  isLightHex,
} from '../../ui/presets';
import { Avatar } from '../ui/Primitives';
import { CardAttachmentsSection } from './CardAttachmentsSection';
import { CardCustomFieldsSection } from './CardCustomFieldsSection';

type EnqueueFn = <T extends MutableOpType>(type: T, payload: OpPayloadMap[T]) => Promise<unknown>;

type ActivePopover = 'none' | 'labels' | 'members' | 'dueDate' | 'taskList' | 'customField';
type BottomTab = 'comments' | 'actions';

const ACTIVITY_CATEGORIES: Array<{ value: CardActivityCategory; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'moves', label: 'Moves' },
  { value: 'comments', label: 'Comments' },
  { value: 'changes', label: 'Changes' },
];

function ActivityKindIcon({ kind }: { kind: ActivityIconKind }) {
  const cls = 'h-3.5 w-3.5 text-text-muted shrink-0';
  switch (kind) {
    case 'created':
      return <Plus className={cls} />;
    case 'moved':
      return <ArrowRightLeft className={cls} />;
    case 'archived':
      return <Archive className={cls} />;
    case 'unarchived':
      return <RotateCcw className={cls} />;
    case 'comment':
      return <MessageSquare className={cls} />;
    case 'date':
      return <Calendar className={cls} />;
    case 'assignee':
      return <Users className={cls} />;
    case 'label':
      return <Tag className={cls} />;
    case 'checklist':
      return <CheckSquare className={cls} />;
    case 'attachment':
      return <Paperclip className={cls} />;
    case 'edited':
    default:
      return <Pencil className={cls} />;
  }
}

function SortableTaskRow({
  task,
  members,
  otherCards,
  canWrite,
  onToggle,
  onRename,
  onAssign,
  onLinkCard,
  onDelete,
  onOpenLinkedCard,
}: {
  task: TaskEntity;
  members: MemberProfile[];
  otherCards: CardEntity[];
  canWrite: boolean;
  onToggle: (task: TaskEntity) => Promise<unknown>;
  onRename: (task: TaskEntity, name: string) => Promise<unknown>;
  onAssign: (task: TaskEntity, userId: string | null) => Promise<unknown>;
  onLinkCard: (task: TaskEntity, linkedCardId: string | null) => Promise<unknown>;
  onDelete: (task: TaskEntity) => Promise<unknown>;
  onOpenLinkedCard: (cardId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `task:${task.id}`,
    disabled: !canWrite,
    data: { type: 'task', task },
  });

  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(task.name);
  const [menu, setMenu] = useState<'none' | 'assignee' | 'link'>('none');
  const [linkSearch, setLinkSearch] = useState('');

  useEffect(() => {
    setNameDraft(task.name);
  }, [task.name]);

  const assignee = members.find((m) => m.userId === task.assigneeUserId);
  const linkedCard = otherCards.find((c) => c.id === task.linkedCardId);

  const filteredCards = useMemo(() => {
    const q = linkSearch.trim().toLowerCase();
    if (!q) return otherCards.slice(0, 12);
    return otherCards.filter((c) => c.title.toLowerCase().includes(q)).slice(0, 12);
  }, [otherCards, linkSearch]);

  async function commitRename() {
    const trimmed = nameDraft.trim();
    setEditing(false);
    if (!trimmed || trimmed === task.name) {
      setNameDraft(task.name);
      return;
    }
    await onRename(task, trimmed);
  }

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`group relative flex items-center gap-2 px-2 py-1.5 hover:bg-surface-subtle transition-colors ${
        isDragging ? 'opacity-50 bg-surface-subtle border border-dashed border-slate-400' : ''
      }`}
    >
      {canWrite && (
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag task"
          className="h-7 w-5 inline-flex items-center justify-center text-text-muted opacity-0 group-hover:opacity-100 hover:text-text-primary cursor-grab active:cursor-grabbing shrink-0"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      )}

      <input
        type="checkbox"
        checked={task.isCompleted}
        disabled={!canWrite}
        onChange={() => void onToggle(task)}
        className="h-4 w-4 accent-brand-primary cursor-pointer disabled:cursor-default shrink-0"
      />

      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-2">
        {editing ? (
          <input
            type="text"
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename();
              if (e.key === 'Escape') {
                setNameDraft(task.name);
                setEditing(false);
              }
            }}
            autoFocus
            className="flex-1 min-w-[140px] h-7 border border-brand-action bg-surface-modal px-2 text-xs text-text-primary focus:outline-none"
          />
        ) : (
          <span
            onClick={() => {
              if (canWrite) setEditing(true);
            }}
            className={`text-xs leading-snug break-words ${
              task.isCompleted ? 'line-through text-text-muted' : 'text-text-primary'
            } ${canWrite ? 'cursor-text' : ''}`}
          >
            {task.name}
          </span>
        )}

        {linkedCard && (
          <button
            type="button"
            onClick={() => onOpenLinkedCard(linkedCard.id)}
            className="h-6 inline-flex items-center gap-1 bg-teal-50 border border-teal-200 px-2 text-[11px] font-medium text-teal-800 hover:bg-teal-100 cursor-pointer max-w-[220px]"
            title={`Open linked card: ${linkedCard.title}`}
          >
            <ArrowUpRight className="h-3 w-3 shrink-0" />
            <span className="truncate">Card: {linkedCard.title}</span>
          </button>
        )}
      </div>

      {/* Right actions & assignee — uniform h-7 icon buttons */}
      <div className="flex items-center gap-1 shrink-0">
        {canWrite && (
          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <button
              type="button"
              title="Assign board member to task"
              onClick={() => setMenu((m) => (m === 'assignee' ? 'none' : 'assignee'))}
              className="h-7 w-7 inline-flex items-center justify-center border border-transparent hover:border-border-light hover:bg-surface-modal text-text-secondary hover:text-text-primary cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Link same-board card"
              onClick={() => {
                setLinkSearch('');
                setMenu((m) => (m === 'link' ? 'none' : 'link'));
              }}
              className="h-7 w-7 inline-flex items-center justify-center border border-transparent hover:border-border-light hover:bg-surface-modal text-text-secondary hover:text-text-primary cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Delete task"
              onClick={() => void onDelete(task)}
              className="h-7 w-7 inline-flex items-center justify-center border border-transparent hover:border-red-200 hover:bg-red-50 text-text-secondary hover:text-status-danger cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {assignee && (
          <button
            type="button"
            disabled={!canWrite}
            onClick={() => setMenu((m) => (m === 'assignee' ? 'none' : 'assignee'))}
            title={`Assigned to ${assignee.name}`}
            className="cursor-pointer disabled:cursor-default"
          >
            <Avatar name={assignee.name} seed={assignee.userId} size="xs" />
          </button>
        )}
      </div>

      {/* Task Assignee Popover */}
      {menu === 'assignee' && canWrite && (
        <div className="absolute right-0 top-full mt-1 w-56 bg-surface-modal shadow-block-lg border border-border-light p-2 z-30">
          <div className="flex items-center justify-between px-1.5 pb-1.5 border-b border-border-light mb-1">
            <span className="text-[11px] font-semibold text-text-primary">Task Assignee</span>
            <button
              type="button"
              onClick={() => setMenu('none')}
              className="h-6 w-6 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto space-y-0.5">
            {task.assigneeUserId && (
              <button
                type="button"
                onClick={() => {
                  setMenu('none');
                  void onAssign(task, null);
                }}
                className="w-full h-8 flex items-center px-2 text-left text-xs text-status-danger hover:bg-red-50 cursor-pointer"
              >
                Unassign
              </button>
            )}
            {members.map((m) => {
              const selected = task.assigneeUserId === m.userId;
              return (
                <button
                  key={m.userId}
                  type="button"
                  onClick={() => {
                    setMenu('none');
                    void onAssign(task, selected ? null : m.userId);
                  }}
                  className="w-full h-8 flex items-center justify-between gap-2 px-2 text-xs hover:bg-surface-hover cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Avatar name={m.name} seed={m.userId} size="xs" />
                    <span className="truncate">{m.name}</span>
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 text-brand-primary shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Same-Board Linked Card Popover */}
      {menu === 'link' && canWrite && (
        <div className="absolute right-0 top-full mt-1 w-64 bg-surface-modal shadow-block-lg border border-border-light p-2 z-30">
          <div className="flex items-center justify-between px-1.5 pb-1.5 border-b border-border-light mb-1.5">
            <span className="text-[11px] font-semibold text-text-primary">Link Same-Board Card</span>
            <button
              type="button"
              onClick={() => setMenu('none')}
              className="h-6 w-6 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            type="text"
            value={linkSearch}
            onChange={(e) => setLinkSearch(e.target.value)}
            placeholder="Search cards on this board..."
            autoFocus
            className="w-full h-8 border border-border-light px-2 text-xs mb-1.5 focus:border-brand-action focus:outline-none"
          />
          <div className="max-h-44 overflow-y-auto space-y-0.5">
            {task.linkedCardId && (
              <button
                type="button"
                onClick={() => {
                  setMenu('none');
                  void onLinkCard(task, null);
                }}
                className="w-full h-8 flex items-center px-2 text-left text-xs text-status-danger hover:bg-red-50 cursor-pointer"
              >
                Remove linked card
              </button>
            )}
            {filteredCards.length === 0 ? (
              <p className="px-2 py-2 text-[11px] text-text-muted">No other cards on this board.</p>
            ) : (
              filteredCards.map((c) => {
                const selected = task.linkedCardId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setMenu('none');
                      void onLinkCard(task, selected ? null : c.id);
                    }}
                    className="w-full h-8 flex items-center justify-between gap-2 px-2 text-left text-xs hover:bg-surface-hover cursor-pointer"
                  >
                    <span className="truncate">{c.title}</span>
                    {selected && <Check className="h-3.5 w-3.5 text-brand-primary shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SortableChecklistBlock({
  taskList,
  tasks,
  members,
  otherCards,
  canWrite,
  onRenameTaskList,
  onDeleteTaskList,
  onAddTask,
  onToggleTask,
  onRenameTask,
  onAssignTask,
  onLinkTaskCard,
  onDeleteTask,
  onOpenLinkedCard,
}: {
  taskList: TaskListEntity;
  tasks: TaskEntity[];
  members: MemberProfile[];
  otherCards: CardEntity[];
  canWrite: boolean;
  onRenameTaskList: (tl: TaskListEntity, name: string) => Promise<unknown>;
  onDeleteTaskList: (tl: TaskListEntity) => Promise<unknown>;
  onAddTask: (taskListId: string, name: string) => Promise<unknown>;
  onToggleTask: (task: TaskEntity) => Promise<unknown>;
  onRenameTask: (task: TaskEntity, name: string) => Promise<unknown>;
  onAssignTask: (task: TaskEntity, userId: string | null) => Promise<unknown>;
  onLinkTaskCard: (task: TaskEntity, linkedCardId: string | null) => Promise<unknown>;
  onDeleteTask: (task: TaskEntity) => Promise<unknown>;
  onOpenLinkedCard: (cardId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `taskList:${taskList.id}`,
    disabled: !canWrite,
    data: { type: 'taskList', taskList },
  });

  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(taskList.name);
  const [addingTask, setAddingTask] = useState(false);
  const [newTaskName, setNewTaskName] = useState('');

  useEffect(() => {
    setNameDraft(taskList.name);
  }, [taskList.name]);

  const completed = tasks.filter((t) => t.isCompleted).length;
  const pct = tasks.length > 0 ? Math.round((completed / tasks.length) * 100) : 0;

  async function commitRename() {
    const trimmed = nameDraft.trim();
    setRenaming(false);
    if (!trimmed || trimmed === taskList.name) {
      setNameDraft(taskList.name);
      return;
    }
    await onRenameTaskList(taskList, trimmed);
  }

  async function handleAddTaskSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = newTaskName.trim();
    if (!trimmed) return;
    await onAddTask(taskList.id, trimmed);
    setNewTaskName('');
  }

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`space-y-2 ${isDragging ? 'opacity-50' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {canWrite && (
            <button
              type="button"
              {...attributes}
              {...listeners}
              aria-label="Drag checklist"
              className="h-7 w-5 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-grab active:cursor-grabbing shrink-0"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </button>
          )}
          <SquareCheckBig className="h-4 w-4 text-text-secondary shrink-0" />
          {renaming ? (
            <input
              type="text"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => void commitRename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitRename();
                if (e.key === 'Escape') {
                  setNameDraft(taskList.name);
                  setRenaming(false);
                }
              }}
              autoFocus
              className="flex-1 h-8 border border-brand-action px-2 text-sm font-semibold text-text-primary focus:outline-none"
            />
          ) : (
            <h4
              onClick={() => {
                if (canWrite) setRenaming(true);
              }}
              className={`text-sm font-semibold text-text-primary truncate ${
                canWrite ? 'cursor-text hover:underline' : ''
              }`}
            >
              {taskList.name}
            </h4>
          )}
        </div>

        {canWrite && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Delete checklist "${taskList.name}"?`)) {
                void onDeleteTaskList(taskList);
              }
            }}
            className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-3 text-xs font-medium text-text-secondary hover:border-red-200 hover:bg-red-50 hover:text-status-danger cursor-pointer shrink-0 shadow-block-xs"
          >
            Delete
          </button>
        )}
      </div>

      {/* Progress Bar */}
      <div className="flex items-center gap-2.5">
        <div className="flex-1 h-1.5 bg-slate-200 overflow-hidden">
          <div
            className={`h-full transition-all ${
              tasks.length > 0 && completed === tasks.length ? 'bg-status-synced' : 'bg-brand-action'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="text-[11px] font-medium text-text-secondary tabular-nums">
          {completed}/{tasks.length}
        </span>
      </div>

      {/* Sortable Tasks */}
      <SortableContext items={tasks.map((t) => `task:${t.id}`)} strategy={verticalListSortingStrategy}>
        <div className="space-y-0.5">
          {tasks.map((task) => (
            <SortableTaskRow
              key={task.id}
              task={task}
              members={members}
              otherCards={otherCards}
              canWrite={canWrite}
              onToggle={onToggleTask}
              onRename={onRenameTask}
              onAssign={onAssignTask}
              onLinkCard={onLinkTaskCard}
              onDelete={onDeleteTask}
              onOpenLinkedCard={onOpenLinkedCard}
            />
          ))}
        </div>
      </SortableContext>

      {/* Inline Add Task — uniform h-8 */}
      {canWrite && (
        <div className="pl-2">
          {addingTask ? (
            <form onSubmit={handleAddTaskSubmit} className="flex items-center gap-2 pt-1">
              <input
                type="text"
                value={newTaskName}
                onChange={(e) => setNewTaskName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setAddingTask(false);
                    setNewTaskName('');
                  }
                }}
                placeholder="Add a task..."
                autoFocus
                className="flex-1 h-8 border border-brand-action bg-surface-modal px-2.5 text-xs text-text-primary focus:outline-none shadow-block-xs"
              />
              <button
                type="submit"
                disabled={!newTaskName.trim()}
                className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
              >
                Add
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingTask(false);
                  setNewTaskName('');
                }}
                aria-label="Cancel add task"
                className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-text-secondary hover:bg-surface-hover cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAddingTask(true)}
              className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle px-3 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer shadow-block-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Add another task
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function CardDetailModal({
  board,
  cardId,
  currentUser,
  isOnline,
  onClose,
  onSelectCard,
  onDuplicateCard,
  onOpenBaseGroupsModal,
  enqueueOp,
}: {
  board: BoardSnapshot;
  cardId: string;
  currentUser: User;
  isOnline: boolean;
  onClose: () => void;
  onSelectCard: (nextCardId: string) => void;
  onDuplicateCard?: (sourceCardId: string) => Promise<void>;
  onOpenBaseGroupsModal?: () => void;
  enqueueOp: EnqueueFn;
}) {
  const card = board.cards.find((c) => c.id === cardId);
  const canWrite = board.effectiveRole === 'owner' || board.effectiveRole === 'editor';
  const isOwner = board.effectiveRole === 'owner';
  const canComment = board.canComment || canWrite;

  // Title editing
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(card?.title ?? '');
  const [duplicatingCard, setDuplicatingCard] = useState(false);

  // Markdown Description editing & inline image uploads
  const [editingDesc, setEditingDesc] = useState(false);
  const [descTab, setDescTab] = useState<'write' | 'preview'>('write');
  const [descDraft, setDescDraft] = useState(card?.description ?? '');
  const [descUploadingCount, setDescUploadingCount] = useState(0);
  const [descUploadError, setDescUploadError] = useState<string | null>(null);
  const [descDragActive, setDescDragActive] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const descSectionRef = useRef<HTMLElement>(null);
  const descImageInputRef = useRef<HTMLInputElement>(null);
  const triggerAttachmentUploadRef = useRef<(() => void) | null>(null);
  const [attachmentsRefreshSeq, setAttachmentsRefreshSeq] = useState(0);
  const [inlineLightbox, setInlineLightbox] = useState<{ src: string; alt: string } | null>(null);

  // Right sidebar popovers
  const [popover, setPopover] = useState<ActivePopover>('none');

  // Add Custom Field Group popover state
  const [selectedBaseGroupId, setSelectedBaseGroupId] = useState<string>('');
  const [newCustomGroupTitle, setNewCustomGroupTitle] = useState('');

  // Labels popover state
  const [labelSearch, setLabelSearch] = useState('');
  const [creatingLabel, setCreatingLabel] = useState(false);
  const [editingLabel, setEditingLabel] = useState<LabelEntity | null>(null);
  const [labelNameDraft, setLabelNameDraft] = useState('');
  const [labelColorDraft, setLabelColorDraft] = useState(LABEL_COLOR_PRESETS[0].hex);

  // Assignees popover state
  const [memberSearch, setMemberSearch] = useState('');

  // Dates popover state (start date + due date)
  const [startDateDraft, setStartDateDraft] = useState('');
  const [dueDateDraft, setDueDateDraft] = useState('');
  const [dueTimeDraft, setDueTimeDraft] = useState('17:00');
  const [dueCompletedDraft, setDueCompletedDraft] = useState(false);
  const [datesError, setDatesError] = useState<string | null>(null);

  // Task list creation popover state
  const [newTaskListName, setNewTaskListName] = useState('Checklist');

  // Comments & Action History tabs state
  const [bottomTab, setBottomTab] = useState<BottomTab>('comments');
  const [commentDraft, setCommentDraft] = useState('');
  const [commentUploadingCount, setCommentUploadingCount] = useState(0);
  const [commentUploadError, setCommentUploadError] = useState<string | null>(null);
  const [commentDragActive, setCommentDragActive] = useState(false);
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [editCommentUploadingCount, setEditCommentUploadingCount] = useState(0);
  const editCommentTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Action history (online-only REST, manual refresh)
  const [activityCategory, setActivityCategory] = useState<CardActivityCategory>('all');
  const [activities, setActivities] = useState<CardActivityEntity[]>([]);
  const [activitiesHasMore, setActivitiesHasMore] = useState(false);
  const [activitiesNextCursor, setActivitiesNextCursor] = useState<string | null>(null);
  const [activitiesLoading, setActivitiesLoading] = useState(false);
  const [activitiesLoadingMore, setActivitiesLoadingMore] = useState(false);
  const [activitiesError, setActivitiesError] = useState<string | null>(null);
  const activitiesAbortRef = useRef<AbortController | null>(null);

  const loadActivities = useCallback(
    async (opts?: { cursor?: string; category?: CardActivityCategory }) => {
      if (!isOnline) return;
      const targetCategory = opts?.category ?? activityCategory;
      const isLoadMore = Boolean(opts?.cursor);

      if (!isLoadMore) {
        activitiesAbortRef.current?.abort();
        const ctrl = new AbortController();
        activitiesAbortRef.current = ctrl;
        setActivitiesLoading(true);
        setActivitiesError(null);
        try {
          const res = await defaultApiClient.listCardActivities(
            board.boardId,
            cardId,
            { category: targetCategory, limit: 25 },
            ctrl.signal,
          );
          if (ctrl.signal.aborted) return;
          setActivities(res.activities);
          setActivitiesHasMore(res.hasMore);
          setActivitiesNextCursor(res.nextCursor ?? null);
        } catch (err) {
          if (ctrl.signal.aborted) return;
          setActivitiesError(
            err instanceof ApiError ? err.message : 'Failed to load action history.',
          );
        } finally {
          if (!ctrl.signal.aborted) setActivitiesLoading(false);
        }
        return;
      }

      setActivitiesLoadingMore(true);
      setActivitiesError(null);
      try {
        const res = await defaultApiClient.listCardActivities(board.boardId, cardId, {
          category: targetCategory,
          limit: 25,
          cursor: opts?.cursor,
        });
        setActivities((prev) => [...prev, ...res.activities]);
        setActivitiesHasMore(res.hasMore);
        setActivitiesNextCursor(res.nextCursor ?? null);
      } catch (err) {
        setActivitiesError(
          err instanceof ApiError ? err.message : 'Failed to load more action history.',
        );
      } finally {
        setActivitiesLoadingMore(false);
      }
    },
    [board.boardId, cardId, isOnline, activityCategory],
  );

  // Reset bottom tab & cached activity list when navigating to another card.
  useEffect(() => {
    activitiesAbortRef.current?.abort();
    setBottomTab('comments');
    setActivityCategory('all');
    setActivities([]);
    setActivitiesHasMore(false);
    setActivitiesNextCursor(null);
    setActivitiesError(null);
    setActivitiesLoading(false);
    setActivitiesLoadingMore(false);
    return () => {
      activitiesAbortRef.current?.abort();
    };
  }, [cardId]);

  // Fetch page 1 when the user switches to the Actions tab or changes category (manual refresh only while open).
  useEffect(() => {
    if (bottomTab !== 'actions' || !isOnline) return;
    void loadActivities({ category: activityCategory });
  }, [bottomTab, activityCategory, isOnline, loadActivities]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inlineLightbox) {
          setInlineLightbox(null);
        } else if (popover !== 'none') {
          setPopover('none');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inlineLightbox, popover, onClose]);

  const mountedRef = useRef(true);
  const activeCardIdRef = useRef(cardId);
  activeCardIdRef.current = cardId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset all per-card drafts, upload states, and popovers ONLY when navigating to a different card.
  useEffect(() => {
    setTitleDraft(card?.title ?? '');
    setDescDraft(card?.description ?? '');
    setEditingTitle(false);
    setEditingDesc(false);
    setPopover('none');
    setDatesError(null);
    setCommentDraft('');
    setEditingCommentId(null);
    setEditingCommentBody('');
    setDescUploadingCount(0);
    setCommentUploadingCount(0);
    setEditCommentUploadingCount(0);
    setDescUploadError(null);
    setCommentUploadError(null);
    setDescDragActive(false);
    setCommentDragActive(false);
    setInlineLightbox(null);
  }, [cardId]);

  // Keep drafts synchronized with remote updates ONLY while the user is not actively editing that field.
  useEffect(() => {
    if (!card || editingTitle) return;
    setTitleDraft(card.title);
  }, [card?.id, card?.title, editingTitle]);

  useEffect(() => {
    if (!card || editingDesc || descUploadingCount > 0) return;
    setDescDraft(card.description ?? '');
  }, [card?.id, card?.description, editingDesc, descUploadingCount]);

  useEffect(() => {
    if (!card || popover === 'dueDate') return;
    if (card.startDate) {
      const sd = new Date(card.startDate);
      if (!Number.isNaN(sd.getTime())) {
        const yyyy = sd.getFullYear();
        const mm = String(sd.getMonth() + 1).padStart(2, '0');
        const dd = String(sd.getDate()).padStart(2, '0');
        setStartDateDraft(`${yyyy}-${mm}-${dd}`);
      } else {
        setStartDateDraft('');
      }
    } else {
      setStartDateDraft('');
    }
    if (card.dueDate) {
      const d = new Date(card.dueDate);
      if (!Number.isNaN(d.getTime())) {
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const min = String(d.getMinutes()).padStart(2, '0');
        setDueDateDraft(`${yyyy}-${mm}-${dd}`);
        setDueTimeDraft(`${hh}:${min}`);
      }
    } else {
      setDueDateDraft('');
      setDueTimeDraft('17:00');
    }
    setDueCompletedDraft(card.isDueCompleted);
  }, [card?.id, card?.startDate, card?.dueDate, card?.isDueCompleted, popover]);

  if (!card) {
    return null;
  }

  const attachedLabelIds = new Set(
    board.cardLabels.filter((cl) => cl.cardId === card.id).map((cl) => cl.labelId),
  );
  const attachedLabels = board.labels.filter((lb) => attachedLabelIds.has(lb.id));

  const assignedUserIds = new Set(
    board.cardAssignees.filter((ca) => ca.cardId === card.id).map((ca) => ca.userId),
  );
  const assignedMembers = board.members.filter((m) => assignedUserIds.has(m.userId));
  const isSelfAssigned = assignedUserIds.has(currentUser.id);

  const cardTaskLists = sortByPosition(board.taskLists.filter((tl) => tl.cardId === card.id));
  const otherCards = board.cards.filter((c) => c.id !== card.id);
  const cardComments = board.comments.filter((cm) => cm.cardId === card.id);

  const memberById = new Map(board.members.map((m) => [m.userId, m]));

  // --- Handlers ---

  async function commitTitle() {
    if (!card) return;
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === card.title) {
      setTitleDraft(card.title);
      return;
    }
    await enqueueOp('CARD_UPDATED', { cardId: card.id, title: trimmed });
  }

  function insertMarkdownSyntax(before: string, after = '', placeholder = '') {
    const el = descRef.current;
    if (!el) {
      setDescDraft((prev) => `${prev}${before}${placeholder}${after}`);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = descDraft.slice(start, end) || placeholder;
    const next = descDraft.slice(0, start) + before + selected + after + descDraft.slice(end);
    setDescDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorPos = start + before.length + selected.length;
      el.setSelectionRange(cursorPos, cursorPos);
    });
  }

  async function uploadInlineImagesIntoDraft(opts: {
    files: File[];
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    setDraft: React.Dispatch<React.SetStateAction<string>>;
    setUploadingCount: React.Dispatch<React.SetStateAction<number>>;
    setError: React.Dispatch<React.SetStateAction<string | null>>;
  }) {
    if (!card || opts.files.length === 0) return;
    if (!canWrite) {
      opts.setError('Only board editors and owners can attach images.');
      return;
    }
    if (!isOnline) {
      opts.setError('Connect to the internet to upload pasted or dropped images.');
      return;
    }

    opts.setError(null);
    const validEntries: Array<{ file: File; placeholder: string }> = [];
    const errors: string[] = [];

    for (const rawFile of opts.files) {
      const normalized = normalizeInlineImageFile(rawFile);
      const err = validateInlineImageFile(normalized);
      if (err) {
        errors.push(err);
        continue;
      }
      const token = Math.random().toString(36).slice(2, 8);
      const safeLabel = normalized.name.replace(/[[\]\r\n]/g, '');
      validEntries.push({
        file: normalized,
        placeholder: `![Uploading ${safeLabel} (${token})...]()`,
      });
    }

    if (errors.length > 0) {
      opts.setError(errors.join(' '));
    }
    if (validEntries.length === 0) return;

    const combinedPlaceholders = validEntries.map((v) => v.placeholder).join('\n');
    const el = opts.textareaRef.current;
    const selStart = el ? el.selectionStart : null;
    const selEnd = el ? el.selectionEnd : null;

    opts.setDraft((prev) => {
      if (selStart === null || selEnd === null) {
        return prev.trim().length > 0 ? `${prev}\n\n${combinedPlaceholders}` : combinedPlaceholders;
      }
      const before = prev.slice(0, selStart);
      const after = prev.slice(selEnd);
      const lead = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
      const trail = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
      return `${before}${lead}${combinedPlaceholders}${trail}${after}`;
    });

    const targetCardId = card.id;
    const isStillTargetCard = () => mountedRef.current && activeCardIdRef.current === targetCardId;

    opts.setUploadingCount((c) => c + validEntries.length);
    let anyUploaded = false;

    for (const entry of validEntries) {
      if (!isStillTargetCard()) {
        return;
      }
      try {
        const { attachment } = await defaultApiClient.uploadCardAttachment(
          board.boardId,
          targetCardId,
          entry.file,
        );
        if (!isStillTargetCard()) {
          return;
        }
        const markdown = buildInlineImageMarkdown(
          attachment.filename,
          board.boardId,
          targetCardId,
          attachment.id,
        );
        opts.setDraft((prev) => prev.replace(entry.placeholder, () => markdown));
        anyUploaded = true;
      } catch (err) {
        if (!isStillTargetCard()) {
          return;
        }
        opts.setDraft((prev) => prev.replace(entry.placeholder, () => ''));
        opts.setError(
          err instanceof ApiError
            ? err.message
            : `Failed to upload "${entry.file.name}".`,
        );
      } finally {
        if (isStillTargetCard()) {
          opts.setUploadingCount((c) => Math.max(0, c - 1));
        }
      }
    }

    if (anyUploaded && isStillTargetCard()) {
      setAttachmentsRefreshSeq((n) => n + 1);
    }
  }

  function handleDescPaste(e: ReactClipboardEvent<HTMLTextAreaElement>) {
    const pastedImages = extractPastedImageFiles(e.clipboardData);
    if (pastedImages.length === 0) return;
    e.preventDefault();
    void uploadInlineImagesIntoDraft({
      files: pastedImages,
      textareaRef: descRef,
      setDraft: setDescDraft,
      setUploadingCount: setDescUploadingCount,
      setError: setDescUploadError,
    });
  }

  function handleDescDrop(e: ReactDragEvent<HTMLTextAreaElement>) {
    setDescDragActive(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void uploadInlineImagesIntoDraft({
      files,
      textareaRef: descRef,
      setDraft: setDescDraft,
      setUploadingCount: setDescUploadingCount,
      setError: setDescUploadError,
    });
  }

  function handleDescImageInputChange(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    void uploadInlineImagesIntoDraft({
      files,
      textareaRef: descRef,
      setDraft: setDescDraft,
      setUploadingCount: setDescUploadingCount,
      setError: setDescUploadError,
    });
  }

  function handleInsertAttachmentIntoDescription(att: CardAttachmentEntity) {
    if (!card || !att.isImage || !canWrite) return;
    const snippet = buildInlineImageMarkdown(att.filename, board.boardId, card.id, att.id);
    setDescDraft((prev) => {
      const base = editingDesc ? prev : (card.description ?? '');
      return base.trim().length > 0 ? `${base}\n\n${snippet}` : snippet;
    });
    setDescTab('write');
    setEditingDesc(true);
    requestAnimationFrame(() => {
      descSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      descRef.current?.focus();
    });
  }

  function handleCommentPaste(e: ReactClipboardEvent<HTMLTextAreaElement>, isEdit = false) {
    const pastedImages = extractPastedImageFiles(e.clipboardData);
    if (pastedImages.length === 0) return;
    e.preventDefault();
    void uploadInlineImagesIntoDraft({
      files: pastedImages,
      textareaRef: isEdit ? editCommentTextareaRef : commentTextareaRef,
      setDraft: isEdit ? setEditingCommentBody : setCommentDraft,
      setUploadingCount: isEdit ? setEditCommentUploadingCount : setCommentUploadingCount,
      setError: setCommentUploadError,
    });
  }

  function handleCommentDrop(e: ReactDragEvent<HTMLTextAreaElement>, isEdit = false) {
    if (!isEdit) setCommentDragActive(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void uploadInlineImagesIntoDraft({
      files,
      textareaRef: isEdit ? editCommentTextareaRef : commentTextareaRef,
      setDraft: isEdit ? setEditingCommentBody : setCommentDraft,
      setUploadingCount: isEdit ? setEditCommentUploadingCount : setCommentUploadingCount,
      setError: setCommentUploadError,
    });
  }

  async function saveDescription() {
    if (!card || descUploadingCount > 0) return;
    await enqueueOp('CARD_UPDATED', {
      cardId: card.id,
      description: descDraft.trim() ? descDraft : null,
    });
    setEditingDesc(false);
    setDescUploadError(null);
  }

  async function handleMoveToList(targetListId: string) {
    if (!card || targetListId === card.listId) return;
    const targetCards = sortByPosition(board.cards.filter((c) => c.listId === targetListId));
    const pos = positionAtBottom(targetCards[targetCards.length - 1]?.position);
    await enqueueOp('CARD_MOVED', { cardId: card.id, listId: targetListId, position: pos });
  }

  async function handleToggleLabel(labelId: string) {
    if (!card || !canWrite) return;
    if (attachedLabelIds.has(labelId)) {
      await enqueueOp('CARD_LABEL_DETACHED', { cardId: card.id, labelId });
    } else {
      await enqueueOp('CARD_LABEL_ATTACHED', { cardId: card.id, labelId });
    }
  }

  async function handleSaveLabelForm(e: FormEvent) {
    e.preventDefault();
    const trimmed = labelNameDraft.trim();
    if (!trimmed) return;
    if (editingLabel) {
      await enqueueOp('LABEL_UPDATED', {
        labelId: editingLabel.id,
        name: trimmed,
        color: labelColorDraft,
      });
    } else {
      const labelId = crypto.randomUUID();
      const lastPos = board.labels[board.labels.length - 1]?.position;
      await enqueueOp('LABEL_CREATED', {
        labelId,
        name: trimmed,
        color: labelColorDraft,
        position: positionAtBottom(lastPos),
      });
      if (card) {
        await enqueueOp('CARD_LABEL_ATTACHED', { cardId: card.id, labelId });
      }
    }
    setCreatingLabel(false);
    setEditingLabel(null);
    setLabelNameDraft('');
  }

  async function handleDeleteLabel(lb: LabelEntity) {
    if (!window.confirm(`Delete board label "${lb.name}" from all cards?`)) return;
    await enqueueOp('LABEL_DELETED', { labelId: lb.id });
    setEditingLabel(null);
  }

  async function handleToggleAssignee(userId: string) {
    if (!card || !canWrite) return;
    if (assignedUserIds.has(userId)) {
      await enqueueOp('CARD_ASSIGNEE_REMOVED', { cardId: card.id, assigneeUserId: userId });
    } else {
      await enqueueOp('CARD_ASSIGNEE_ADDED', { cardId: card.id, assigneeUserId: userId });
    }
  }

  async function handleSaveDueDate(e: FormEvent) {
    e.preventDefault();
    if (!card) return;
    setDatesError(null);

    let nextStartIso: string | null = null;
    if (startDateDraft) {
      const parsedStart = new Date(`${startDateDraft}T00:00:00`);
      if (Number.isNaN(parsedStart.getTime())) {
        setDatesError('Invalid start date.');
        return;
      }
      nextStartIso = parsedStart.toISOString();
    }

    let nextDueIso: string | null = null;
    if (dueDateDraft) {
      const parsedDue = new Date(`${dueDateDraft}T${dueTimeDraft || '17:00'}:00`);
      if (Number.isNaN(parsedDue.getTime())) {
        setDatesError('Invalid due date.');
        return;
      }
      nextDueIso = parsedDue.toISOString();
    }

    if (nextStartIso && nextDueIso && new Date(nextStartIso).getTime() > new Date(nextDueIso).getTime()) {
      setDatesError('Start date cannot be after due date.');
      return;
    }

    await enqueueOp('CARD_UPDATED', {
      cardId: card.id,
      startDate: nextStartIso,
      dueDate: nextDueIso,
      isDueCompleted: nextDueIso ? dueCompletedDraft : false,
    });
    setPopover('none');
  }

  async function handleRemoveDueDate() {
    if (!card) return;
    setDatesError(null);
    await enqueueOp('CARD_UPDATED', {
      cardId: card.id,
      startDate: null,
      dueDate: null,
      isDueCompleted: false,
    });
    setPopover('none');
  }

  async function handleArchiveCard() {
    if (!card || !canWrite) return;
    await enqueueOp('CARD_ARCHIVED', { cardId: card.id });
    onClose();
  }

  async function handleDuplicateCurrentCard() {
    if (!card || !canWrite || !onDuplicateCard || duplicatingCard) return;
    setDuplicatingCard(true);
    try {
      await onDuplicateCard(card.id);
    } finally {
      setDuplicatingCard(false);
    }
  }

  async function handleAddTaskList(e: FormEvent) {
    e.preventDefault();
    if (!card) return;
    const trimmed = newTaskListName.trim();
    if (!trimmed) return;
    const lastPos = cardTaskLists[cardTaskLists.length - 1]?.position;
    await enqueueOp('TASK_LIST_CREATED', {
      taskListId: crypto.randomUUID(),
      cardId: card.id,
      name: trimmed,
      position: positionAtBottom(lastPos),
    });
    setNewTaskListName('Checklist');
    setPopover('none');
  }

  async function handleChecklistDragEnd(event: DragEndEvent) {
    if (!canWrite) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const activeId = String(active.id);
    const overId = String(over.id);

    // 1. Checklist reorder
    if (activeId.startsWith('taskList:') && overId.startsWith('taskList:')) {
      const movingId = activeId.slice('taskList:'.length);
      const targetId = overId.slice('taskList:'.length);
      const oldIdx = cardTaskLists.findIndex((tl) => tl.id === movingId);
      const newIdx = cardTaskLists.findIndex((tl) => tl.id === targetId);
      if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return;
      const siblings = cardTaskLists.filter((tl) => tl.id !== movingId);
      const pos = computeInsertPosition(siblings, newIdx);
      await enqueueOp('TASK_LIST_MOVED', { taskListId: movingId, position: pos });
      return;
    }

    // 2. Task reorder (within or across checklists)
    if (activeId.startsWith('task:')) {
      const movingTaskId = activeId.slice('task:'.length);
      const movingTask = board.tasks.find((t) => t.id === movingTaskId);
      if (!movingTask) return;

      let targetTaskListId = movingTask.taskListId;
      let targetIndex = 0;

      if (overId.startsWith('task:')) {
        const overTaskId = overId.slice('task:'.length);
        const overTask = board.tasks.find((t) => t.id === overTaskId);
        if (!overTask) return;
        targetTaskListId = overTask.taskListId;
        const targetSiblings = sortByPosition(
          board.tasks.filter((t) => t.taskListId === targetTaskListId && t.id !== movingTaskId),
        );
        const rawOverIdx = targetSiblings.findIndex((t) => t.id === overTaskId);
        const oldSameList = sortByPosition(
          board.tasks.filter((t) => t.taskListId === movingTask.taskListId),
        );
        const oldIdx = oldSameList.findIndex((t) => t.id === movingTaskId);
        const overIdxFull = oldSameList.findIndex((t) => t.id === overTaskId);
        targetIndex =
          movingTask.taskListId === targetTaskListId && oldIdx < overIdxFull
            ? rawOverIdx + 1
            : Math.max(0, rawOverIdx);
        const pos = computeInsertPosition(targetSiblings, targetIndex);
        await enqueueOp('TASK_MOVED', {
          taskId: movingTaskId,
          taskListId: targetTaskListId,
          position: pos,
        });
      } else if (overId.startsWith('taskList:')) {
        targetTaskListId = overId.slice('taskList:'.length);
        const targetSiblings = sortByPosition(
          board.tasks.filter((t) => t.taskListId === targetTaskListId && t.id !== movingTaskId),
        );
        const pos = positionAtBottom(targetSiblings[targetSiblings.length - 1]?.position);
        await enqueueOp('TASK_MOVED', {
          taskId: movingTaskId,
          taskListId: targetTaskListId,
          position: pos,
        });
      }
    }
  }

  async function handlePostComment(e: FormEvent) {
    e.preventDefault();
    if (!card || commentUploadingCount > 0) return;
    const trimmed = commentDraft.trim();
    if (!trimmed) return;
    await enqueueOp('COMMENT_CREATED', {
      commentId: crypto.randomUUID(),
      cardId: card.id,
      body: trimmed,
    });
    setCommentDraft('');
    setCommentUploadError(null);
  }

  async function handleSaveCommentEdit(commentId: string) {
    if (editCommentUploadingCount > 0) return;
    const trimmed = editingCommentBody.trim();
    if (!trimmed) return;
    await enqueueOp('COMMENT_UPDATED', { commentId, body: trimmed });
    setEditingCommentId(null);
    setEditingCommentBody('');
    setCommentUploadError(null);
  }

  async function handleDeleteCard() {
    if (!card) return;
    if (!window.confirm(`Delete card "${card.title}"?`)) return;
    await enqueueOp('CARD_DELETED', { cardId: card.id });
    onClose();
  }

  const dueStatus = card.dueDate ? getDueStatus(card.dueDate, card.isDueCompleted) : null;
  const hasInvertedDates =
    Boolean(card.startDate && card.dueDate) &&
    new Date(card.startDate!).getTime() > new Date(card.dueDate!).getTime();
  const filteredLabels = board.labels.filter((lb) =>
    lb.name.toLowerCase().includes(labelSearch.trim().toLowerCase()),
  );
  const filteredMembers = board.members.filter(
    (m) =>
      m.name.toLowerCase().includes(memberSearch.trim().toLowerCase()) ||
      m.email.toLowerCase().includes(memberSearch.trim().toLowerCase()),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/68 sm:p-4 overflow-y-auto"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={card.title}
        className="relative w-full sm:max-w-[900px] h-[94vh] sm:h-auto sm:max-h-[88vh] bg-surface-modal text-text-primary shadow-block-lg border border-border-light flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 px-5 sm:px-6 pt-5 pb-3.5 border-b border-border-light shrink-0">
          <div className="flex items-start gap-2.5 flex-1 min-w-0">
            <span className="mt-1 h-4 w-4 bg-brand-primary shrink-0" />
            {editingTitle && canWrite ? (
              <input
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void commitTitle();
                  if (e.key === 'Escape') {
                    setTitleDraft(card.title);
                    setEditingTitle(false);
                  }
                }}
                autoFocus
                className="flex-1 h-9 border-2 border-brand-action px-2.5 text-lg font-bold text-text-primary focus:outline-none"
              />
            ) : (
              <h2
                onClick={() => {
                  if (canWrite) setEditingTitle(true);
                }}
                className={`text-lg sm:text-xl font-bold text-text-primary leading-snug break-words ${
                  canWrite ? 'cursor-text hover:bg-surface-subtle px-1 -mx-1' : ''
                }`}
              >
                {card.title}
              </h2>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card detail"
            className="h-8 w-8 inline-flex items-center justify-center border border-transparent text-text-secondary hover:border-border-light hover:bg-surface-hover hover:text-text-primary cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Two-Column Content */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5">
          <div className="grid grid-cols-1 md:grid-cols-[1fr_228px] gap-6">
            {/* LEFT MAIN COLUMN */}
            <div className="space-y-6 min-w-0">
              {/* Metadata Strip: Labels, Assignees, Start Date, Due Date — all aligned to h-7 */}
              {(attachedLabels.length > 0 ||
                assignedMembers.length > 0 ||
                card.startDate ||
                card.dueDate ||
                canWrite) && (
                <div className="flex flex-wrap items-start gap-5">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Labels
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {attachedLabels.map((lb) => (
                        <span
                          key={lb.id}
                          className={`h-7 inline-flex items-center px-2.5 text-[11px] font-bold uppercase shadow-block-xs ${
                            isLightHex(lb.color) ? 'text-slate-900' : 'text-white'
                          }`}
                          style={{ backgroundColor: lb.color }}
                        >
                          {lb.name}
                        </span>
                      ))}
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => setPopover((p) => (p === 'labels' ? 'none' : 'labels'))}
                          aria-label="Edit labels"
                          className="h-7 w-7 border border-border-light bg-surface-subtle hover:bg-surface-hover inline-flex items-center justify-center text-text-secondary cursor-pointer shadow-block-xs"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                      Assignees
                    </p>
                    <div className="flex items-center gap-1.5">
                      {assignedMembers.map((m) => (
                        <Avatar key={m.userId} name={m.name} seed={m.userId} size="sm" />
                      ))}
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => setPopover((p) => (p === 'members' ? 'none' : 'members'))}
                          aria-label="Edit assignees"
                          className="h-7 w-7 border border-border-light bg-surface-subtle hover:bg-surface-hover inline-flex items-center justify-center text-text-secondary cursor-pointer shadow-block-xs"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {card.startDate && (
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                        Start Date
                      </p>
                      <button
                        type="button"
                        disabled={!canWrite}
                        onClick={() => setPopover((p) => (p === 'dueDate' ? 'none' : 'dueDate'))}
                        className={`h-7 inline-flex items-center gap-1.5 border px-2.5 text-xs font-medium cursor-pointer disabled:cursor-default shadow-block-xs ${
                          hasInvertedDates
                            ? 'bg-amber-50 border-amber-300 text-amber-800'
                            : 'bg-surface-subtle border-border-light text-text-primary'
                        }`}
                      >
                        <Calendar className="h-3.5 w-3.5" />
                        <span>{formatShortDueDate(card.startDate)}</span>
                        {hasInvertedDates && (
                          <span title="Start date is after due date — click Dates to adjust">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          </span>
                        )}
                      </button>
                    </div>
                  )}

                  {card.dueDate && (
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                        Due Date
                      </p>
                      <button
                        type="button"
                        disabled={!canWrite}
                        onClick={() =>
                          void enqueueOp('CARD_UPDATED', {
                            cardId: card.id,
                            isDueCompleted: !card.isDueCompleted,
                          })
                        }
                        className={`h-7 inline-flex items-center gap-1.5 border px-2.5 text-xs font-medium cursor-pointer disabled:cursor-default shadow-block-xs ${
                          dueStatus === 'completed'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                            : dueStatus === 'overdue'
                              ? 'bg-red-50 border-red-300 text-red-700'
                              : 'bg-surface-subtle border-border-light text-text-primary'
                        }`}
                      >
                        <CheckSquare className="h-3.5 w-3.5" />
                        <span>
                          {formatShortDueDate(card.dueDate)}
                          {card.isDueCompleted
                            ? ' · Completed'
                            : dueStatus === 'overdue'
                              ? ' · Overdue'
                              : ''}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Description Section */}
              <section ref={descSectionRef} className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <AlignLeft className="h-4 w-4 text-text-secondary" />
                    <h3 className="text-sm font-semibold text-text-primary">Description</h3>
                  </div>
                  {canWrite && !editingDesc && (
                    <button
                      type="button"
                      onClick={() => {
                        setDescTab('write');
                        setEditingDesc(true);
                      }}
                      className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-3 text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer shadow-block-xs"
                    >
                      Edit
                    </button>
                  )}
                </div>

                {editingDesc && canWrite ? (
                  <div className="space-y-2.5">
                    <div className="border border-slate-300 overflow-hidden bg-surface-modal shadow-block-xs">
                      {/* Editor Chrome: Write | Preview + Markdown Toolbar — all h-7 */}
                      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-surface-subtle border-b border-border-light">
                        <div className="inline-flex bg-surface-modal border border-border-light">
                          <button
                            type="button"
                            onClick={() => setDescTab('write')}
                            className={`h-7 px-3 text-xs font-medium cursor-pointer ${
                              descTab === 'write'
                                ? 'bg-brand-primary text-white'
                                : 'text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            Write
                          </button>
                          <button
                            type="button"
                            onClick={() => setDescTab('preview')}
                            className={`h-7 px-3 text-xs font-medium border-l border-border-light cursor-pointer ${
                              descTab === 'preview'
                                ? 'bg-brand-primary text-white'
                                : 'text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            Preview
                          </button>
                        </div>

                        {descTab === 'write' && (
                          <div className="flex flex-wrap items-center gap-1">
                            {[
                              { label: 'B', fn: () => insertMarkdownSyntax('**', '**', 'bold') },
                              { label: 'I', fn: () => insertMarkdownSyntax('*', '*', 'italic') },
                              { label: 'H', fn: () => insertMarkdownSyntax('## ', '', 'Heading') },
                              { label: '• List', fn: () => insertMarkdownSyntax('\n- ', '', 'item') },
                              { label: '☑ Task', fn: () => insertMarkdownSyntax('\n- [ ] ', '', 'task') },
                              { label: '</>', fn: () => insertMarkdownSyntax('`', '`', 'code') },
                              {
                                label: 'Link',
                                fn: () => insertMarkdownSyntax('[', '](https://example.com)', 'text'),
                              },
                            ].map((btn) => (
                              <button
                                key={btn.label}
                                type="button"
                                onClick={btn.fn}
                                className="h-7 min-w-[28px] inline-flex items-center justify-center border border-border-light bg-surface-modal px-2 text-[11px] font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                              >
                                {btn.label}
                              </button>
                            ))}
                            <input
                              ref={descImageInputRef}
                              type="file"
                              multiple
                              accept={INLINE_IMAGE_ACCEPT_ATTR}
                              onChange={handleDescImageInputChange}
                              className="hidden"
                            />
                            <button
                              type="button"
                              disabled={!isOnline || descUploadingCount > 0}
                              onClick={() => descImageInputRef.current?.click()}
                              title={
                                isOnline
                                  ? 'Insert image (PNG, JPG, WebP, GIF)'
                                  : 'Connect to upload images'
                              }
                              className="h-7 inline-flex items-center justify-center gap-1 border border-border-light bg-surface-modal px-2 text-[11px] font-medium text-text-primary hover:bg-surface-hover disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                            >
                              <ImagePlus className="h-3.5 w-3.5 text-brand-primary" />
                              <span>Image</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {descTab === 'write' ? (
                        <textarea
                          ref={descRef}
                          rows={6}
                          value={descDraft}
                          onChange={(e) => setDescDraft(e.target.value)}
                          onPaste={handleDescPaste}
                          onDragOver={(e) => {
                            if (canWrite && isOnline && e.dataTransfer?.types?.includes('Files')) {
                              e.preventDefault();
                              setDescDragActive(true);
                            }
                          }}
                          onDragLeave={() => setDescDragActive(false)}
                          onDrop={handleDescDrop}
                          placeholder="Add a detailed description in Markdown (paste or drop images when online)..."
                          autoFocus
                          className={`w-full p-3 font-mono text-xs text-text-primary placeholder:text-text-muted focus:outline-none resize-y transition-colors ${
                            descDragActive ? 'bg-teal-50/70 ring-2 ring-inset ring-brand-action' : ''
                          }`}
                        />
                      ) : (
                        <div className="p-3 min-h-[132px]">
                          {descDraft.trim() ? (
                            <SafeMarkdown
                              content={descDraft}
                              onOpenImage={(src, alt) => setInlineLightbox({ src, alt })}
                            />
                          ) : (
                            <p className="text-xs italic text-text-muted">Nothing to preview yet.</p>
                          )}
                        </div>
                      )}

                      <div className="px-3 py-1.5 bg-surface-subtle border-t border-border-light text-[11px] text-text-muted flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Markdown supported · Paste or drop PNG/JPG/WebP/GIF images when online ·
                          Raw HTML disabled
                        </span>
                        {descUploadingCount > 0 && (
                          <span className="font-medium text-brand-primary">
                            Uploading {descUploadingCount}{' '}
                            {descUploadingCount === 1 ? 'image' : 'images'}...
                          </span>
                        )}
                      </div>
                    </div>

                    {descUploadError && (
                      <div className="flex items-start justify-between gap-2 border border-red-200 bg-red-50 px-3 py-2 text-xs text-status-danger">
                        <span>{descUploadError}</span>
                        <button
                          type="button"
                          onClick={() => setDescUploadError(null)}
                          aria-label="Dismiss image upload error"
                          className="h-5 w-5 inline-flex items-center justify-center shrink-0 hover:bg-red-100 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={descUploadingCount > 0}
                        onClick={() => void saveDescription()}
                        className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3.5 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                      >
                        {descUploadingCount > 0 ? 'Uploading image...' : 'Save'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDescDraft(card.description ?? '');
                          setDescUploadError(null);
                          setEditingDesc(false);
                        }}
                        className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-3.5 text-xs font-medium text-text-secondary hover:bg-surface-hover cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : card.description && card.description.trim() ? (
                  <div
                    onClick={() => {
                      if (canWrite) {
                        setDescTab('write');
                        setEditingDesc(true);
                      }
                    }}
                    className={`bg-surface-subtle border border-border-light p-3.5 shadow-block-xs ${
                      canWrite ? 'cursor-pointer hover:border-slate-400' : ''
                    }`}
                  >
                    <SafeMarkdown
                      content={card.description}
                      onOpenImage={(src, alt) => setInlineLightbox({ src, alt })}
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={!canWrite}
                    onClick={() => {
                      setDescTab('write');
                      setEditingDesc(true);
                    }}
                    className="w-full text-left bg-surface-subtle border border-dashed border-border-light p-3.5 text-xs text-text-muted hover:bg-surface-hover disabled:cursor-default cursor-pointer"
                  >
                    {canWrite
                      ? 'Add a more detailed description (Markdown supported)...'
                      : 'No description provided.'}
                  </button>
                )}
              </section>

              {/* Checklists (TaskLists & Tasks) with DnD Reorder */}
              {cardTaskLists.length > 0 && (
                <section className="space-y-5">
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(ev) => void handleChecklistDragEnd(ev)}
                  >
                    <SortableContext
                      items={cardTaskLists.map((tl) => `taskList:${tl.id}`)}
                      strategy={verticalListSortingStrategy}
                    >
                      {cardTaskLists.map((tl) => {
                        const tlTasks = sortByPosition(
                          board.tasks.filter((t) => t.taskListId === tl.id),
                        );
                        return (
                          <SortableChecklistBlock
                            key={tl.id}
                            taskList={tl}
                            tasks={tlTasks}
                            members={board.members}
                            otherCards={otherCards}
                            canWrite={canWrite}
                            onRenameTaskList={(target, name) =>
                              enqueueOp('TASK_LIST_UPDATED', { taskListId: target.id, name })
                            }
                            onDeleteTaskList={(target) =>
                              enqueueOp('TASK_LIST_DELETED', { taskListId: target.id })
                            }
                            onAddTask={async (taskListId, name) => {
                              const siblings = sortByPosition(
                                board.tasks.filter((t) => t.taskListId === taskListId),
                              );
                              await enqueueOp('TASK_CREATED', {
                                taskId: crypto.randomUUID(),
                                taskListId,
                                name,
                                isCompleted: false,
                                position: positionAtBottom(siblings[siblings.length - 1]?.position),
                              });
                            }}
                            onToggleTask={(task) =>
                              enqueueOp('TASK_UPDATED', {
                                taskId: task.id,
                                isCompleted: !task.isCompleted,
                              })
                            }
                            onRenameTask={(task, name) =>
                              enqueueOp('TASK_UPDATED', { taskId: task.id, name })
                            }
                            onAssignTask={(task, assigneeUserId) =>
                              enqueueOp('TASK_UPDATED', { taskId: task.id, assigneeUserId })
                            }
                            onLinkTaskCard={(task, linkedCardId) =>
                              enqueueOp('TASK_UPDATED', { taskId: task.id, linkedCardId })
                            }
                            onDeleteTask={(task) =>
                              enqueueOp('TASK_DELETED', { taskId: task.id })
                            }
                            onOpenLinkedCard={(linkedId) => onSelectCard(linkedId)}
                          />
                        );
                      })}
                    </SortableContext>
                  </DndContext>
                </section>
              )}

              {/* Attachments Section (Online-Only REST) */}
              <CardAttachmentsSection
                boardId={board.boardId}
                cardId={card.id}
                isOnline={isOnline}
                canWrite={canWrite}
                effectiveRole={board.effectiveRole}
                currentUserId={currentUser.id}
                triggerUploadRef={triggerAttachmentUploadRef}
                refreshSignal={attachmentsRefreshSeq}
                onInsertIntoDescription={handleInsertAttachmentIntoDescription}
              />

              {/* Custom Field Groups Section (Offline-First) */}
              <CardCustomFieldsSection
                groups={(board.customFieldGroups ?? []).filter((g) => g.cardId === card.id)}
                fields={board.customFields ?? []}
                canWrite={canWrite}
                enqueueOp={enqueueOp}
              />

              {/* Comments Section */}
              {/* COMMENTS & ACTIONS TABS */}
              <section className="space-y-3 pt-2 border-t border-border-light">
                <div className="flex items-center justify-between gap-2 border-b border-border-light">
                  <div className="flex items-center gap-4" role="tablist" aria-label="Card activity">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={bottomTab === 'comments'}
                      onClick={() => setBottomTab('comments')}
                      className={`pb-2 inline-flex items-center gap-1.5 text-sm font-semibold border-b-2 -mb-px cursor-pointer transition-colors ${
                        bottomTab === 'comments'
                          ? 'border-brand-primary text-text-primary'
                          : 'border-transparent text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Comments ({cardComments.length})
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={bottomTab === 'actions'}
                      onClick={() => setBottomTab('actions')}
                      className={`pb-2 inline-flex items-center gap-1.5 text-sm font-semibold border-b-2 -mb-px cursor-pointer transition-colors ${
                        bottomTab === 'actions'
                          ? 'border-brand-primary text-text-primary'
                          : 'border-transparent text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <History className="h-3.5 w-3.5" />
                      Actions
                    </button>
                  </div>
                </div>

                {bottomTab === 'comments' ? (
                  <>
                    {canComment ? (
                      <form onSubmit={handlePostComment} className="space-y-2">
                        <textarea
                          ref={commentTextareaRef}
                          rows={2}
                          value={commentDraft}
                          onChange={(e) => setCommentDraft(e.target.value)}
                          onPaste={canWrite ? (e) => handleCommentPaste(e, false) : undefined}
                          onDragOver={
                            canWrite && isOnline
                              ? (e) => {
                                  if (e.dataTransfer?.types?.includes('Files')) {
                                    e.preventDefault();
                                    setCommentDragActive(true);
                                  }
                                }
                              : undefined
                          }
                          onDragLeave={() => setCommentDragActive(false)}
                          onDrop={canWrite ? (e) => handleCommentDrop(e, false) : undefined}
                          placeholder={
                            canWrite && isOnline
                              ? 'Write a comment (Markdown, @email to mention, paste or drop images)...'
                              : 'Write a comment (Markdown supported, use @email to mention)...'
                          }
                          className={`w-full border border-border-light bg-surface-modal px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 resize-y shadow-block-xs ${
                            commentDragActive ? 'ring-2 ring-brand-action bg-teal-50/70' : ''
                          }`}
                        />
                        {commentUploadError && (
                          <div className="flex items-start justify-between gap-2 border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-status-danger">
                            <span>{commentUploadError}</span>
                            <button
                              type="button"
                              onClick={() => setCommentUploadError(null)}
                              aria-label="Dismiss comment image upload error"
                              className="h-5 w-5 inline-flex items-center justify-center shrink-0 hover:bg-red-100 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-text-muted">
                            {commentUploadingCount > 0
                              ? `Uploading ${commentUploadingCount} ${commentUploadingCount === 1 ? 'image' : 'images'}...`
                              : canWrite && isOnline
                                ? 'Paste/drop images online · Text comments work offline'
                                : 'Works offline — queued until synced'}
                          </span>
                          <button
                            type="submit"
                            disabled={!commentDraft.trim() || commentUploadingCount > 0}
                            className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3.5 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                          >
                            {commentUploadingCount > 0 ? 'Uploading...' : 'Post comment'}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <p className="bg-surface-subtle border border-border-light px-3 py-2 text-xs text-text-secondary">
                        Commenting is disabled for your viewer role on this board.
                      </p>
                    )}

                    <div className="space-y-2.5">
                      {cardComments.map((cm) => {
                        const author = memberById.get(cm.authorUserId);
                        const authorName =
                          author?.name ??
                          (cm.authorUserId === currentUser.id ? currentUser.name : 'Board Member');
                        const canEditComment = cm.authorUserId === currentUser.id;
                        const canDeleteComment = cm.authorUserId === currentUser.id || isOwner;
                        const isEditingThis = editingCommentId === cm.id;

                        return (
                          <div
                            key={cm.id}
                            className="bg-surface-subtle border border-border-light p-3 flex items-start gap-2.5 shadow-block-xs"
                          >
                            <Avatar name={authorName} seed={cm.authorUserId} size="sm" />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-baseline justify-between gap-2">
                                <div className="flex items-baseline gap-2 min-w-0">
                                  <span className="text-xs font-semibold text-text-primary truncate">
                                    {authorName}
                                  </span>
                                  <span className="text-[11px] text-text-muted shrink-0">
                                    {formatRelativeTime(cm.createdAt)}
                                  </span>
                                </div>
                              </div>

                              {isEditingThis ? (
                                <div className="mt-2 space-y-2">
                                  <textarea
                                    ref={editCommentTextareaRef}
                                    rows={3}
                                    value={editingCommentBody}
                                    onChange={(e) => setEditingCommentBody(e.target.value)}
                                    onPaste={
                                      canWrite ? (e) => handleCommentPaste(e, true) : undefined
                                    }
                                    onDragOver={
                                      canWrite && isOnline
                                        ? (e) => {
                                            if (e.dataTransfer?.types?.includes('Files')) {
                                              e.preventDefault();
                                            }
                                          }
                                        : undefined
                                    }
                                    onDrop={canWrite ? (e) => handleCommentDrop(e, true) : undefined}
                                    autoFocus
                                    className="w-full border border-brand-action bg-surface-modal p-2 text-xs text-text-primary focus:outline-none"
                                  />
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={editCommentUploadingCount > 0}
                                      onClick={() => void handleSaveCommentEdit(cm.id)}
                                      className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                                    >
                                      {editCommentUploadingCount > 0 ? 'Uploading...' : 'Save'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingCommentId(null)}
                                      className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-modal px-3 text-xs font-medium text-text-secondary hover:bg-surface-hover cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <div className="mt-1">
                                    <SafeMarkdown
                                      content={cm.body}
                                      onOpenImage={(src, alt) => setInlineLightbox({ src, alt })}
                                    />
                                  </div>
                                  {(canEditComment || canDeleteComment) && (
                                    <div className="mt-2 flex items-center justify-end gap-1.5">
                                      {canEditComment && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setEditingCommentId(cm.id);
                                            setEditingCommentBody(cm.body);
                                          }}
                                          className="h-7 inline-flex items-center justify-center border border-border-light bg-surface-modal px-2.5 text-[11px] font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                                        >
                                          Edit
                                        </button>
                                      )}
                                      {canDeleteComment && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void enqueueOp('COMMENT_DELETED', { commentId: cm.id })
                                          }
                                          className="h-7 inline-flex items-center justify-center border border-border-light bg-surface-modal px-2.5 text-[11px] font-medium text-text-secondary hover:border-red-200 hover:bg-red-50 hover:text-status-danger cursor-pointer"
                                        >
                                          Delete
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="space-y-3">
                    {/* Actions Filter Chips + Manual Refresh */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex border border-border-light bg-surface-subtle shadow-block-xs">
                        {ACTIVITY_CATEGORIES.map((cat, idx) => {
                          const active = activityCategory === cat.value;
                          return (
                            <button
                              key={cat.value}
                              type="button"
                              onClick={() => setActivityCategory(cat.value)}
                              className={`h-8 px-2.5 text-xs font-medium cursor-pointer transition-colors ${
                                idx > 0 ? 'border-l border-border-light' : ''
                              } ${
                                active
                                  ? 'bg-brand-primary text-white'
                                  : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
                              }`}
                            >
                              {cat.label}
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        disabled={!isOnline || activitiesLoading}
                        onClick={() => void loadActivities({ category: activityCategory })}
                        className="h-8 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle px-2.5 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${activitiesLoading ? 'animate-spin' : ''}`}
                        />
                        Refresh
                      </button>
                    </div>

                    {!isOnline ? (
                      <div className="bg-amber-50 border border-amber-200 p-3 flex items-start gap-2.5 shadow-block-xs">
                        <WifiOff className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                        <div className="text-xs text-amber-900">
                          <p className="font-semibold">Action history requires an online connection</p>
                          <p className="text-amber-800 mt-0.5">
                            You can keep commenting and editing offline. Your changes will appear
                            here once synced.
                          </p>
                        </div>
                      </div>
                    ) : activitiesError ? (
                      <div className="bg-red-50 border border-red-200 p-3 flex items-center justify-between gap-3 shadow-block-xs">
                        <span className="text-xs text-status-danger">{activitiesError}</span>
                        <button
                          type="button"
                          onClick={() => void loadActivities({ category: activityCategory })}
                          className="h-8 inline-flex items-center justify-center border border-red-200 bg-surface-modal px-3 text-xs font-medium text-status-danger hover:bg-red-50 cursor-pointer shrink-0"
                        >
                          Retry
                        </button>
                      </div>
                    ) : activitiesLoading && activities.length === 0 ? (
                      <div className="bg-surface-subtle border border-border-light px-3 py-6 text-center text-xs text-text-muted">
                        Loading action history...
                      </div>
                    ) : activities.length === 0 ? (
                      <div className="bg-surface-subtle border border-border-light px-3 py-6 text-center text-xs text-text-muted">
                        {activityCategory === 'all'
                          ? 'No recorded actions for this card yet.'
                          : `No ${activityCategory} actions recorded for this card yet.`}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {activities.map((act) => {
                          const formatted = formatCardActivity(act);
                          const actorSeed = act.actorUserId ?? act.actorName;
                          return (
                            <div
                              key={act.id}
                              className="bg-surface-subtle border border-border-light px-3 py-2.5 flex items-start gap-2.5 shadow-block-xs"
                            >
                              <Avatar name={act.actorName} seed={actorSeed} size="sm" />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs text-text-primary leading-relaxed break-words">
                                  <span className="font-semibold">{act.actorName}</span>{' '}
                                  {formatted.segments.map((seg, i) => {
                                    if (seg.kind === 'strong') {
                                      return (
                                        <span key={i} className="font-semibold text-text-primary">
                                          {seg.text}
                                        </span>
                                      );
                                    }
                                    if (seg.kind === 'label') {
                                      return (
                                        <span
                                          key={i}
                                          className={`inline-flex items-center px-1.5 py-0.5 mx-0.5 text-[10px] font-bold uppercase align-baseline ${
                                            isLightHex(seg.color) ? 'text-slate-900' : 'text-white'
                                          }`}
                                          style={{ backgroundColor: seg.color }}
                                        >
                                          {seg.name}
                                        </span>
                                      );
                                    }
                                    return <span key={i}>{seg.text}</span>;
                                  })}
                                </p>
                                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-text-muted">
                                  <ActivityKindIcon kind={formatted.icon} />
                                  <span title={new Date(act.createdAt).toLocaleString()}>
                                    {formatRelativeTime(act.createdAt)}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}

                        {activitiesHasMore && activitiesNextCursor && (
                          <div className="pt-1 flex justify-center">
                            <button
                              type="button"
                              disabled={activitiesLoadingMore}
                              onClick={() =>
                                void loadActivities({
                                  cursor: activitiesNextCursor,
                                  category: activityCategory,
                                })
                              }
                              className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-modal px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
                            >
                              {activitiesLoadingMore ? 'Loading...' : 'Load older actions'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>

            {/* RIGHT ACTION SIDEBAR — every primary control strictly unified to h-9 */}
            <aside className="space-y-4 relative">
              {/* LIST Switcher */}
              <div>
                <label
                  htmlFor="card-list-select"
                  className="block text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-1.5"
                >
                  List
                </label>
                <select
                  id="card-list-select"
                  value={card.listId}
                  disabled={!canWrite}
                  onChange={(e) => void handleMoveToList(e.target.value)}
                  className="w-full h-9 border border-border-light bg-surface-subtle px-3 text-xs font-medium text-text-primary focus:border-brand-action focus:outline-none disabled:opacity-70 cursor-pointer shadow-block-xs"
                >
                  {board.lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.title}
                    </option>
                  ))}
                </select>
              </div>

              {canWrite && (
                <>
                  {/* ADD TO CARD */}
                  <div className="space-y-1.5 relative">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                      Add to Card
                    </p>

                    <button
                      type="button"
                      onClick={() => {
                        setMemberSearch('');
                        setPopover((p) => (p === 'members' ? 'none' : 'members'));
                      }}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <Users className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Members
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setLabelSearch('');
                        setCreatingLabel(false);
                        setEditingLabel(null);
                        setPopover((p) => (p === 'labels' ? 'none' : 'labels'));
                      }}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <Tag className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Labels
                    </button>

                    <button
                      type="button"
                      onClick={() => setPopover((p) => (p === 'dueDate' ? 'none' : 'dueDate'))}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <Calendar className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Dates
                    </button>

                    <button
                      type="button"
                      onClick={() => setPopover((p) => (p === 'taskList' ? 'none' : 'taskList'))}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <SquareCheckBig className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Task List
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedBaseGroupId('');
                        setNewCustomGroupTitle('');
                        setPopover((p) => (p === 'customField' ? 'none' : 'customField'));
                      }}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <LayoutList className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Custom Field
                    </button>

                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={() => triggerAttachmentUploadRef.current?.()}
                      title={
                        isOnline
                          ? 'Upload file attachment'
                          : 'File attachments require an active connection'
                      }
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed shadow-block-xs"
                    >
                      <Paperclip className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Attachment
                    </button>

                    {/* POPOVERS — all inputs & actions unified to h-8 */}
                    {popover === 'members' && (
                      <div className="mt-2 bg-surface-modal shadow-block-lg border border-border-light p-3 space-y-2 z-20">
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-xs font-semibold text-text-primary">Assignees</p>
                            <p className="text-[10px] text-text-muted">Board members only</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPopover('none')}
                            className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={memberSearch}
                          onChange={(e) => setMemberSearch(e.target.value)}
                          placeholder="Search board members..."
                          autoFocus
                          className="w-full h-8 border border-border-light px-2.5 text-xs focus:border-brand-action focus:outline-none"
                        />
                        <div className="max-h-48 overflow-y-auto space-y-1">
                          {filteredMembers.map((m) => {
                            const selected = assignedUserIds.has(m.userId);
                            return (
                              <button
                                key={m.userId}
                                type="button"
                                onClick={() => void handleToggleAssignee(m.userId)}
                                className={`w-full h-8 flex items-center justify-between gap-2 px-2 text-xs cursor-pointer ${
                                  selected ? 'bg-teal-50 text-teal-950' : 'hover:bg-surface-hover'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <Avatar name={m.name} seed={m.userId} size="xs" />
                                  <span className="truncate">
                                    {m.name} <span className="text-text-muted capitalize">({m.role})</span>
                                  </span>
                                </span>
                                {selected && <Check className="h-3.5 w-3.5 text-brand-primary shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {popover === 'labels' && (
                      <div className="mt-2 bg-surface-modal shadow-block-lg border border-border-light p-3 space-y-2.5 z-20">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold text-text-primary">Labels</p>
                          <button
                            type="button"
                            onClick={() => setPopover('none')}
                            className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {creatingLabel || editingLabel ? (
                          <form onSubmit={handleSaveLabelForm} className="space-y-2.5">
                            <input
                              type="text"
                              value={labelNameDraft}
                              onChange={(e) => setLabelNameDraft(e.target.value)}
                              placeholder="Label name..."
                              required
                              autoFocus
                              className="w-full h-8 border border-brand-action px-2.5 text-xs focus:outline-none"
                            />
                            <div className="flex flex-wrap gap-1.5">
                              {LABEL_COLOR_PRESETS.map((p) => (
                                <button
                                  key={p.hex}
                                  type="button"
                                  title={p.name}
                                  onClick={() => setLabelColorDraft(p.hex)}
                                  className={`h-6 w-6 cursor-pointer border border-black/15 ${
                                    labelColorDraft.toUpperCase() === p.hex.toUpperCase()
                                      ? 'ring-2 ring-brand-action ring-offset-1'
                                      : ''
                                  }`}
                                  style={{ backgroundColor: p.hex }}
                                />
                              ))}
                            </div>
                            <div className="flex items-center justify-between gap-1.5 pt-1">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="submit"
                                  className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3 text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
                                >
                                  {editingLabel ? 'Save' : 'Create'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCreatingLabel(false);
                                    setEditingLabel(null);
                                  }}
                                  className="h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-2.5 text-xs font-medium text-text-secondary hover:bg-surface-hover cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                              {editingLabel && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteLabel(editingLabel)}
                                  className="h-8 inline-flex items-center justify-center border border-red-200 bg-red-50 px-2.5 text-xs font-medium text-status-danger hover:bg-red-100 cursor-pointer"
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </form>
                        ) : (
                          <>
                            <input
                              type="text"
                              value={labelSearch}
                              onChange={(e) => setLabelSearch(e.target.value)}
                              placeholder="Search labels..."
                              autoFocus
                              className="w-full h-8 border border-border-light px-2.5 text-xs focus:border-brand-action focus:outline-none"
                            />
                            <div className="max-h-48 overflow-y-auto space-y-1.5">
                              {filteredLabels.map((lb) => {
                                const attached = attachedLabelIds.has(lb.id);
                                return (
                                  <div key={lb.id} className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleToggleLabel(lb.id)}
                                      className={`flex-1 h-8 flex items-center justify-between px-2.5 text-xs font-bold uppercase cursor-pointer shadow-block-xs ${
                                        isLightHex(lb.color) ? 'text-slate-900' : 'text-white'
                                      }`}
                                      style={{ backgroundColor: lb.color }}
                                    >
                                      <span className="truncate">{lb.name}</span>
                                      {attached && <Check className="h-3.5 w-3.5 shrink-0" />}
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Edit label ${lb.name}`}
                                      onClick={() => {
                                        setEditingLabel(lb);
                                        setLabelNameDraft(lb.name);
                                        setLabelColorDraft(lb.color);
                                      }}
                                      className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-text-muted hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setCreatingLabel(true);
                                setLabelNameDraft('');
                                setLabelColorDraft(LABEL_COLOR_PRESETS[0].hex);
                              }}
                              className="w-full h-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-xs font-semibold text-brand-primary hover:bg-surface-hover cursor-pointer"
                            >
                              + Create new label
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    {popover === 'dueDate' && (
                      <form
                        onSubmit={handleSaveDueDate}
                        className="mt-2 bg-surface-modal shadow-block-lg border border-border-light p-3 space-y-2.5 z-20"
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold text-text-primary">Card Dates</p>
                          <button
                            type="button"
                            onClick={() => setPopover('none')}
                            className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-medium text-text-secondary">
                              Start date
                            </label>
                            {startDateDraft && (
                              <button
                                type="button"
                                onClick={() => {
                                  setStartDateDraft('');
                                  setDatesError(null);
                                }}
                                className="text-[10px] font-medium text-text-muted hover:text-text-primary cursor-pointer"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <input
                            type="date"
                            value={startDateDraft}
                            onChange={(e) => {
                              setStartDateDraft(e.target.value);
                              setDatesError(null);
                            }}
                            className="w-full h-8 border border-border-light px-2 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-medium text-text-secondary">
                              Due / End date
                            </label>
                            {dueDateDraft && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDueDateDraft('');
                                  setDueCompletedDraft(false);
                                  setDatesError(null);
                                }}
                                className="text-[10px] font-medium text-text-muted hover:text-text-primary cursor-pointer"
                              >
                                Clear
                              </button>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              type="date"
                              value={dueDateDraft}
                              onChange={(e) => {
                                setDueDateDraft(e.target.value);
                                setDatesError(null);
                              }}
                              className="h-8 border border-border-light px-2 text-xs"
                            />
                            <input
                              type="time"
                              value={dueTimeDraft}
                              onChange={(e) => setDueTimeDraft(e.target.value)}
                              disabled={!dueDateDraft}
                              className="h-8 border border-border-light px-2 text-xs disabled:bg-surface-subtle disabled:text-text-muted"
                            />
                          </div>
                        </div>
                        {dueDateDraft && (
                          <label className="flex items-center gap-2 text-xs text-text-primary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={dueCompletedDraft}
                              onChange={(e) => setDueCompletedDraft(e.target.checked)}
                              className="h-3.5 w-3.5 accent-brand-primary"
                            />
                            Mark due date as completed
                          </label>
                        )}
                        {datesError && (
                          <p className="text-[11px] font-medium text-status-danger">{datesError}</p>
                        )}
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <button
                            type="submit"
                            className="flex-1 h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
                          >
                            Save
                          </button>
                          {(card.startDate || card.dueDate) && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveDueDate()}
                              className="h-8 inline-flex items-center justify-center border border-red-200 bg-red-50 px-3 text-xs font-medium text-status-danger hover:bg-red-100 cursor-pointer"
                            >
                              Clear all
                            </button>
                          )}
                        </div>
                      </form>
                    )}

                    {popover === 'taskList' && (
                      <form
                        onSubmit={handleAddTaskList}
                        className="mt-2 bg-surface-modal shadow-block-lg border border-border-light p-3 space-y-2.5 z-20"
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-semibold text-text-primary">Add Task List</p>
                          <button
                            type="button"
                            onClick={() => setPopover('none')}
                            className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={newTaskListName}
                          onChange={(e) => setNewTaskListName(e.target.value)}
                          placeholder="Checklist title..."
                          required
                          autoFocus
                          className="w-full h-8 border border-brand-action px-2.5 text-xs focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="w-full h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
                        >
                          Add checklist
                        </button>
                      </form>
                    )}

                    {popover === 'customField' && (() => {
                      const baseGroups = sortByPosition(board.baseCustomFieldGroups ?? []);
                      const chosenBase = baseGroups.find((bg) => bg.id === selectedBaseGroupId);
                      const cardGroups = sortByPosition(
                        (board.customFieldGroups ?? []).filter((g) => g.cardId === card.id),
                      );
                      return (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const trimmed = newCustomGroupTitle.trim();
                            if (!trimmed) return;
                            const clonedFields = chosenBase
                              ? chosenBase.fields.map((f, idx) => ({
                                  fieldId: crypto.randomUUID(),
                                  name: f.name,
                                  showOnFrontOfCard: f.showOnFrontOfCard,
                                  position: DEFAULT_GAP * (idx + 1),
                                }))
                              : undefined;
                            await enqueueOp('CUSTOM_FIELD_GROUP_CREATED', {
                              groupId: crypto.randomUUID(),
                              cardId: card.id,
                              name: trimmed,
                              position: positionAtBottom(cardGroups[cardGroups.length - 1]?.position),
                              ...(clonedFields && clonedFields.length > 0 ? { fields: clonedFields } : {}),
                            });
                            setSelectedBaseGroupId('');
                            setNewCustomGroupTitle('');
                            setPopover('none');
                          }}
                          className="mt-2 bg-surface-modal shadow-block-lg border border-border-light p-3 space-y-2.5 z-20"
                        >
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-semibold text-text-primary">
                              Add Custom Field Group
                            </p>
                            <button
                              type="button"
                              onClick={() => setPopover('none')}
                              className="h-7 w-7 inline-flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <label className="text-[11px] font-medium text-text-secondary">
                                Base group
                              </label>
                              {onOpenBaseGroupsModal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPopover('none');
                                    onOpenBaseGroupsModal();
                                  }}
                                  className="text-[10px] font-medium text-brand-primary hover:underline cursor-pointer"
                                >
                                  Manage templates
                                </button>
                              )}
                            </div>
                            <select
                              value={selectedBaseGroupId}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                setSelectedBaseGroupId(nextId);
                                const found = baseGroups.find((bg) => bg.id === nextId);
                                if (found) {
                                  setNewCustomGroupTitle(found.name);
                                }
                              }}
                              className="w-full h-8 border border-border-light bg-surface-modal px-2 text-xs text-text-primary focus:border-brand-action focus:outline-none"
                            >
                              <option value="">Without base group</option>
                              {baseGroups.map((bg) => (
                                <option key={bg.id} value={bg.id}>
                                  {bg.name} ({bg.fields.length})
                                </option>
                              ))}
                            </select>
                          </div>

                          {chosenBase && chosenBase.fields.length > 0 && (
                            <div className="space-y-1">
                              <p className="text-[10px] font-medium uppercase tracking-wider text-text-muted">
                                Fields to copy
                              </p>
                              <div className="flex flex-wrap gap-1">
                                {chosenBase.fields.map((f, idx) => (
                                  <span
                                    key={idx}
                                    className="border border-border-light bg-surface-subtle px-1.5 py-0.5 text-[10px] text-text-secondary"
                                  >
                                    {f.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          <div className="space-y-1">
                            <label className="block text-[11px] font-medium text-text-secondary">
                              Title
                            </label>
                            <input
                              type="text"
                              value={newCustomGroupTitle}
                              onChange={(e) => setNewCustomGroupTitle(e.target.value)}
                              placeholder="My Custom Group"
                              maxLength={120}
                              required
                              autoFocus
                              className="w-full h-8 border border-brand-action px-2.5 text-xs focus:outline-none"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={!newCustomGroupTitle.trim()}
                            className="w-full h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                          >
                            Add custom field group
                          </button>
                        </form>
                      );
                    })()}
                  </div>

                  {/* ACTIONS */}
                  <div className="space-y-1.5 pt-2 border-t border-border-light">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                      Actions
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleToggleAssignee(currentUser.id)}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      {isSelfAssigned ? (
                        <>
                          <UserMinus className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Leave
                        </>
                      ) : (
                        <>
                          <UserCheck className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Join
                        </>
                      )}
                    </button>

                    {onDuplicateCard && (
                      <button
                        type="button"
                        disabled={duplicatingCard}
                        onClick={() => void handleDuplicateCurrentCard()}
                        className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary disabled:opacity-60 cursor-pointer shadow-block-xs"
                      >
                        <Copy className="h-3.5 w-3.5 text-text-secondary shrink-0" />
                        {duplicatingCard ? 'Duplicating...' : 'Duplicate'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleArchiveCard()}
                      className="w-full h-9 flex items-center gap-2 border border-border-light bg-surface-subtle hover:bg-surface-hover px-3 text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                    >
                      <Archive className="h-3.5 w-3.5 text-text-secondary shrink-0" /> Archive
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteCard()}
                      className="w-full h-9 flex items-center gap-2 border border-red-200 bg-red-50/70 hover:bg-red-100 px-3 text-xs font-medium text-status-danger cursor-pointer shadow-block-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" /> Delete
                    </button>
                  </div>
                </>
              )}
            </aside>
          </div>
        </div>
      </div>

      {/* Inline Markdown Image Lightbox */}
      {inlineLightbox && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setInlineLightbox(null);
          }}
        >
          <div className="max-w-5xl w-full max-h-[90vh] flex flex-col bg-surface-modal border border-border-light shadow-block-lg">
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border-light bg-surface-subtle shrink-0">
              <p className="text-xs font-semibold text-text-primary truncate">
                {inlineLightbox.alt || 'Image'}
              </p>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={inlineLightbox.src.replace(/\?inline=1$/i, '')}
                  download={inlineLightbox.alt || undefined}
                  className="h-8 px-2.5 inline-flex items-center gap-1 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary shadow-block-xs"
                >
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
                <a
                  href={inlineLightbox.src}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-2.5 inline-flex items-center gap-1 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary shadow-block-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open
                </a>
                <button
                  type="button"
                  onClick={() => setInlineLightbox(null)}
                  aria-label="Close image preview"
                  className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-modal text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-4 flex items-center justify-center bg-bg-projects">
              <img
                src={inlineLightbox.src}
                alt={inlineLightbox.alt}
                className="max-h-[74vh] max-w-full object-contain border border-border-light shadow-block-md"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
