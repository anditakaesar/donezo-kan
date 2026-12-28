import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bell, ChevronDown, LayoutDashboard } from 'lucide-react';
import { defaultApiClient } from '../../api/client';
import type { SyncEngineStatus } from '../../sync/SyncEngine';
import type { BoardSummary, ProjectSummary, User } from '../../types/auth';
import { buildBoardUrl, getLastOpenedBoard, navigate } from '../../ui/router';
import { Avatar, BrandLogo, SyncStatusPill } from '../ui/Primitives';

interface QuickBoardItem {
  project: ProjectSummary;
  boards: BoardSummary[];
}

export function TopBar({
  mode,
  activeView,
  projectName,
  user,
  syncStatus,
  unreadCount,
  notificationsOpen,
  onToggleNotifications,
  onOpenAccount,
}: {
  mode: 'app' | 'board';
  activeView: 'projects' | 'board' | 'admin' | 'account';
  projectName?: string;
  user: User;
  syncStatus: SyncEngineStatus | null;
  unreadCount: number;
  notificationsOpen: boolean;
  onToggleNotifications: () => void;
  onOpenAccount: () => void;
}) {
  const [boardDropdownOpen, setBoardDropdownOpen] = useState(false);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [boardGroups, setBoardGroups] = useState<QuickBoardItem[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!boardDropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setBoardDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [boardDropdownOpen]);

  async function handleBoardsNavClick() {
    const last = getLastOpenedBoard(user.id);
    if (last) {
      navigate(buildBoardUrl(last.projectId, last.boardId));
      return;
    }
    setBoardDropdownOpen((v) => !v);
    if (!boardDropdownOpen) {
      setLoadingBoards(true);
      try {
        const { projects } = await defaultApiClient.listProjects();
        const groups = await Promise.all(
          projects.map(async (p) => {
            try {
              const { boards } = await defaultApiClient.listBoards(p.id);
              return { project: p, boards };
            } catch {
              return { project: p, boards: [] };
            }
          }),
        );
        setBoardGroups(groups.filter((g) => g.boards.length > 0));
      } finally {
        setLoadingBoards(false);
      }
    }
  }

  const bgClass = mode === 'board' ? 'bg-bg-topbar-board' : 'bg-bg-topbar-app';

  return (
    <header
      className={`h-[52px] ${bgClass} border-b border-white/12 px-3 sm:px-5 flex items-center justify-between gap-3 shrink-0 relative z-30 shadow-block-xs`}
    >
      {/* Left navigation — all interactive items aligned to h-9 */}
      <div className="flex items-center gap-3 min-w-0">
        {mode === 'board' ? (
          <>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="hidden sm:inline-flex items-center h-9 cursor-pointer hover:opacity-90"
              aria-label="Donezo Home"
            >
              <BrandLogo size="sm" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex items-center gap-2 h-9 bg-white/8 hover:bg-white/14 border border-white/15 px-3 text-xs font-semibold text-text-inverse transition-colors cursor-pointer min-w-0 shadow-block-xs"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-brand-accent" />
              <span className="truncate max-w-[180px] sm:max-w-[260px]">
                {projectName || 'Projects'}
              </span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex items-center h-9 cursor-pointer hover:opacity-90 shrink-0"
            >
              <BrandLogo size="sm" />
            </button>

            <nav className="flex items-center gap-1.5 ml-1 sm:ml-2" aria-label="Main navigation">
              <button
                type="button"
                onClick={() => navigate('/')}
                className={`h-9 inline-flex items-center px-3.5 text-xs font-medium border transition-colors cursor-pointer ${
                  activeView === 'projects'
                    ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                    : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
                }`}
              >
                Projects
              </button>

              <div className="relative" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => void handleBoardsNavClick()}
                  className="h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium border border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10 transition-colors cursor-pointer"
                >
                  Boards
                  {!getLastOpenedBoard(user.id) && <ChevronDown className="h-3.5 w-3.5 opacity-75" />}
                </button>

                {boardDropdownOpen && (
                  <div className="absolute left-0 top-full mt-2 w-72 bg-surface-modal text-text-primary shadow-block-lg border border-border-light py-2 z-50">
                    <div className="px-3.5 py-1.5 border-b border-border-light text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                      Jump to Board
                    </div>
                    {loadingBoards ? (
                      <p className="px-3.5 py-4 text-xs text-text-secondary">Loading boards...</p>
                    ) : boardGroups.length === 0 ? (
                      <p className="px-3.5 py-4 text-xs text-text-secondary">
                        No boards yet. Create a project first to add boards.
                      </p>
                    ) : (
                      <div className="max-h-72 overflow-y-auto py-1">
                        {boardGroups.map(({ project, boards }) => (
                          <div key={project.id} className="px-2 py-1">
                            <p className="px-2 py-1 text-[11px] font-semibold text-text-muted truncate">
                              {project.name}
                            </p>
                            {boards.map((b) => (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => {
                                  setBoardDropdownOpen(false);
                                  navigate(buildBoardUrl(project.id, b.id));
                                }}
                                className="w-full h-8 flex items-center gap-2 px-2 text-left text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                              >
                                <LayoutDashboard className="h-3.5 w-3.5 text-brand-primary shrink-0" />
                                <span className="truncate">{b.name}</span>
                              </button>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {user.isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className={`h-9 inline-flex items-center px-3.5 text-xs font-medium border transition-colors cursor-pointer ${
                    activeView === 'admin'
                      ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                      : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
                  }`}
                >
                  Admin Console
                </button>
              )}
            </nav>
          </>
        )}
      </div>

      {/* Right controls — uniform h-9 height across sync status, bell, and profile */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="hidden sm:flex items-center">
          <SyncStatusPill status={syncStatus} />
        </div>
        <div className="sm:hidden flex items-center">
          <SyncStatusPill status={syncStatus} compact />
        </div>

        <button
          type="button"
          onClick={onToggleNotifications}
          aria-label="Open notifications"
          className={`relative inline-flex items-center justify-center h-9 w-9 border transition-colors cursor-pointer shadow-block-xs ${
            notificationsOpen
              ? 'bg-brand-primary border-brand-accent/50 text-white'
              : 'bg-white/6 border-white/15 text-amber-300 hover:bg-white/12'
          }`}
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[16px] h-4 bg-status-danger border border-bg-topbar-app px-1 text-[10px] font-bold text-white flex items-center justify-center leading-none">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenAccount}
          aria-current={activeView === 'account' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 h-9 border px-2 sm:pr-3 text-xs font-medium transition-colors cursor-pointer shadow-block-xs ${
            activeView === 'account'
              ? 'bg-white/15 border-white/30 text-white'
              : 'bg-white/6 hover:bg-white/12 border-white/15 text-text-inverse'
          }`}
        >
          <Avatar name={user.name} seed={user.id} size="sm" />
          <span className="hidden sm:inline max-w-[140px] truncate leading-none">{user.name}</span>
        </button>
      </div>
    </header>
  );
}
