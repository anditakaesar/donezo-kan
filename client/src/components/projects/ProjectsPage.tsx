import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Pin, Plus, Search, Settings, Trash2, Users } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { ProjectSortMode, ProjectSummary, UserPreferences } from '../../types/auth';
import { buildBoardUrl, navigate } from '../../ui/router';
import { Avatar, Modal } from '../ui/Primitives';
import { ProjectBackgroundPicker, ProjectCoverArtwork } from './ProjectBackgroundPicker';

function sortProjectGroup(list: ProjectSummary[], mode: ProjectSortMode): ProjectSummary[] {
  return [...list].sort((a, b) => {
    if (mode === 'name') {
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    }
    if (mode === 'updated') {
      return (
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
        a.id.localeCompare(b.id)
      );
    }
    // Custom order: newly created / newly joined projects (customOrder == null) surface first.
    const aHas = a.customOrder !== null && a.customOrder !== undefined;
    const bHas = b.customOrder !== null && b.customOrder !== undefined;
    if (!aHas && bHas) return -1;
    if (aHas && !bHas) return 1;
    if (aHas && bHas && a.customOrder !== b.customOrder) {
      return (a.customOrder as number) - (b.customOrder as number);
    }
    return (
      new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() ||
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
      a.id.localeCompare(b.id)
    );
  });
}

function ProjectRoleBadge({ role }: { role?: string | null }) {
  if (!role) {
    return (
      <span className="h-6 inline-flex items-center bg-slate-700/80 border border-slate-600 px-2 text-[11px] font-medium text-slate-200">
        Board Member
      </span>
    );
  }
  const style =
    role === 'owner'
      ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
      : role === 'admin'
        ? 'bg-violet-100 border-violet-300 text-violet-900'
        : 'bg-blue-100 border-blue-300 text-blue-900';
  const label = role.charAt(0).toUpperCase() + role.slice(1);
  return (
    <span className={`h-6 inline-flex items-center border px-2 text-[11px] font-semibold ${style}`}>
      {label}
    </span>
  );
}

interface ProjectTileContentProps {
  project: ProjectSummary;
  openingProjectId: string | null;
  dragDisabled: boolean;
  dragHandleProps?: Record<string, unknown>;
  onTogglePin?: (project: ProjectSummary) => void;
  onEdit?: (project: ProjectSummary) => void;
  isOverlay?: boolean;
}

