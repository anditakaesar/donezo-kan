import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import {
  Archive,
  CalendarRange,
  Eye,
  LayoutGrid,
  LayoutList,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { SyncEngine, SyncEngineStatus } from '../../sync/SyncEngine';
import { computeInsertPosition, positionAtBottom, sortByPosition } from '../../sync/position';
import { useBoardSync } from '../../sync/useBoardSync';
import type { BoardSummary, ProjectSummary, User } from '../../types/auth';
import type { CardEntity, ListEntity } from '../../types/board';
import { LIST_COLOR_PRESETS, getDueStatus, getProjectCanvasStyle } from '../../ui/presets';
import { buildDuplicateCardPayload } from '../../ui/duplicateCard';
import {
  buildBoardUrl,
  navigate,
  saveLastOpenedBoard,
  type BoardViewMode,
} from '../../ui/router';
import { Avatar, Modal } from '../ui/Primitives';
import { ProjectBackgroundPicker } from '../projects/ProjectBackgroundPicker';
import { ArchivedCardsDrawer } from './ArchivedCardsDrawer';
import { BaseCustomFieldGroupsModal } from './BaseCustomFieldGroupsModal';
import { BoardTimelineView } from './BoardTimelineView';
import { CardDetailModal } from './CardDetailModal';
import { KanbanCardOverlay, type CardDisplayMeta } from './KanbanCard';
import { KanbanColumn, KanbanColumnOverlay } from './KanbanColumn';

type DueFilter = 'all' | 'overdue' | 'soon' | 'completed' | 'none';

export function BoardWorkspacePage({
  engine,
  syncStatus,
  currentUser,
  projectId,
  boardId,
  selectedCardId,
  boardView,
  onProjectInfoLoaded,
  onOpenMembersModal,
  onBoardRevoked,
}: {
  engine: SyncEngine;
  syncStatus: SyncEngineStatus | null;
  currentUser: User;
  projectId: string;
  boardId: string;
  selectedCardId: string | null;
  boardView: BoardViewMode;
  onProjectInfoLoaded: (project: ProjectSummary | null) => void;
  onOpenMembersModal: (opts: {
    projectId: string;
    projectName: string;
    boardId: string;
    boardName: string;
    canManageBoard: boolean;
    canManageProject: boolean;
  }) => void;
  onBoardRevoked: (boardName?: string) => void;
}) {
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [boardsError, setBoardsError] = useState<string | null>(null);

  // Filters
  const [memberFilter, setMemberFilter] = useState<string>('all');
  const [labelFilter, setLabelFilter] = useState<string>('all');
  const [dueFilter, setDueFilter] = useState<DueFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Mobile single-column list switcher + viewport breakpoint tracking.
  // Only one of the mobile or desktop Kanban layouts may be mounted inside <DndContext>
  // at a time: mounting both via CSS `md:hidden` / `hidden md:flex` registers duplicate
  // @dnd-kit useSortable IDs for the first list using display:none (0,0) rects, causing
  // dragged cards and siblings in the first list to jump/fly visually.
  const [mobileListId, setMobileListId] = useState<string | null>(null);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 48rem)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(min-width: 48rem)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches);
    setIsDesktopViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Create Board modal
  const [createBoardOpen, setCreateBoardOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [creatingBoard, setCreatingBoard] = useState(false);

  // Board Settings menu & Rename modal
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [renameBoardOpen, setRenameBoardOpen] = useState(false);
  const [renameBoardDraft, setRenameBoardDraft] = useState('');
  const [bgModalOpen, setBgModalOpen] = useState(false);
  const [bgDraft, setBgDraft] = useState<string | null>(null);
  const [savingBg, setSavingBg] = useState(false);
  const [archiveDrawerOpen, setArchiveDrawerOpen] = useState(false);
  const [baseGroupsModalOpen, setBaseGroupsModalOpen] = useState(false);
  const boardMenuRef = useRef<HTMLDivElement>(null);

  // Horizontal click-and-drag scrolling when dragging empty board canvas space
  const boardCanvasRef = useRef<HTMLDivElement>(null);
  const canvasPanRef = useRef<{ startX: number; startScrollLeft: number } | null>(null);
  const [isPanningCanvas, setIsPanningCanvas] = useState(false);

  useEffect(() => {
    setArchiveDrawerOpen(false);
    setBaseGroupsModalOpen(false);
  }, [boardId]);

  // Inline Add List composer
  const [addingList, setAddingList] = useState(false);
  const [newListTitle, setNewListTitle] = useState('');
  const [newListColor, setNewListColor] = useState<string>(LIST_COLOR_PRESETS[0].hex);

  // DnD state (insertion indicator during onDragOver, single op on onDragEnd,
  // plus synchronous optimistic overrides so drops never flash/snap back while IDB writes)
  const [activeDragCard, setActiveDragCard] = useState<CardEntity | null>(null);
  const [activeDragList, setActiveDragList] = useState<ListEntity | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ listId: string; index: number } | null>(
    null,
  );
  const [pendingCardMove, setPendingCardMove] = useState<{
    cardId: string;
    listId: string;
    position: number;
  } | null>(null);
  const [pendingListMove, setPendingListMove] = useState<{
    listId: string;
    position: number;
  } | null>(null);

  const boardSync = useBoardSync(engine, boardId);
  const visibleBoard = boardSync.visibleBoard;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  // When dragging a list, restrict collision candidates strictly to `list:*` containers
  // so horizontal SortableContext smoothly shifts adjacent lists and displays the empty drop shell.
  const collisionDetection: CollisionDetection = useCallback((args) => {
    const activeId = String(args.active.id);
    if (activeId.startsWith('list:')) {
      const listContainers = args.droppableContainers.filter((c) =>
        String(c.id).startsWith('list:'),
      );
      return closestCorners({ ...args, droppableContainers: listContainers });
    }
    return closestCorners(args);
  }, []);

  // Load project + sibling board tabs
  useEffect(() => {
    let cancelled = false;
    async function loadProjectAndBoards() {
      setBoardsError(null);
      try {
        const [{ projects }, { boards: boardList }] = await Promise.all([
          defaultApiClient.listProjects(),
          defaultApiClient.listBoards(projectId),
        ]);
        if (cancelled) return;
        const foundProject = projects.find((p) => p.id === projectId) ?? null;
        setProject(foundProject);
        onProjectInfoLoaded(foundProject);
        setBoards(boardList);
      } catch (err) {
        if (!cancelled) {
          setBoardsError(err instanceof ApiError ? err.message : null);
        }
      }
    }
    void loadProjectAndBoards();
    return () => {
      cancelled = true;
    };
  }, [projectId, boardId]);

  // Remember last opened board for TopBar "Boards" nav
  useEffect(() => {
    saveLastOpenedBoard(currentUser.id, {
      projectId,
      boardId,
      boardName: visibleBoard?.name,
    });
  }, [currentUser.id, projectId, boardId, visibleBoard?.name]);

  // Notify parent when live BOARD_ACCESS_REVOKED occurs
  useEffect(() => {
    if (boardSync.revoked) {
      onBoardRevoked(visibleBoard?.name ?? boards.find((b) => b.id === boardId)?.name);
    }
  }, [boardSync.revoked]);

  // Lists with synchronous optimistic reorder applied during drop commit
  const orderedLists = useMemo(() => {
    if (!visibleBoard) return [];
    if (!pendingListMove) return visibleBoard.lists;
    return sortByPosition(
      visibleBoard.lists.map((l) =>
        l.id === pendingListMove.listId ? { ...l, position: pendingListMove.position } : l,
      ),
    );
  }, [visibleBoard, pendingListMove]);

  // Keep mobile list switcher pointing to a valid list
  useEffect(() => {
    if (orderedLists.length === 0) {
      setMobileListId(null);
      return;
    }
    if (!mobileListId || !orderedLists.some((l) => l.id === mobileListId)) {
      setMobileListId(orderedLists[0].id);
    }
  }, [orderedLists, mobileListId]);

  useEffect(() => {
    if (!boardMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (boardMenuRef.current && !boardMenuRef.current.contains(e.target as Node)) {
        setBoardMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [boardMenuOpen]);

  useEffect(() => {
    if (!isPanningCanvas) return;
    const onMouseMove = (e: MouseEvent) => {
      const pan = canvasPanRef.current;
      const el = boardCanvasRef.current;
      if (!pan || !el) return;
      el.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startX);
    };
    const stopPan = () => {
      canvasPanRef.current = null;
      setIsPanningCanvas(false);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', stopPan);
    window.addEventListener('blur', stopPan);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', stopPan);
      window.removeEventListener('blur', stopPan);
    };
  }, [isPanningCanvas]);

  const handleCanvasMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.button !== 0 || activeDragCard || activeDragList) return;
      const el = boardCanvasRef.current;
      if (!el || el.scrollWidth <= el.clientWidth) return;
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        target.closest(
          '[data-kanban-column], button, a, input, textarea, select, form, [role="button"], [role="dialog"]',
        )
      ) {
        return;
      }
      if (
        document.activeElement instanceof HTMLElement &&
        (document.activeElement.tagName === 'INPUT' ||
          document.activeElement.tagName === 'TEXTAREA')
      ) {
        document.activeElement.blur();
      }
      e.preventDefault();
      canvasPanRef.current = {
        startX: e.clientX,
        startScrollLeft: el.scrollLeft,
      };
      setIsPanningCanvas(true);
    },
    [activeDragCard, activeDragList],
  );

  const effectiveRole = visibleBoard?.effectiveRole ?? 'viewer';
  const canWrite = effectiveRole === 'owner' || effectiveRole === 'editor';
  const isBoardOwner = effectiveRole === 'owner';
  const canCreateBoard = project?.role === 'owner' || project?.role === 'admin';
  const isOffline =
    syncStatus?.wsStatus === 'offline' || syncStatus?.wsStatus === 'disconnected';

  // Pending card IDs for subtle amber cloud indicator on queued optimistic cards
  const pendingCardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const op of boardSync.pendingOps) {
      const p = op.payload as Record<string, unknown>;
      if (typeof p.cardId === 'string') {
        ids.add(p.cardId);
      }
    }
    return ids;
  }, [boardSync.pendingOps]);

  // Precompute card display metadata (labels, assignees, checklist progress, comment count)
  const cardMetaMap = useMemo(() => {
    const map = new Map<string, CardDisplayMeta>();
    if (!visibleBoard) return map;

    const labelById = new Map(visibleBoard.labels.map((lb) => [lb.id, lb]));
    const memberById = new Map(visibleBoard.members.map((m) => [m.userId, m]));
    const taskListToCard = new Map(visibleBoard.taskLists.map((tl) => [tl.id, tl.cardId]));

    for (const c of visibleBoard.cards) {
      map.set(c.id, {
        labels: [],
        assignees: [],
        commentCount: 0,
        totalTasks: 0,
        completedTasks: 0,
        hasPendingSync: pendingCardIds.has(c.id),
        frontCustomFields: [],
      });
    }

    for (const cl of visibleBoard.cardLabels) {
      const entry = map.get(cl.cardId);
      const lb = labelById.get(cl.labelId);
      if (entry && lb) entry.labels.push(lb);
    }

    for (const ca of visibleBoard.cardAssignees) {
      const entry = map.get(ca.cardId);
      const member = memberById.get(ca.userId);
      if (entry && member) entry.assignees.push(member);
    }

    for (const cm of visibleBoard.comments) {
      const entry = map.get(cm.cardId);
      if (entry) entry.commentCount += 1;
    }

    for (const tk of visibleBoard.tasks) {
      const cid = taskListToCard.get(tk.taskListId);
      if (!cid) continue;
      const entry = map.get(cid);
      if (entry) {
        entry.totalTasks += 1;
        if (tk.isCompleted) entry.completedTasks += 1;
      }
    }

    // Collect non-empty "Show on front of card" custom fields sorted by group position then field position
    const orderedGroupsByCard = new Map<string, string[]>();
    for (const grp of sortByPosition(visibleBoard.customFieldGroups ?? [])) {
      const list = orderedGroupsByCard.get(grp.cardId);
      if (list) list.push(grp.id);
      else orderedGroupsByCard.set(grp.cardId, [grp.id]);
    }
    const fieldsByGroup = new Map<string, typeof visibleBoard.customFields>();
    for (const cf of visibleBoard.customFields ?? []) {
      const list = fieldsByGroup.get(cf.groupId);
      if (list) list.push(cf);
      else fieldsByGroup.set(cf.groupId, [cf]);
    }
    for (const [cid, groupIds] of orderedGroupsByCard.entries()) {
      const entry = map.get(cid);
      if (!entry) continue;
      const frontFields: Array<{ id: string; name: string; value: string }> = [];
      for (const gid of groupIds) {
        const gFields = sortByPosition(fieldsByGroup.get(gid) ?? []);
        for (const cf of gFields) {
          if (cf.showOnFrontOfCard && cf.value.trim().length > 0) {
            frontFields.push({ id: cf.id, name: cf.name, value: cf.value.trim() });
          }
        }
      }
      entry.frontCustomFields = frontFields;
    }

    return map;
  }, [visibleBoard, pendingCardIds]);

  // Filtered cards grouped by listId (with synchronous optimistic card move applied on drop)
  const cardsByList = useMemo(() => {
    const grouped = new Map<string, CardEntity[]>();
    if (!visibleBoard) return grouped;

    for (const l of orderedLists) {
      grouped.set(l.id, []);
    }

    const q = searchQuery.trim().toLowerCase();

    for (const rawCard of visibleBoard.cards) {
      const card =
        pendingCardMove && rawCard.id === pendingCardMove.cardId
          ? { ...rawCard, listId: pendingCardMove.listId, position: pendingCardMove.position }
          : rawCard;

      const meta = cardMetaMap.get(card.id);
      if (q) {
        const matchesTitle = card.title.toLowerCase().includes(q);
        const matchesDesc = (card.description ?? '').toLowerCase().includes(q);
        const matchesLabel = meta?.labels.some((lb) => lb.name.toLowerCase().includes(q)) ?? false;
        const cardGroupIds = new Set(
          (visibleBoard.customFieldGroups ?? [])
            .filter((g) => g.cardId === card.id)
            .map((g) => g.id),
        );
        const matchesCustomField = (visibleBoard.customFields ?? []).some(
          (cf) =>
            cardGroupIds.has(cf.groupId) &&
            (cf.value.toLowerCase().includes(q) || cf.name.toLowerCase().includes(q)),
        );
        if (!matchesTitle && !matchesDesc && !matchesLabel && !matchesCustomField) continue;
      }
      if (memberFilter !== 'all') {
        if (!meta?.assignees.some((m) => m.userId === memberFilter)) continue;
      }
      if (labelFilter !== 'all') {
        if (!meta?.labels.some((lb) => lb.id === labelFilter)) continue;
      }
      if (dueFilter !== 'all') {
        if (dueFilter === 'none') {
          if (card.dueDate) continue;
        } else {
          if (!card.dueDate) continue;
          const st = getDueStatus(card.dueDate, card.isDueCompleted);
          if (dueFilter === 'overdue' && st !== 'overdue') continue;
          if (dueFilter === 'soon' && st !== 'soon') continue;
          if (dueFilter === 'completed' && st !== 'completed') continue;
        }
      }

      const bucket = grouped.get(card.listId);
      if (bucket) bucket.push(card);
    }

    for (const [lid, listCards] of grouped.entries()) {
      grouped.set(lid, sortByPosition(listCards));
    }

    return grouped;
  }, [
    visibleBoard,
    orderedLists,
    pendingCardMove,
    cardMetaMap,
    searchQuery,
    memberFilter,
    labelFilter,
    dueFilter,
  ]);

  const hasActiveFilters =
    memberFilter !== 'all' ||
    labelFilter !== 'all' ||
    dueFilter !== 'all' ||
    searchQuery.trim().length > 0;

  const filteredCards = useMemo(() => {
    const out: CardEntity[] = [];
    for (const l of orderedLists) {
      const listCards = cardsByList.get(l.id);
      if (listCards) out.push(...listCards);
    }
    return out;
  }, [orderedLists, cardsByList]);

  // --- Board Actions ---

  async function handleCreateBoard(e: FormEvent) {
    e.preventDefault();
    const trimmed = newBoardName.trim();
    if (!trimmed || creatingBoard) return;
    setCreatingBoard(true);
    try {
      const { board: created } = await defaultApiClient.createBoard(projectId, trimmed);
      setBoards((prev) => [...prev, created]);
      setNewBoardName('');
      setCreateBoardOpen(false);
      navigate(buildBoardUrl(projectId, created.id));
    } catch (err) {
      setBoardsError(err instanceof ApiError ? err.message : 'Failed to create board.');
    } finally {
      setCreatingBoard(false);
    }
  }

  async function handleRenameBoard(e: FormEvent) {
    e.preventDefault();
    const trimmed = renameBoardDraft.trim();
    if (!trimmed) return;
    try {
      const { board: updated } = await defaultApiClient.updateBoard(boardId, { name: trimmed });
      setBoards((prev) => prev.map((b) => (b.id === updated.id ? { ...b, name: updated.name } : b)));
      setRenameBoardOpen(false);
      await boardSync.refresh();
    } catch (err) {
      setBoardsError(err instanceof ApiError ? err.message : 'Failed to rename board.');
    }
  }

  async function handleDeleteBoard() {
    const currentName = visibleBoard?.name ?? 'this board';
    if (!window.confirm(`Delete board "${currentName}"?`)) return;
    try {
      await defaultApiClient.deleteBoard(boardId);
      const remaining = boards.filter((b) => b.id !== boardId);
      if (remaining.length > 0) {
        navigate(buildBoardUrl(projectId, remaining[0].id), { replace: true });
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      setBoardsError(err instanceof ApiError ? err.message : 'Failed to delete board.');
    }
  }

  async function handleAddList(e: FormEvent) {
    e.preventDefault();
    if (!visibleBoard || !canWrite) return;
    const trimmed = newListTitle.trim();
    if (!trimmed) return;
    const lastPos = orderedLists[orderedLists.length - 1]?.position;
    const listId = crypto.randomUUID();
    await boardSync.enqueueOp('LIST_CREATED', {
      listId,
      title: trimmed,
      color: newListColor,
      position: positionAtBottom(lastPos),
    });
    setNewListTitle('');
    setAddingList(false);
    setMobileListId(listId);
  }

  async function handleCreateCard(listId: string, title: string) {
    if (!visibleBoard || !canWrite) return;
    const listCards = sortByPosition(visibleBoard.cards.filter((c) => c.listId === listId));
    await boardSync.enqueueOp('CARD_CREATED', {
      cardId: crypto.randomUUID(),
      listId,
      title,
      position: positionAtBottom(listCards[listCards.length - 1]?.position),
    });
  }

  async function handleDuplicateCard(sourceCardId: string, opts?: { openAfter?: boolean }) {
    if (!visibleBoard || !canWrite) return;
    const payload = buildDuplicateCardPayload(visibleBoard, sourceCardId);
    if (!payload) return;
    await boardSync.enqueueOp('CARD_DUPLICATED', payload);
    if (opts?.openAfter) {
      openCard(payload.cardId);
    }
  }

  async function handleArchiveCard(cardId: string) {
    if (!visibleBoard || !canWrite) return;
    await boardSync.enqueueOp('CARD_ARCHIVED', { cardId });
    if (selectedCardId === cardId) {
      closeCard();
    }
  }

  async function handleDeleteCard(cardId: string) {
    if (!visibleBoard || !canWrite) return;
    await boardSync.enqueueOp('CARD_DELETED', { cardId });
    if (selectedCardId === cardId) {
      closeCard();
    }
  }

  async function handleToggleListDone(listId: string, isDone: boolean) {
    if (!visibleBoard || !canWrite) return;
    await boardSync.enqueueOp('LIST_UPDATED', { listId, isDone });
  }

  async function handleArchiveListCards(listId: string, cardIds: string[]) {
    if (!visibleBoard || !canWrite || cardIds.length === 0) return;
    await boardSync.enqueueOp('LIST_CARDS_ARCHIVED', { listId, cardIds });
    if (selectedCardId && cardIds.includes(selectedCardId)) {
      closeCard();
    }
  }

  // --- @dnd-kit Handlers (Indicator on onDragOver, Single Op on onDragEnd) ---

  function computeCardDropTarget(
    movingCard: CardEntity,
    overId: string,
    overData?: Record<string, unknown>,
  ): { listId: string; index: number } | null {
    if (!visibleBoard) return null;

    // Dropping over a list container
    if (overId.startsWith('list:')) {
      const targetListId = overId.slice('list:'.length);
      const fullList = cardsByList.get(targetListId) ?? [];
      return { listId: targetListId, index: fullList.length };
    }

    // Dropping over another card
    const overCard =
      (overData?.card as CardEntity | undefined) ?? visibleBoard.cards.find((c) => c.id === overId);
    if (!overCard) return null;

    const targetListId = overCard.listId;
    const fullList = cardsByList.get(targetListId) ?? [];
    const overFullIndex = fullList.findIndex((c) => c.id === overCard.id);
    if (overFullIndex === -1) return null;

    if (movingCard.listId === targetListId) {
      const oldIndex = fullList.findIndex((c) => c.id === movingCard.id);
      if (oldIndex === overFullIndex) return null;
      return {
        listId: targetListId,
        index: oldIndex < overFullIndex ? overFullIndex + 1 : overFullIndex,
      };
    }

    return { listId: targetListId, index: overFullIndex };
  }

  function handleDragStart(event: DragStartEvent) {
    if (!canWrite) return;
    const data = event.active.data.current as
      | { type?: string; card?: CardEntity; list?: ListEntity }
      | undefined;
    if (data?.type === 'card' && data.card) {
      setActiveDragCard(data.card);
      setActiveDragList(null);
    } else if (data?.type === 'list' && data.list) {
      setActiveDragList(data.list);
      setActiveDragCard(null);
    } else {
      setActiveDragCard(null);
      setActiveDragList(null);
    }
    setDropIndicator(null);
  }

  function handleDragOver(event: DragOverEvent) {
    if (!canWrite) return;
    const activeData = event.active.data.current as { type?: string; card?: CardEntity } | undefined;
    if (activeData?.type !== 'card' || !activeData.card || !event.over) {
      setDropIndicator(null);
      return;
    }

    const target = computeCardDropTarget(
      activeData.card,
      String(event.over.id),
      event.over.data.current as Record<string, unknown> | undefined,
    );
    setDropIndicator(target);
  }

  function handleDragCancel() {
    setActiveDragCard(null);
    setActiveDragList(null);
    setDropIndicator(null);
  }

  async function handleDragEnd(event: DragEndEvent) {
    const draggedCard = activeDragCard;
    const currentIndicator = dropIndicator;
    setActiveDragCard(null);
    setActiveDragList(null);
    setDropIndicator(null);

    if (!canWrite || !visibleBoard || !event.over) return;

    const activeId = String(event.active.id);
    const overId = String(event.over.id);

    // 1. Column (List) Reorder
    if (activeId.startsWith('list:')) {
      const movingListId = activeId.slice('list:'.length);
      let targetListId = overId.startsWith('list:') ? overId.slice('list:'.length) : null;
      if (!targetListId) {
        const overCard = visibleBoard.cards.find((c) => c.id === overId);
        targetListId = overCard?.listId ?? null;
      }
      if (!targetListId || movingListId === targetListId) return;

      const sortedLists = sortByPosition(visibleBoard.lists);
      const oldIdx = sortedLists.findIndex((l) => l.id === movingListId);
      const newIdx = sortedLists.findIndex((l) => l.id === targetListId);
      if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return;

      const siblings = sortedLists.filter((l) => l.id !== movingListId);
      const pos = computeInsertPosition(siblings, newIdx);

      // Apply synchronously so the column stays at its dropped slot while IDB commits
      setPendingListMove({ listId: movingListId, position: pos });
      try {
        await boardSync.enqueueOp('LIST_MOVED', { listId: movingListId, position: pos });
      } finally {
        setPendingListMove(null);
      }
      return;
    }

    // 2. Card Reorder / Cross-Column Move (strictly ONE op on onDragEnd)
    const movingCard = draggedCard ?? visibleBoard.cards.find((c) => c.id === activeId);
    if (!movingCard) return;

    const target =
      currentIndicator ??
      computeCardDropTarget(
        movingCard,
        overId,
        event.over.data.current as Record<string, unknown> | undefined,
      );
    if (!target) return;

    // Compute insert index in the full unfiltered list so positions stay exact even if filtered
    const visibleTargetCards = cardsByList.get(target.listId) ?? [];
    const allTargetCards = sortByPosition(
      visibleBoard.cards.filter((c) => c.listId === target.listId && c.id !== movingCard.id),
    );

    let insertPos: number;
    if (visibleTargetCards.length === 0 || target.index >= visibleTargetCards.length) {
      insertPos = positionAtBottom(allTargetCards[allTargetCards.length - 1]?.position);
    } else {
      const targetVisibleWithoutMoving = visibleTargetCards.filter((c) => c.id !== movingCard.id);
      const adjustedIdx =
        movingCard.listId === target.listId &&
        visibleTargetCards.findIndex((c) => c.id === movingCard.id) < target.index
          ? target.index - 1
          : target.index;
      const beforeCard = targetVisibleWithoutMoving[adjustedIdx];
      if (!beforeCard) {
        insertPos = positionAtBottom(allTargetCards[allTargetCards.length - 1]?.position);
      } else {
        const idxInFull = allTargetCards.findIndex((c) => c.id === beforeCard.id);
        insertPos = computeInsertPosition(
          allTargetCards,
          idxInFull === -1 ? allTargetCards.length : idxInFull,
        );
      }
    }

    // Apply synchronously on drop so the card renders immediately in the destination list
    // without snapping back to the origin list while IndexedDB persists the op.
    setPendingCardMove({
      cardId: movingCard.id,
      listId: target.listId,
      position: insertPos,
    });
    try {
      await boardSync.enqueueOp('CARD_MOVED', {
        cardId: movingCard.id,
        listId: target.listId,
        position: insertPos,
      });
    } finally {
      setPendingCardMove(null);
    }
  }

  function openCard(cardId: string) {
    navigate(buildBoardUrl(projectId, boardId, cardId, boardView));
  }

  function closeCard() {
    navigate(buildBoardUrl(projectId, boardId, null, boardView), { replace: true });
  }

  function switchBoardView(nextView: BoardViewMode) {
    if (nextView === boardView) return;
    navigate(buildBoardUrl(projectId, boardId, selectedCardId, nextView), { replace: true });
  }

  async function handleSaveProjectBackground(e: FormEvent) {
    e.preventDefault();
    if (!project) return;
    setSavingBg(true);
    setBoardsError(null);
    try {
      const { project: updated } = await defaultApiClient.updateProject(project.id, {
        backgroundColor: bgDraft,
      });
      const merged: ProjectSummary = {
        ...project,
        ...updated,
        backgroundColor: updated.backgroundColor ?? null,
      };
      setProject(merged);
      onProjectInfoLoaded(merged);
      setBgModalOpen(false);
    } catch (err) {
      setBoardsError(err instanceof ApiError ? err.message : 'Failed to update project background.');
    } finally {
      setSavingBg(false);
    }
  }

  const activeMobileList: ListEntity | undefined = orderedLists.find((l) => l.id === mobileListId);
  const projectCanvasStyle = useMemo(
    () => getProjectCanvasStyle(project?.backgroundColor),
    [project?.backgroundColor],
  );

  return (
    <div
      style={projectCanvasStyle}
      className="h-[calc(100dvh-52px)] bg-bg-board flex flex-col overflow-hidden"
    >
      {/* Row 2: Horizontal Board Tabs (42px) */}
      <div className="h-[42px] bg-bg-tabbar border-b border-white/12 px-3 sm:px-5 flex items-center gap-1 overflow-x-auto shrink-0">
        {boards.map((b) => {
          const active = b.id === boardId;
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => navigate(buildBoardUrl(projectId, b.id))}
              className={`relative h-full px-3.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                active
                  ? 'bg-bg-tab-active text-white font-semibold'
                  : 'text-text-inverse-muted hover:text-white hover:bg-white/5'
              }`}
            >
              {b.name}
              {active && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] bg-brand-accent" />
              )}
            </button>
          );
        })}

        {canCreateBoard && (
          <button
            type="button"
            onClick={() => {
              setNewBoardName('');
              setCreateBoardOpen(true);
            }}
            aria-label="Create new board"
            title="Create new board"
            className="ml-1 h-7 w-7 bg-white/8 hover:bg-white/15 border border-white/12 text-text-inverse flex items-center justify-center shrink-0 cursor-pointer shadow-block-xs"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Slim Non-Blocking Offline Banner */}
      {isOffline && (
        <div className="bg-[#FEF3C7] text-[#92400E] px-4 py-1.5 text-xs font-medium flex items-center justify-center gap-2 border-b border-amber-300 shrink-0">
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>
            You&apos;re offline — edits are saved locally in IndexedDB and will sync automatically
            when reconnected.
          </span>
        </div>
      )}

      {/* Row 3: Board Filter Toolbar — all controls strictly unified to h-8 */}
      <div className="min-h-[48px] px-3 sm:px-5 py-2 border-b border-board-control-border shrink-0 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Desktop (>= md): Full inline members + filters */}
          <div className="hidden md:flex flex-wrap items-center gap-2">
            {/* Board member avatars + Members & RBAC button */}
            <div className="flex items-center gap-1.5 h-8">
              <div className="flex items-center gap-1">
                {(visibleBoard?.members ?? []).slice(0, 4).map((m) => (
                  <Avatar key={m.userId} name={m.name} seed={m.userId} size="md" />
                ))}
              </div>
              <button
                type="button"
                title="Board Members & Access"
                onClick={() =>
                  onOpenMembersModal({
                    projectId,
                    projectName: project?.name ?? 'Project',
                    boardId,
                    boardName: visibleBoard?.name ?? 'Board',
                    canManageBoard: isBoardOwner,
                    canManageProject: project?.role === 'owner' || project?.role === 'admin',
                  })
                }
                className="h-8 w-8 bg-board-control-bg hover:bg-board-control-hover border border-board-control-border text-text-board flex items-center justify-center cursor-pointer shadow-block-xs"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Filters — exact h-8 across every select and card search field */}
            <select
              aria-label="Filter by member"
              value={memberFilter}
              onChange={(e) => setMemberFilter(e.target.value)}
              className="h-8 bg-board-control-bg border border-board-control-border px-2.5 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
            >
              <option value="all">
                Members: All
              </option>
              {(visibleBoard?.members ?? []).map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by label"
              value={labelFilter}
              onChange={(e) => setLabelFilter(e.target.value)}
              className="h-8 bg-board-control-bg border border-board-control-border px-2.5 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
            >
              <option value="all">
                Labels: All
              </option>
              {(visibleBoard?.labels ?? []).map((lb) => (
                <option key={lb.id} value={lb.id}>
                  {lb.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by due date"
              value={dueFilter}
              onChange={(e) => setDueFilter(e.target.value as DueFilter)}
              className="h-8 bg-board-control-bg border border-board-control-border px-2.5 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
            >
              <option value="all">
                Due: All
              </option>
              <option value="overdue">
                Overdue
              </option>
              <option value="soon">
                Due in 24h
              </option>
              <option value="completed">
                Completed
              </option>
              <option value="none">
                No due date
              </option>
            </select>

            <div className="relative h-8 flex items-center">
              <Search className="h-3.5 w-3.5 text-text-board-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cards..."
                className="w-44 sm:w-56 h-8 bg-board-control-bg border border-board-control-border pl-8 pr-3 text-xs text-text-board placeholder:text-text-board-muted focus:border-brand-primary focus:outline-none shadow-block-xs"
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setMemberFilter('all');
                  setLabelFilter('all');
                  setDueFilter('all');
                  setSearchQuery('');
                }}
                className="h-8 inline-flex items-center px-2.5 border border-brand-primary bg-board-control-bg text-xs font-medium text-brand-primary hover:bg-board-control-hover cursor-pointer"
              >
                Clear filters
              </button>
            )}
          </div>

          {/* Mobile (< md): Compact Filter toggle */}
          <button
            type="button"
            onClick={() => setMobileFiltersOpen((v) => !v)}
            aria-expanded={mobileFiltersOpen}
            className={`md:hidden h-8 inline-flex items-center gap-1.5 border px-2.5 text-xs font-medium cursor-pointer shadow-block-xs ${
              mobileFiltersOpen || hasActiveFilters
                ? 'bg-brand-primary border-brand-primary-hover text-white'
                : 'bg-board-control-bg hover:bg-board-control-hover border-board-control-border text-text-board'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>Filters</span>
            {hasActiveFilters && <span className="h-1.5 w-1.5 bg-brand-accent" />}
          </button>

          {/* Right: View Switcher + Archived Drawer + Viewer Badge + Board Settings Menu */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Segmented Board | Timeline Switcher (h-8) */}
            <div className="inline-flex border border-board-control-border bg-board-control-bg shadow-block-xs">
              <button
                type="button"
                onClick={() => switchBoardView('board')}
                className={`h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium cursor-pointer border-r border-board-control-border ${
                  boardView === 'board'
                    ? 'bg-brand-primary text-white'
                    : 'text-text-board hover:bg-board-control-hover'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>Board</span>
              </button>
              <button
                type="button"
                onClick={() => switchBoardView('timeline')}
                className={`h-8 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium cursor-pointer ${
                  boardView === 'timeline'
                    ? 'bg-brand-primary text-white'
                    : 'text-text-board hover:bg-board-control-hover'
                }`}
              >
                <CalendarRange className="h-3.5 w-3.5" />
                <span>Timeline</span>
              </button>
            </div>

            {/* Archived Cards Drawer Trigger (h-8) */}
            <button
              type="button"
              onClick={() => setArchiveDrawerOpen(true)}
              aria-label="Archived cards"
              title="Archived cards"
              className="h-8 w-8 sm:w-auto inline-flex items-center justify-center gap-1.5 bg-board-control-bg hover:bg-board-control-hover border border-board-control-border sm:px-2.5 text-xs font-medium text-text-board cursor-pointer shadow-block-xs"
            >
              <Archive className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Archived</span>
            </button>

            {visibleBoard && !canWrite && (
              <span className="hidden lg:inline-flex h-8 items-center gap-1.5 bg-board-control-bg border border-brand-primary/50 px-3 text-xs font-medium text-text-board shadow-block-xs">
                <Eye className="h-3.5 w-3.5 text-brand-primary" />
                Read-Only · Viewer ({visibleBoard.canComment ? 'Comments enabled' : 'Comments disabled'})
              </span>
            )}

            <div className="relative" ref={boardMenuRef}>
              <button
                type="button"
                onClick={() => setBoardMenuOpen((v) => !v)}
                aria-label="Board menu"
                className="h-8 w-8 bg-board-control-bg hover:bg-board-control-hover border border-board-control-border text-text-board flex items-center justify-center cursor-pointer shadow-block-xs"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {boardMenuOpen && (
                <div className="absolute right-0 top-full mt-1.5 w-52 bg-surface-modal text-text-primary shadow-block-lg border border-border-light py-1.5 z-30">
                  <button
                    type="button"
                    onClick={() => {
                      setBoardMenuOpen(false);
                      onOpenMembersModal({
                        projectId,
                        projectName: project?.name ?? 'Project',
                        boardId,
                        boardName: visibleBoard?.name ?? 'Board',
                        canManageBoard: isBoardOwner,
                        canManageProject: project?.role === 'owner' || project?.role === 'admin',
                      });
                    }}
                    className="w-full h-8 flex items-center gap-2 px-3.5 text-xs font-medium hover:bg-surface-hover cursor-pointer"
                  >
                    <Users className="h-3.5 w-3.5 text-text-secondary" /> Members &amp; Access
                  </button>

                  {canCreateBoard && (
                    <button
                      type="button"
                      onClick={() => {
                        setBoardMenuOpen(false);
                        setBgDraft(project?.backgroundColor ?? null);
                        setBgModalOpen(true);
                      }}
                      className="w-full h-8 flex items-center gap-2 px-3.5 text-xs font-medium hover:bg-surface-hover cursor-pointer"
                    >
                      <Palette className="h-3.5 w-3.5 text-text-secondary" /> Project Background
                    </button>
                  )}

                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => {
                        setBoardMenuOpen(false);
                        setBaseGroupsModalOpen(true);
                      }}
                      className="w-full h-8 flex items-center gap-2 px-3.5 text-xs font-medium hover:bg-surface-hover cursor-pointer"
                    >
                      <LayoutList className="h-3.5 w-3.5 text-text-secondary" /> Base Custom Fields
                    </button>
                  )}

                  {isBoardOwner && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setBoardMenuOpen(false);
                          setRenameBoardDraft(visibleBoard?.name ?? '');
                          setRenameBoardOpen(true);
                        }}
                        className="w-full h-8 flex items-center gap-2 px-3.5 text-xs font-medium hover:bg-surface-hover cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5 text-text-secondary" /> Rename Board
                      </button>
                      <div className="my-1 border-t border-border-light" />
                      <button
                        type="button"
                        onClick={() => {
                          setBoardMenuOpen(false);
                          void handleDeleteBoard();
                        }}
                        className="w-full h-8 flex items-center gap-2 px-3.5 text-xs font-medium text-status-danger hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete Board
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile (< md) Read-Only badge when viewer */}
        {visibleBoard && !canWrite && (
          <div className="lg:hidden">
            <span className="h-7 inline-flex items-center gap-1.5 bg-board-control-bg border border-brand-primary/50 px-2.5 text-[11px] font-medium text-text-board shadow-block-xs">
              <Eye className="h-3 w-3 text-brand-primary shrink-0" />
              Read-Only · Viewer ({visibleBoard.canComment ? 'Comments enabled' : 'Comments disabled'})
            </span>
          </div>
        )}

        {/* Mobile (< md) collapsible filters drawer */}
        {mobileFiltersOpen && (
          <div className="md:hidden pt-2 border-t border-board-control-border space-y-2">
            <div className="relative h-8 flex items-center">
              <Search className="h-3.5 w-3.5 text-text-board-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cards..."
                className="w-full h-8 bg-board-control-bg border border-board-control-border pl-8 pr-3 text-xs text-text-board placeholder:text-text-board-muted focus:border-brand-primary focus:outline-none shadow-block-xs"
              />
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <select
                aria-label="Filter by member"
                value={memberFilter}
                onChange={(e) => setMemberFilter(e.target.value)}
                className="w-full min-w-0 h-8 bg-board-control-bg border border-board-control-border px-2 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
              >
                <option value="all">
                  Members: All
                </option>
                {(visibleBoard?.members ?? []).map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by label"
                value={labelFilter}
                onChange={(e) => setLabelFilter(e.target.value)}
                className="w-full min-w-0 h-8 bg-board-control-bg border border-board-control-border px-2 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
              >
                <option value="all">
                  Labels: All
                </option>
                {(visibleBoard?.labels ?? []).map((lb) => (
                  <option key={lb.id} value={lb.id}>
                    {lb.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by due date"
                value={dueFilter}
                onChange={(e) => setDueFilter(e.target.value as DueFilter)}
                className="w-full min-w-0 h-8 bg-board-control-bg border border-board-control-border px-2 text-xs text-text-board focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
              >
                <option value="all">
                  Due: All
                </option>
                <option value="overdue">
                  Overdue
                </option>
                <option value="soon">
                  Due in 24h
                </option>
                <option value="completed">
                  Completed
                </option>
                <option value="none">
                  No due date
                </option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 h-8">
                <div className="flex items-center gap-1">
                  {(visibleBoard?.members ?? []).slice(0, 4).map((m) => (
                    <Avatar key={m.userId} name={m.name} seed={m.userId} size="sm" />
                  ))}
                </div>
                <button
                  type="button"
                  title="Board Members & Access"
                  onClick={() =>
                    onOpenMembersModal({
                      projectId,
                      projectName: project?.name ?? 'Project',
                      boardId,
                      boardName: visibleBoard?.name ?? 'Board',
                      canManageBoard: isBoardOwner,
                      canManageProject: project?.role === 'owner' || project?.role === 'admin',
                    })
                  }
                  className="h-8 px-2 bg-board-control-bg hover:bg-board-control-hover border border-board-control-border text-xs text-text-board inline-flex items-center gap-1 cursor-pointer shadow-block-xs"
                >
                  <Plus className="h-3.5 w-3.5" /> Members
                </button>
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setMemberFilter('all');
                    setLabelFilter('all');
                    setDueFilter('all');
                    setSearchQuery('');
                  }}
                  className="h-8 inline-flex items-center px-2.5 border border-brand-primary bg-board-control-bg text-xs font-medium text-brand-primary hover:bg-board-control-hover cursor-pointer"
                >
                  Clear filters
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {boardsError && (
        <div className="mx-5 mt-3 border border-red-300 bg-red-50 px-3.5 py-2 text-xs text-red-800 shadow-block-xs">
          {boardsError}
        </div>
      )}

      {/* Main Board Canvas */}
      {boardSync.loading && !visibleBoard ? (
        <div className="flex-1 flex items-center justify-center text-sm text-text-board-muted">
          Loading board...
        </div>
      ) : !visibleBoard ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-text-board-muted">
          <p className="text-sm font-medium text-text-board">
            {boardSync.error || 'Board could not be loaded.'}
          </p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="mt-3 h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-sm"
          >
            Back to Projects
          </button>
        </div>
      ) : boardView === 'timeline' ? (
        <BoardTimelineView
          board={visibleBoard}
          lists={orderedLists}
          filteredCards={filteredCards}
          cardMetaMap={cardMetaMap}
          canWrite={canWrite}
          onOpenCard={openCard}
          enqueueOp={boardSync.enqueueOp}
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragCancel={handleDragCancel}
          onDragEnd={(ev) => void handleDragEnd(ev)}
        >
          {!isDesktopViewport ? (
            /* MOBILE (< md): Single-column List Switcher */
            <div className="flex-1 flex flex-col overflow-hidden px-3 py-3 gap-3">
              <div className="flex items-center gap-2 overflow-x-auto pb-1 shrink-0">
                {orderedLists.map((l) => {
                  const count = cardsByList.get(l.id)?.length ?? 0;
                  const selected = l.id === mobileListId;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setMobileListId(l.id)}
                      className={`h-8 inline-flex items-center px-3 text-xs font-semibold whitespace-nowrap border transition-colors cursor-pointer shadow-block-xs ${
                        selected
                          ? 'bg-brand-primary border-brand-primary-hover text-white'
                          : 'bg-board-control-bg border-board-control-border text-text-board hover:bg-board-control-hover'
                      }`}
                    >
                      {l.title} ({count})
                    </button>
                  );
                })}
                {canWrite && (
                  <button
                    type="button"
                    onClick={() => setAddingList(true)}
                    className="h-8 inline-flex items-center bg-brand-primary border border-brand-primary-hover px-3 text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer shadow-block-xs"
                  >
                    + List
                  </button>
                )}
              </div>

              {addingList && canWrite ? (
                <form
                  onSubmit={handleAddList}
                  className="bg-surface-modal p-3.5 space-y-3 shadow-block-md border border-border-light"
                >
                  <input
                    type="text"
                    value={newListTitle}
                    onChange={(e) => setNewListTitle(e.target.value)}
                    placeholder="Enter list title..."
                    autoFocus
                    required
                    className="w-full h-9 border-2 border-brand-action px-3 text-xs text-text-primary focus:outline-none"
                  />
                  <div className="grid grid-cols-6 gap-2 w-fit">
                    {LIST_COLOR_PRESETS.map((p) => (
                      <button
                        key={p.hex}
                        type="button"
                        title={p.name}
                        onClick={() => setNewListColor(p.hex)}
                        className={`h-6 w-6 border cursor-pointer ${
                          newListColor === p.hex ? 'ring-2 ring-brand-action ring-offset-1' : ''
                        }`}
                        style={{ backgroundColor: p.hex, borderColor: p.border }}
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3.5 text-xs font-medium text-white cursor-pointer shadow-block-xs"
                    >
                      Add list
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddingList(false)}
                      className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-text-secondary hover:bg-surface-hover cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </form>
              ) : activeMobileList ? (
                <div className="flex-1 overflow-y-auto">
                  <KanbanColumn
                    list={activeMobileList}
                    cards={cardsByList.get(activeMobileList.id) ?? []}
                    cardMetaMap={cardMetaMap}
                    canWrite={canWrite}
                    dropIndicatorIndex={
                      dropIndicator?.listId === activeMobileList.id ? dropIndicator.index : null
                    }
                    fullWidthMobile
                    onOpenCard={openCard}
                    onCreateCard={handleCreateCard}
                    onDuplicateCard={(cardId) => handleDuplicateCard(cardId)}
                    onArchiveCard={handleArchiveCard}
                    onDeleteCard={handleDeleteCard}
                    onRenameList={(listId, title) =>
                      boardSync.enqueueOp('LIST_UPDATED', { listId, title }).then(() => undefined)
                    }
                    onChangeListColor={(listId, color) =>
                      boardSync.enqueueOp('LIST_UPDATED', { listId, color }).then(() => undefined)
                    }
                    onToggleListDone={handleToggleListDone}
                    onArchiveListCards={handleArchiveListCards}
                    onDeleteList={(listId) =>
                      boardSync.enqueueOp('LIST_DELETED', { listId }).then(() => undefined)
                    }
                  />
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-xs text-text-board-muted">
                  No lists yet. Tap &ldquo;+ List&rdquo; to create your first column.
                </div>
              )}
            </div>
          ) : (
            /* DESKTOP (>= md): Horizontal Kanban Canvas */
            <div
              ref={boardCanvasRef}
              onMouseDown={handleCanvasMouseDown}
              className={`flex flex-1 items-start gap-4 overflow-x-auto px-5 py-4 board-scroll ${
                isPanningCanvas ? 'cursor-grabbing select-none' : 'cursor-grab'
              }`}
            >
              <SortableContext
                items={orderedLists.map((l) => `list:${l.id}`)}
                strategy={horizontalListSortingStrategy}
              >
                {orderedLists.map((list) => (
                  <KanbanColumn
                    key={list.id}
                    list={list}
                    cards={cardsByList.get(list.id) ?? []}
                    cardMetaMap={cardMetaMap}
                    canWrite={canWrite}
                    dropIndicatorIndex={
                      dropIndicator?.listId === list.id ? dropIndicator.index : null
                    }
                    onOpenCard={openCard}
                    onCreateCard={handleCreateCard}
                    onDuplicateCard={(cardId) => handleDuplicateCard(cardId)}
                    onArchiveCard={handleArchiveCard}
                    onDeleteCard={handleDeleteCard}
                    onRenameList={(listId, title) =>
                      boardSync.enqueueOp('LIST_UPDATED', { listId, title }).then(() => undefined)
                    }
                    onChangeListColor={(listId, color) =>
                      boardSync.enqueueOp('LIST_UPDATED', { listId, color }).then(() => undefined)
                    }
                    onToggleListDone={handleToggleListDone}
                    onArchiveListCards={handleArchiveListCards}
                    onDeleteList={(listId) =>
                      boardSync.enqueueOp('LIST_DELETED', { listId }).then(() => undefined)
                    }
                  />
                ))}
              </SortableContext>

              {/* Ghost "+ Add another list" column / Inline composer */}
              {canWrite && (
                <div className="w-[292px] shrink-0">
                  {addingList ? (
                    <form
                      onSubmit={handleAddList}
                      className="bg-surface-modal p-3.5 space-y-3 shadow-block-md border border-border-light"
                    >
                      <input
                        type="text"
                        value={newListTitle}
                        onChange={(e) => setNewListTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setAddingList(false);
                            setNewListTitle('');
                          }
                        }}
                        placeholder="Enter list title..."
                        autoFocus
                        required
                        className="w-full h-9 border-2 border-brand-action px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
                      />
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted mb-2">
                          List Color
                        </p>
                        <div className="grid grid-cols-6 gap-2 w-fit">
                          {LIST_COLOR_PRESETS.map((p) => (
                            <button
                              key={p.hex}
                              type="button"
                              title={p.name}
                              onClick={() => setNewListColor(p.hex)}
                              className={`h-6 w-6 border cursor-pointer transition-transform hover:scale-105 ${
                                newListColor === p.hex
                                  ? 'ring-2 ring-brand-action ring-offset-1'
                                  : ''
                              }`}
                              style={{ backgroundColor: p.hex, borderColor: p.border }}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={!newListTitle.trim()}
                          className="h-8 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-3.5 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-50 cursor-pointer shadow-block-xs"
                        >
                          Add list
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAddingList(false);
                            setNewListTitle('');
                          }}
                          aria-label="Cancel add list"
                          className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-subtle text-text-secondary hover:bg-surface-hover cursor-pointer"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAddingList(true)}
                      className="w-[260px] h-10 flex items-center gap-2 bg-board-control-bg hover:bg-board-control-hover border border-board-control-border px-4 text-xs font-medium text-text-board transition-colors cursor-pointer shadow-block-sm"
                    >
                      <Plus className="h-4 w-4" />
                      {orderedLists.length > 0 ? 'Add another list' : 'Add a list'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* dropAnimation={null} prevents the lifted card/list from animating back to its old slot */}
          <DragOverlay dropAnimation={null}>
            {activeDragCard ? (
              <KanbanCardOverlay
                card={activeDragCard}
                isDoneList={Boolean(
                  visibleBoard?.lists.find((l) => l.id === activeDragCard.listId)?.isDone,
                )}
                meta={
                  cardMetaMap.get(activeDragCard.id) ?? {
                    labels: [],
                    assignees: [],
                    commentCount: 0,
                    totalTasks: 0,
                    completedTasks: 0,
                    hasPendingSync: false,
                  }
                }
              />
            ) : activeDragList ? (
              <KanbanColumnOverlay
                list={activeDragList}
                cards={cardsByList.get(activeDragList.id) ?? []}
                cardMetaMap={cardMetaMap}
              />
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* Create Board Modal */}
      <Modal
        open={createBoardOpen}
        onClose={() => setCreateBoardOpen(false)}
        title="Create Board"
        maxWidthClass="max-w-[360px]"
      >
        <form onSubmit={handleCreateBoard} className="p-5 space-y-4">
          <div>
            <label htmlFor="new-board-name" className="block text-xs font-medium text-text-secondary mb-1">
              Board name
            </label>
            <input
              id="new-board-name"
              type="text"
              value={newBoardName}
              onChange={(e) => setNewBoardName(e.target.value)}
              placeholder="e.g. Q1 Roadmap"
              required
              autoFocus
              className="w-full h-9 border-2 border-brand-action bg-surface-modal px-3 text-sm text-text-primary focus:outline-none shadow-block-xs"
            />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreateBoardOpen(false)}
              className="h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingBoard || !newBoardName.trim()}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
            >
              {creatingBoard ? 'Creating...' : 'Create board'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Project Background Modal */}
      <Modal
        open={bgModalOpen}
        onClose={() => setBgModalOpen(false)}
        title="Project Background"
        maxWidthClass="max-w-[420px]"
      >
        <form onSubmit={handleSaveProjectBackground} className="p-5 space-y-4">
          <ProjectBackgroundPicker value={bgDraft} onChange={setBgDraft} />
          <div className="flex justify-end gap-2 pt-2 border-t border-border-light">
            <button
              type="button"
              onClick={() => setBgModalOpen(false)}
              className="h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingBg}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
            >
              {savingBg ? 'Saving...' : 'Save background'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Rename Board Modal */}
      <Modal
        open={renameBoardOpen}
        onClose={() => setRenameBoardOpen(false)}
        title="Rename Board"
        maxWidthClass="max-w-[360px]"
      >
        <form onSubmit={handleRenameBoard} className="p-5 space-y-4">
          <input
            type="text"
            value={renameBoardDraft}
            onChange={(e) => setRenameBoardDraft(e.target.value)}
            required
            autoFocus
            className="w-full h-9 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none shadow-block-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRenameBoardOpen(false)}
              className="h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
            >
              Save
            </button>
          </div>
        </form>
      </Modal>

      {/* Archived Cards Drawer */}
      {visibleBoard && (
        <ArchivedCardsDrawer
          open={archiveDrawerOpen}
          board={visibleBoard}
          canWrite={canWrite}
          isOnline={!isOffline}
          onClose={() => setArchiveDrawerOpen(false)}
          enqueueOp={boardSync.enqueueOp}
        />
      )}

      {/* Card Detail Modal */}
      {visibleBoard && selectedCardId && (
        <CardDetailModal
          board={visibleBoard}
          cardId={selectedCardId}
          currentUser={currentUser}
          isOnline={!isOffline}
          onClose={closeCard}
          onSelectCard={(nextId) => openCard(nextId)}
          onDuplicateCard={
            canWrite ? (cardId) => handleDuplicateCard(cardId, { openAfter: true }) : undefined
          }
          onOpenBaseGroupsModal={canWrite ? () => setBaseGroupsModalOpen(true) : undefined}
          enqueueOp={boardSync.enqueueOp}
        />
      )}

      {/* Base Custom Field Groups Template Modal */}
      {visibleBoard && (
        <BaseCustomFieldGroupsModal
          open={baseGroupsModalOpen}
          onClose={() => setBaseGroupsModalOpen(false)}
          baseGroups={visibleBoard.baseCustomFieldGroups ?? []}
          canWrite={canWrite}
          enqueueOp={boardSync.enqueueOp}
        />
      )}
    </div>
  );
}