function ProjectTileContent({
  project,
  openingProjectId,
  dragDisabled,
  dragHandleProps,
  onTogglePin,
  onEdit,
  isOverlay = false,
}: ProjectTileContentProps) {
  const canManage = project.role === 'owner' || project.role === 'admin';
  const previews = project.memberPreview ?? [];
  const extraMembers = Math.max(0, (project.memberCount ?? previews.length) - previews.length);
  const boardCount = project.boardCount ?? 0;
  const isPinned = Boolean(project.isPinned);

  return (
    <>
      <ProjectCoverArtwork backgroundColor={project.backgroundColor} heightClass="h-16" />
      <div className="p-5 flex-1 flex flex-col justify-between">
        <div>
          <div className="flex items-start justify-between gap-2">
            <h2 className="text-[17px] font-semibold text-text-projects group-hover:text-brand-primary truncate">
              {project.name}
            </h2>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label={isPinned ? `Unpin ${project.name}` : `Pin ${project.name}`}
                aria-pressed={isPinned}
                title={isPinned ? 'Unpin project' : 'Pin project'}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin?.(project);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.stopPropagation();
                  }
                }}
                className={`h-8 w-8 inline-flex items-center justify-center border cursor-pointer shrink-0 shadow-block-xs transition-colors ${
                  isPinned
                    ? 'border-brand-primary bg-brand-primary/15 text-brand-primary hover:bg-brand-primary/25'
                    : 'border-bg-tile-border bg-bg-projects text-text-projects-muted hover:text-text-projects hover:border-brand-primary'
                }`}
              >
                <Pin className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                aria-label={`Drag to reorder ${project.name}`}
                title={dragDisabled ? 'Clear search to reorder projects' : 'Drag to reorder'}
                disabled={dragDisabled || isOverlay}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.stopPropagation();
                  }
                }}
                {...(dragDisabled || isOverlay ? {} : dragHandleProps)}
                className={`h-8 w-8 inline-flex items-center justify-center border border-bg-tile-border bg-bg-projects shrink-0 shadow-block-xs transition-colors ${
                  dragDisabled
                    ? 'text-text-projects-muted/40 cursor-not-allowed'
                    : 'text-text-projects-muted hover:text-text-projects hover:border-brand-primary cursor-grab active:cursor-grabbing touch-none'
                }`}
              >
                <GripVertical className="h-3.5 w-3.5" />
              </button>

              {canManage && (
                <button
                  type="button"
                  aria-label={`Settings for ${project.name}`}
                  title="Project settings"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit?.(project);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.stopPropagation();
                    }
                  }}
                  className="h-8 w-8 inline-flex items-center justify-center border border-bg-tile-border bg-bg-projects text-text-projects-muted hover:text-text-projects hover:border-brand-primary cursor-pointer shrink-0 shadow-block-xs"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-text-projects-muted line-clamp-2 min-h-[36px]">
            {project.description || 'No project description yet.'}
          </p>
        </div>

        <div className="mt-4 pt-3.5 border-t border-bg-tile-border flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="h-6 inline-flex items-center bg-bg-projects border border-bg-tile-border px-2 text-[11px] font-medium text-text-projects">
              {openingProjectId === project.id
                ? 'Opening...'
                : `${boardCount} ${boardCount === 1 ? 'board' : 'boards'}`}
            </span>
            <ProjectRoleBadge role={project.role} />
          </div>

          {previews.length > 0 && (
            <div className="flex items-center gap-1">
              {previews.slice(0, 3).map((m) => (
                <Avatar key={m.userId} name={m.name} seed={m.userId} size="xs" />
              ))}
              {extraMembers > 0 && (
                <span className="h-5 min-w-5 px-1 inline-flex items-center justify-center bg-bg-projects border border-bg-tile-border text-[9px] font-bold text-text-projects shadow-block-xs">
                  +{extraMembers}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function SortableProjectTile({
  project,
  openingProjectId,
  dragDisabled,
  onOpen,
  onTogglePin,
  onEdit,
}: {
  project: ProjectSummary;
  openingProjectId: string | null;
  dragDisabled: boolean;
  onOpen: (project: ProjectSummary) => void;
  onTogglePin: (project: ProjectSummary) => void;
  onEdit: (project: ProjectSummary) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: project.id,
    disabled: dragDisabled,
  });

  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  if (isDragging) {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className="border-2 border-dashed border-bg-tile-border bg-bg-tile/40 min-h-[228px]"
      >
        <div className="opacity-0 pointer-events-none flex flex-col justify-between min-h-[228px]">
          <ProjectTileContent
            project={project}
            openingProjectId={openingProjectId}
            dragDisabled={dragDisabled}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={() => onOpen(project)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(project);
        }
      }}
      className="group relative flex flex-col justify-between border border-bg-tile-border bg-bg-tile overflow-hidden hover:border-brand-primary transition-all cursor-pointer shadow-block-sm hover:shadow-block-md min-h-[228px]"
    >
      <ProjectTileContent
        project={project}
        openingProjectId={openingProjectId}
        dragDisabled={dragDisabled}
        dragHandleProps={{ ...attributes, ...listeners }}
        onTogglePin={onTogglePin}
        onEdit={onEdit}
      />
    </div>
  );
}

export function ProjectsPage({
  preferences,
  onPreferencesUpdated,
  onOpenProjectMembers,
}: {
  preferences?: UserPreferences | null;
  onPreferencesUpdated?: (prefs: UserPreferences) => void;
  onOpenProjectMembers: (project: ProjectSummary) => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<ProjectSortMode>(
    preferences?.projectsSortMode ?? 'custom',
  );
  const [openingProjectId, setOpeningProjectId] = useState<string | null>(null);
  const [activeDragProject, setActiveDragProject] = useState<ProjectSummary | null>(null);

  // Create / Edit Project Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(null);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formBackgroundColor, setFormBackgroundColor] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // First-board quick creation when clicking a project that has 0 boards
  const [emptyProjectPrompt, setEmptyProjectPrompt] = useState<ProjectSummary | null>(null);
  const [firstBoardName, setFirstBoardName] = useState('');
  const [creatingFirstBoard, setCreatingFirstBoard] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    if (preferences?.projectsSortMode) {
      setSortBy(preferences.projectsSortMode);
    }
  }, [preferences?.projectsSortMode]);

  async function loadProjects() {
    setLoading(true);
    setError(null);
    try {
      const { projects: list } = await defaultApiClient.listProjects();
      setProjects(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load projects.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadProjects();
  }, []);

  async function persistSortMode(nextMode: ProjectSortMode) {
    try {
      const { preferences: updated } = await defaultApiClient.updateMyPreferences({
        projectsSortMode: nextMode,
      });
      onPreferencesUpdated?.(updated);
    } catch {
      // Non-blocking: local selection remains active if offline or transient error occurs.
    }
  }

  function handleSortChange(nextMode: ProjectSortMode) {
    setSortBy(nextMode);
    void persistSortMode(nextMode);
  }

  async function handleTogglePin(project: ProjectSummary) {
    const prevPinned = Boolean(project.isPinned);
    const nextPinned = !prevPinned;
    setError(null);
    setProjects((prev) =>
      prev.map((p) => (p.id === project.id ? { ...p, isPinned: nextPinned } : p)),
    );
    try {
      await defaultApiClient.setProjectPinned(project.id, nextPinned);
    } catch (err) {
      setProjects((prev) =>
        prev.map((p) => (p.id === project.id ? { ...p, isPinned: prevPinned } : p)),
      );
      setError(err instanceof ApiError ? err.message : 'Failed to update pinned project.');
    }
  }

  function openCreateModal() {
    setEditingProject(null);
    setFormName('');
    setFormDesc('');
    setFormBackgroundColor(null);
    setFormError(null);
    setModalOpen(true);
  }

  function openEditModal(project: ProjectSummary) {
    setEditingProject(project);
    setFormName(project.name);
    setFormDesc(project.description ?? '');
    setFormBackgroundColor(project.backgroundColor ?? null);
    setFormError(null);
    setModalOpen(true);
  }

  async function handleSaveProject(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      const descValue = formDesc.trim() || null;
      if (editingProject) {
        const { project: updated } = await defaultApiClient.updateProject(editingProject.id, {
          name: formName,
          description: descValue,
          backgroundColor: formBackgroundColor,
        });
        setProjects((prev) =>
          prev.map((p) =>
            p.id === updated.id
              ? {
                  ...p,
                  ...updated,
                  description: updated.description ?? null,
                  backgroundColor: updated.backgroundColor ?? null,
                  customOrder: p.customOrder,
                  isPinned: p.isPinned,
                }
              : p,
          ),
        );
      } else {
        const { project: created } = await defaultApiClient.createProject({
          name: formName,
          description: descValue,
          backgroundColor: formBackgroundColor,
        });
        setProjects((prev) => [
          ...prev,
          { ...created, boardCount: 0, memberCount: 1, customOrder: null, isPinned: false },
        ]);
      }
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to save project.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteProject() {
    if (!editingProject) return;
    if (!window.confirm(`Delete project "${editingProject.name}" and all its boards?`)) {
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await defaultApiClient.deleteProject(editingProject.id);
      setProjects((prev) => prev.filter((p) => p.id !== editingProject.id));
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to delete project.');
    } finally {
      setSaving(false);
    }
  }

  async function handleOpenProject(project: ProjectSummary) {
    setOpeningProjectId(project.id);
    setError(null);
    try {
      const { boards } = await defaultApiClient.listBoards(project.id);
      if (boards.length > 0) {
        navigate(buildBoardUrl(project.id, boards[0].id));
        return;
      }
      if (project.role === 'owner' || project.role === 'admin') {
        setEmptyProjectPrompt(project);
        setFirstBoardName('Main Board');
      } else {
        setError(`"${project.name}" has no boards assigned to you yet.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to open project boards.');
    } finally {
      setOpeningProjectId(null);
    }
  }

  async function handleCreateFirstBoard(e: FormEvent) {
    e.preventDefault();
    if (!emptyProjectPrompt) return;
    setCreatingFirstBoard(true);
    try {
      const { board } = await defaultApiClient.createBoard(emptyProjectPrompt.id, firstBoardName);
      setEmptyProjectPrompt(null);
      navigate(buildBoardUrl(emptyProjectPrompt.id, board.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create board.');
    } finally {
      setCreatingFirstBoard(false);
    }
  }

  const isSearchActive = search.trim().length > 0;

  const { pinnedProjects, unpinnedProjects } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? projects.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            (p.description ?? '').toLowerCase().includes(q),
        )
      : projects;

    return {
      pinnedProjects: sortProjectGroup(
        filtered.filter((p) => Boolean(p.isPinned)),
        sortBy,
      ),
      unpinnedProjects: sortProjectGroup(
        filtered.filter((p) => !p.isPinned),
        sortBy,
      ),
    };
  }, [projects, search, sortBy]);

  function handleDragStart(event: DragStartEvent) {
    if (isSearchActive) return;
    const id = String(event.active.id);
    const found = projects.find((p) => p.id === id) ?? null;
    setActiveDragProject(found);
  }

  async function handleDragEnd(event: DragEndEvent) {
    setActiveDragProject(null);
    if (isSearchActive || !event.over || event.active.id === event.over.id) {
      return;
    }

    const activeId = String(event.active.id);
    const overId = String(event.over.id);

    const activeInPinned = pinnedProjects.findIndex((p) => p.id === activeId);
    const overInPinned = pinnedProjects.findIndex((p) => p.id === overId);

    let nextPinned = pinnedProjects;
    let nextUnpinned = unpinnedProjects;

    if (activeInPinned !== -1 && overInPinned !== -1) {
      nextPinned = arrayMove(pinnedProjects, activeInPinned, overInPinned);
    } else {
      const activeInUnpinned = unpinnedProjects.findIndex((p) => p.id === activeId);
      const overInUnpinned = unpinnedProjects.findIndex((p) => p.id === overId);
      if (activeInUnpinned === -1 || overInUnpinned === -1) {
        // Ignore cross-section drops; pinning/unpinning moves projects between sections explicitly.
        return;
      }
      nextUnpinned = arrayMove(unpinnedProjects, activeInUnpinned, overInUnpinned);
    }

    const combined = [...nextPinned, ...nextUnpinned];
    const orderMap = new Map<string, number>();
    combined.forEach((p, idx) => orderMap.set(p.id, idx));

    const prevProjects = projects;
    const prevSortBy = sortBy;

    setError(null);
    setProjects((prev) =>
      prev.map((p) => ({
        ...p,
        customOrder: orderMap.has(p.id) ? (orderMap.get(p.id) as number) : (p.customOrder ?? null),
      })),
    );
    if (prevSortBy !== 'custom') {
      setSortBy('custom');
    }

    try {
      await defaultApiClient.reorderProjects(combined.map((p) => p.id));
      if (prevSortBy !== 'custom') {
        void persistSortMode('custom');
      }
    } catch (err) {
      setProjects(prevProjects);
      setSortBy(prevSortBy);
      setError(err instanceof ApiError ? err.message : 'Failed to save project order.');
    }
  }

  const hasPinned = pinnedProjects.length > 0;

  return (
    <div className="min-h-[calc(100vh-52px)] bg-bg-projects px-4 sm:px-8 py-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-bold text-text-projects">Projects</h1>
          <span className="text-xs text-text-projects-muted">
            {projects.length} active {projects.length === 1 ? 'workspace' : 'workspaces'}
          </span>
        </div>

        {/* Search + Sort + New Project — all locked to exact h-9 */}
        <div className="mt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="h-4 w-4 text-text-projects-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects..."
              className="w-full h-9 border border-bg-tile-border bg-bg-tile pl-9 pr-3 text-xs text-text-projects placeholder:text-text-projects-muted focus:border-brand-primary focus:outline-none shadow-block-xs"
            />
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            <select
              aria-label="Sort projects"
              value={sortBy}
              onChange={(e) => handleSortChange(e.target.value as ProjectSortMode)}
              className="flex-1 sm:flex-none min-w-0 h-9 border border-bg-tile-border bg-bg-tile px-3 text-xs text-text-projects focus:border-brand-primary focus:outline-none cursor-pointer shadow-block-xs"
            >
              <option value="custom">Custom order</option>
              <option value="updated">Recently updated</option>
              <option value="name">Name (A–Z)</option>
            </select>
            <button
              type="button"
              onClick={openCreateModal}
              className="h-9 inline-flex items-center justify-center gap-1.5 bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover transition-colors cursor-pointer shrink-0 shadow-block-sm"
            >
              <Plus className="h-4 w-4" />
              New project
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4 border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800 shadow-block-xs">
            {error}
          </div>
        )}

        {/* Projects Grid */}
        {loading ? (
          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-48 border border-bg-tile-border bg-bg-tile/60 animate-pulse shadow-block-sm"
              />
            ))}
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={(event) => void handleDragEnd(event)}
            onDragCancel={() => setActiveDragProject(null)}
          >
            {hasPinned && (
              <section className="mt-6" aria-label="Pinned projects">
                <div className="flex items-center gap-2 mb-3">
                  <Pin className="h-3.5 w-3.5 text-brand-primary" />
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-text-projects">
                    Pinned
                  </h2>
                  <span className="h-5 min-w-5 px-1.5 inline-flex items-center justify-center bg-bg-tile border border-bg-tile-border text-[10px] font-semibold text-text-projects-muted">
                    {pinnedProjects.length}
                  </span>
                </div>
                <SortableContext
                  items={pinnedProjects.map((p) => p.id)}
                  strategy={rectSortingStrategy}
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {pinnedProjects.map((project) => (
                      <SortableProjectTile
                        key={project.id}
                        project={project}
                        openingProjectId={openingProjectId}
                        dragDisabled={isSearchActive}
                        onOpen={(p) => void handleOpenProject(p)}
                        onTogglePin={(p) => void handleTogglePin(p)}
                        onEdit={openEditModal}
                      />
                    ))}
                  </div>
                </SortableContext>
              </section>
            )}

            <section className={hasPinned ? 'mt-8' : 'mt-6'} aria-label="Projects list">
              {hasPinned && (
                <div className="flex items-center gap-2 mb-3">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-text-projects-muted">
                    Other projects
                  </h2>
                  <span className="h-5 min-w-5 px-1.5 inline-flex items-center justify-center bg-bg-tile border border-bg-tile-border text-[10px] font-semibold text-text-projects-muted">
                    {unpinnedProjects.length}
                  </span>
                </div>
              )}

              <SortableContext
                items={unpinnedProjects.map((p) => p.id)}
                strategy={rectSortingStrategy}
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {unpinnedProjects.map((project) => (
                    <SortableProjectTile
                      key={project.id}
                      project={project}
                      openingProjectId={openingProjectId}
                      dragDisabled={isSearchActive}
                      onOpen={(p) => void handleOpenProject(p)}
                      onTogglePin={(p) => void handleTogglePin(p)}
                      onEdit={openEditModal}
                    />
                  ))}

                  {/* Create project dashed card */}
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="flex flex-col items-center justify-center gap-2.5 border border-dashed border-bg-tile-border bg-bg-tile/60 hover:bg-bg-tile hover:border-brand-primary text-text-projects-muted hover:text-text-projects transition-all cursor-pointer min-h-[228px] shadow-block-xs"
                  >
                    <span className="h-9 w-9 border border-bg-tile-border flex items-center justify-center">
                      <Plus className="h-4 w-4" />
                    </span>
                    <span className="text-xs font-medium">Create project</span>
                  </button>
                </div>
              </SortableContext>
            </section>

            <DragOverlay>
              {activeDragProject ? (
                <div className="flex flex-col justify-between border-2 border-brand-action bg-bg-tile overflow-hidden shadow-block-lg min-h-[228px] pointer-events-none">
                  <ProjectTileContent
                    project={activeDragProject}
                    openingProjectId={openingProjectId}
                    dragDisabled={false}
                    isOverlay
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        )}
      </div>

      {/* Create / Edit Project Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingProject ? 'Project Settings' : 'Create Project'}
        maxWidthClass="max-w-[460px]"
      >
        <form onSubmit={handleSaveProject} className="p-5 space-y-4">
          {formError && (
            <div className="border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {formError}
            </div>
          )}

          <div>
            <label htmlFor="proj-name" className="block text-xs font-medium text-text-secondary mb-1">
              Project name
            </label>
            <input
              id="proj-name"
              type="text"
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="e.g. Product Engineering"
              required
              autoFocus
              className="w-full h-9 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
          </div>

          <div>
            <label htmlFor="proj-desc" className="block text-xs font-medium text-text-secondary mb-1">
              Description (optional)
            </label>
            <textarea
              id="proj-desc"
              rows={3}
              value={formDesc}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder="What boards or workflows live in this workspace?"
              className="w-full border border-border-light bg-surface-modal px-3 py-2 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
          </div>

          <ProjectBackgroundPicker
            value={formBackgroundColor}
            onChange={setFormBackgroundColor}
          />

          {editingProject && (
            <div className="flex items-center justify-between gap-3 bg-surface-subtle border border-border-light px-3.5 py-2.5">
              <div className="text-xs text-text-secondary">
                Manage who can access boards in this project.
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = editingProject;
                  setModalOpen(false);
                  onOpenProjectMembers(target);
                }}
                className="h-8 inline-flex items-center justify-center gap-1.5 border border-border-light bg-surface-modal px-3 text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer shrink-0 shadow-block-xs"
              >
                <Users className="h-3.5 w-3.5" /> Members
              </button>
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-border-light">
            {editingProject && editingProject.role === 'owner' ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDeleteProject()}
                className="h-9 inline-flex items-center justify-center gap-1.5 border border-red-200 bg-red-50/70 px-3 text-xs font-medium text-status-danger hover:bg-red-100 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete project
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
              >
                {saving ? 'Saving...' : editingProject ? 'Save changes' : 'Create project'}
              </button>
            </div>
          </div>
        </form>
      </Modal>

      {/* First-board creation modal when a new project has 0 boards */}
      <Modal
        open={emptyProjectPrompt !== null}
        onClose={() => setEmptyProjectPrompt(null)}
        title={`Create first board in ${emptyProjectPrompt?.name ?? ''}`}
        maxWidthClass="max-w-[400px]"
      >
        <form onSubmit={handleCreateFirstBoard} className="p-5 space-y-4">
          <p className="text-xs text-text-secondary">
            This project does not have any boards yet. Create your first Kanban board to get started.
          </p>
          <div>
            <label htmlFor="first-board-name" className="block text-xs font-medium text-text-secondary mb-1">
              Board name
            </label>
            <input
              id="first-board-name"
              type="text"
              value={firstBoardName}
              onChange={(e) => setFirstBoardName(e.target.value)}
              placeholder="e.g. Q1 Roadmap"
              required
              autoFocus
              className="w-full h-9 border border-border-light bg-surface-modal px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEmptyProjectPrompt(null)}
              className="h-9 inline-flex items-center justify-center border border-border-light bg-surface-subtle px-4 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingFirstBoard}
              className="h-9 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 cursor-pointer shadow-block-xs"
            >
              {creatingFirstBoard ? 'Creating...' : 'Create board'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
