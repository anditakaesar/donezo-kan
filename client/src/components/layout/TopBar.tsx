import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  LayoutDashboard,
  Menu,
  Moon,
  Palette,
  Sun,
  X,
} from 'lucide-react';
import { defaultApiClient } from '../../api/client';
import type { SyncEngineStatus } from '../../sync/SyncEngine';
import type { BoardSummary, ProjectSummary, User } from '../../types/auth';
import { buildBoardUrl, getLastOpenedBoard, navigate } from '../../ui/router';
import { useTheme } from '../../ui/themes';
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
  const { themeId, theme, setTheme, themes } = useTheme();
  const [boardDropdownOpen, setBoardDropdownOpen] = useState(false);
  const [themeDropdownOpen, setThemeDropdownOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileBoardsExpanded, setMobileBoardsExpanded] = useState(false);
  const [loadingBoards, setLoadingBoards] = useState(false);
  const [boardsLoadError, setBoardsLoadError] = useState<string | null>(null);
  const [boardGroups, setBoardGroups] = useState<QuickBoardItem[]>([]);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setMobileMenuOpen(false);
    setMobileBoardsExpanded(false);
    setBoardDropdownOpen(false);
    setThemeDropdownOpen(false);
  }, [activeView, mode]);

  useEffect(() => {
    if (notificationsOpen) {
      setMobileMenuOpen(false);
      setBoardDropdownOpen(false);
      setThemeDropdownOpen(false);
    }
  }, [notificationsOpen]);

  useEffect(() => {
    if (!themeDropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (themeDropdownRef.current && !themeDropdownRef.current.contains(e.target as Node)) {
        setThemeDropdownOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemeDropdownOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [themeDropdownOpen]);

  useEffect(() => {
    if (!boardDropdownOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setBoardDropdownOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBoardDropdownOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [boardDropdownOpen]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [mobileMenuOpen]);

  async function loadQuickBoards(): Promise<{
    groups: QuickBoardItem[];
    totalProjects: number;
    totalBoards: number;
  } | null> {
    setLoadingBoards(true);
    setBoardsLoadError(null);
    try {
      const { projects } = await defaultApiClient.listProjects();
      const allGroups = await Promise.all(
        projects.map(async (p) => {
          try {
            const { boards } = await defaultApiClient.listBoards(p.id);
            return { project: p, boards };
          } catch {
            return { project: p, boards: [] };
          }
        }),
      );
      const totalBoards = allGroups.reduce((sum, g) => sum + g.boards.length, 0);
      setBoardGroups(allGroups);
      return { groups: allGroups, totalProjects: projects.length, totalBoards };
    } catch {
      setBoardsLoadError('Unable to load boards while offline.');
      return null;
    } finally {
      setLoadingBoards(false);
    }
  }

  async function handleBoardsNavClick() {
    if (boardDropdownOpen) {
      setBoardDropdownOpen(false);
      return;
    }
    setThemeDropdownOpen(false);
    const result = await loadQuickBoards();
    if (!result) {
      const last = getLastOpenedBoard(user.id);
      if (last) {
        navigate(buildBoardUrl(last.projectId, last.boardId));
        return;
      }
      setBoardDropdownOpen(true);
      return;
    }
    if (result.totalProjects === 1 && result.totalBoards === 1) {
      const onlyGroup = result.groups.find((g) => g.boards.length === 1);
      if (onlyGroup) {
        navigate(buildBoardUrl(onlyGroup.project.id, onlyGroup.boards[0].id));
        return;
      }
    }
    setBoardDropdownOpen(true);
  }

  async function handleMobileBoardsClick() {
    if (mobileBoardsExpanded) {
      setMobileBoardsExpanded(false);
      return;
    }
    const result = await loadQuickBoards();
    if (!result) {
      const last = getLastOpenedBoard(user.id);
      if (last) {
        setMobileMenuOpen(false);
        navigate(buildBoardUrl(last.projectId, last.boardId));
        return;
      }
      setMobileBoardsExpanded(true);
      return;
    }
    if (result.totalProjects === 1 && result.totalBoards === 1) {
      const onlyGroup = result.groups.find((g) => g.boards.length === 1);
      if (onlyGroup) {
        setMobileMenuOpen(false);
        navigate(buildBoardUrl(onlyGroup.project.id, onlyGroup.boards[0].id));
        return;
      }
    }
    setMobileBoardsExpanded(true);
  }

  const bgClass = mode === 'board' ? 'bg-bg-topbar-board' : 'bg-bg-topbar-app';
  const lastOpenedBoard = getLastOpenedBoard(user.id);

  return (
    <header
      ref={headerRef}
      className={`h-[52px] ${bgClass} border-b border-white/12 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3 shrink-0 relative z-30 shadow-block-xs`}
    >
      {/* Left navigation — all interactive items aligned to h-9 */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        {mode === 'board' ? (
          <>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="hidden sm:inline-flex items-center h-9 cursor-pointer hover:opacity-90 shrink-0"
              aria-label="Donezo Home"
            >
              <BrandLogo size="sm" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex items-center gap-2 h-9 bg-white/8 hover:bg-white/14 border border-white/15 px-2.5 sm:px-3 text-xs font-semibold text-text-inverse transition-colors cursor-pointer min-w-0 shadow-block-xs"
            >
              <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-brand-accent" />
              <span className="truncate max-w-[125px] sm:max-w-[260px]">
                {projectName || 'Projects'}
              </span>
            </button>
          </>
        ) : (
          <>
            {/* Mobile navigation menu toggle (< md) */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className={`md:hidden inline-flex items-center justify-center h-9 w-9 border transition-colors cursor-pointer shrink-0 shadow-block-xs ${
                mobileMenuOpen
                  ? 'bg-white/15 border-white/30 text-white'
                  : 'bg-white/6 border-white/15 text-text-inverse hover:bg-white/12'
              }`}
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                navigate('/');
              }}
              className="inline-flex items-center h-9 cursor-pointer hover:opacity-90 shrink-0"
            >
              <BrandLogo size="sm" hideWordmarkOnNarrow />
            </button>

            {/* Desktop navigation (>= md) */}
            <nav
              className="hidden md:flex items-center gap-1.5 ml-1 lg:ml-2 shrink-0"
              aria-label="Main navigation"
            >
              <button
                type="button"
                onClick={() => navigate('/')}
                className={`h-9 inline-flex items-center px-3.5 text-xs font-medium whitespace-nowrap shrink-0 border transition-colors cursor-pointer ${
                  activeView === 'projects'
                    ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                    : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
                }`}
              >
                Projects
              </button>

              <div className="relative shrink-0" ref={dropdownRef}>
                <button
                  type="button"
                  onClick={() => void handleBoardsNavClick()}
                  aria-expanded={boardDropdownOpen}
                  className={`h-9 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium whitespace-nowrap border transition-colors cursor-pointer ${
                    boardDropdownOpen
                      ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                      : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
                  }`}
                >
                  Boards
                  <ChevronDown
                    className={`h-3.5 w-3.5 opacity-75 transition-transform ${
                      boardDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {boardDropdownOpen && (
                  <div className="absolute left-0 top-full mt-2 w-72 bg-surface-modal text-text-primary shadow-block-lg border border-border-light py-2 z-50">
                    <div className="px-3.5 py-1.5 border-b border-border-light text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                      Jump to Board
                    </div>
                    {loadingBoards ? (
                      <p className="px-3.5 py-4 text-xs text-text-secondary">Loading boards...</p>
                    ) : boardsLoadError ? (
                      <p className="px-3.5 py-4 text-xs text-text-secondary">{boardsLoadError}</p>
                    ) : boardGroups.length === 0 ? (
                      <p className="px-3.5 py-4 text-xs text-text-secondary">
                        No boards yet. Create a project first to add boards.
                      </p>
                    ) : (
                      <div className="max-h-72 overflow-y-auto py-1 divide-y divide-border-light">
                        {boardGroups.map(({ project, boards }) => (
                          <div key={project.id} className="px-2 py-1.5">
                            <p className="px-2 py-1 text-[11px] font-semibold text-text-muted truncate">
                              {project.name}
                            </p>
                            {boards.length === 0 ? (
                              <p className="px-2 py-1 text-[11px] text-text-muted italic">
                                No boards yet
                              </p>
                            ) : (
                              boards.map((b) => {
                                const isRecent = lastOpenedBoard?.boardId === b.id;
                                return (
                                  <button
                                    key={b.id}
                                    type="button"
                                    onClick={() => {
                                      setBoardDropdownOpen(false);
                                      navigate(buildBoardUrl(project.id, b.id));
                                    }}
                                    className="w-full h-8 flex items-center justify-between gap-2 px-2 text-left text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                                  >
                                    <span className="flex items-center gap-2 min-w-0">
                                      <LayoutDashboard className="h-3.5 w-3.5 text-brand-primary shrink-0" />
                                      <span className="truncate">{b.name}</span>
                                    </span>
                                    {isRecent && (
                                      <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-surface-subtle border border-border-light text-text-muted shrink-0">
                                        Recent
                                      </span>
                                    )}
                                  </button>
                                );
                              })
                            )}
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
                  className={`h-9 inline-flex items-center px-3.5 text-xs font-medium whitespace-nowrap shrink-0 border transition-colors cursor-pointer ${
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

      {/* Right controls — uniform h-9 height (and exact w-9 squares below lg) */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <div className="hidden sm:flex items-center">
          <SyncStatusPill status={syncStatus} />
        </div>
        <div className="sm:hidden flex items-center">
          <SyncStatusPill status={syncStatus} compact />
        </div>

        {/* Quick Theme Palette Switcher */}
        <div className="relative" ref={themeDropdownRef}>
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              setBoardDropdownOpen(false);
              setThemeDropdownOpen((v) => !v);
            }}
            aria-label={`Change theme (current: ${theme.name})`}
            aria-expanded={themeDropdownOpen}
            title={`Theme: ${theme.name}`}
            className={`inline-flex items-center justify-center h-9 w-9 border transition-colors cursor-pointer shadow-block-xs ${
              themeDropdownOpen
                ? 'bg-brand-primary border-brand-accent/50 text-white'
                : 'bg-white/6 border-white/15 text-text-inverse hover:bg-white/12'
            }`}
          >
            <Palette className="h-4 w-4" />
          </button>

          {themeDropdownOpen && (
            <div
              role="menu"
              aria-label="Theme selection"
              className="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-1.5rem)] bg-surface-modal text-text-primary shadow-block-lg border border-border-light py-2 z-50"
            >
              <div className="px-3.5 py-1.5 border-b border-border-light flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Theme
                </span>
                <span className="text-[11px] font-medium text-text-secondary">{theme.name}</span>
              </div>

              {(['light', 'dark'] as const).map((groupMode) => {
                const groupThemes = themes.filter((t) => t.mode === groupMode);
                return (
                  <div key={groupMode} className="px-2 pt-2 pb-1">
                    <div className="px-1.5 pb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                      {groupMode === 'dark' ? (
                        <Moon className="h-3 w-3" />
                      ) : (
                        <Sun className="h-3 w-3" />
                      )}
                      <span>{groupMode === 'dark' ? 'Dark Mode' : 'Light & Professional'}</span>
                    </div>
                    <div className="space-y-1">
                      {groupThemes.map((t) => {
                        const active = t.id === themeId;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => {
                              setTheme(t.id);
                              setThemeDropdownOpen(false);
                            }}
                            className={`w-full flex items-center justify-between gap-2.5 px-2 py-2 text-left border transition-colors cursor-pointer ${
                              active
                                ? 'bg-surface-subtle border-brand-primary text-text-primary'
                                : 'border-transparent hover:bg-surface-hover text-text-primary'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {/* Mini 4-chip blocky swatch */}
                              <span
                                className="inline-grid grid-cols-4 h-5 w-10 border border-border-light shrink-0 overflow-hidden"
                                aria-hidden="true"
                              >
                                <span style={{ backgroundColor: t.preview.topbar }} />
                                <span style={{ backgroundColor: t.preview.canvas }} />
                                <span style={{ backgroundColor: t.preview.surface }} />
                                <span style={{ backgroundColor: t.preview.accent }} />
                              </span>
                              <div className="min-w-0">
                                <p className="text-xs font-semibold truncate leading-tight">
                                  {t.name}
                                </p>
                              </div>
                            </div>
                            {active && <Check className="h-3.5 w-3.5 text-brand-primary shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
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
          onClick={() => {
            setMobileMenuOpen(false);
            onOpenAccount();
          }}
          aria-label={`Account settings for ${user.name}`}
          aria-current={activeView === 'account' ? 'page' : undefined}
          className={`inline-flex items-center justify-center gap-2 h-9 w-9 lg:w-auto lg:px-2 lg:pr-3 border text-xs font-medium transition-colors cursor-pointer shadow-block-xs ${
            activeView === 'account'
              ? 'bg-white/15 border-white/30 text-white'
              : 'bg-white/6 hover:bg-white/12 border-white/15 text-text-inverse'
          }`}
        >
          <Avatar name={user.name} seed={user.id} size="sm" />
          <span className="hidden lg:inline max-w-[140px] truncate leading-none">{user.name}</span>
        </button>
      </div>

      {/* Mobile navigation dropdown panel (< md, app mode) */}
      {mode === 'app' && mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden absolute inset-x-0 top-full bg-bg-topbar-app border-b border-white/15 shadow-block-lg px-3 py-2.5 space-y-1.5 z-40"
        >
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              navigate('/');
            }}
            className={`w-full h-9 flex items-center px-3 text-xs font-medium border transition-colors cursor-pointer ${
              activeView === 'projects'
                ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
            }`}
          >
            Projects
          </button>

          <div>
            <button
              type="button"
              onClick={() => void handleMobileBoardsClick()}
              aria-expanded={mobileBoardsExpanded}
              className="w-full h-9 flex items-center justify-between px-3 text-xs font-medium border border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10 transition-colors cursor-pointer"
            >
              <span>Boards</span>
              <ChevronDown
                className={`h-3.5 w-3.5 opacity-75 transition-transform ${
                  mobileBoardsExpanded ? 'rotate-180' : ''
                }`}
              />
            </button>

            {mobileBoardsExpanded && (
              <div className="mt-1 ml-2 border-l border-white/15 pl-2 space-y-1">
                {loadingBoards ? (
                  <p className="px-2 py-2 text-xs text-text-inverse-muted">Loading boards...</p>
                ) : boardsLoadError ? (
                  <p className="px-2 py-2 text-xs text-text-inverse-muted">{boardsLoadError}</p>
                ) : boardGroups.length === 0 ? (
                  <p className="px-2 py-2 text-xs text-text-inverse-muted">
                    No boards yet. Create a project first to add boards.
                  </p>
                ) : (
                  <div className="max-h-56 overflow-y-auto space-y-1.5 py-1">
                    {boardGroups.map(({ project, boards }) => (
                      <div key={project.id} className="space-y-0.5">
                        <p className="px-2 py-0.5 text-[11px] font-semibold text-text-inverse-muted truncate">
                          {project.name}
                        </p>
                        {boards.length === 0 ? (
                          <p className="px-2 py-1 text-[11px] text-text-inverse-muted/75 italic">
                            No boards yet
                          </p>
                        ) : (
                          boards.map((b) => {
                            const isRecent = lastOpenedBoard?.boardId === b.id;
                            return (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => {
                                  setMobileMenuOpen(false);
                                  setMobileBoardsExpanded(false);
                                  navigate(buildBoardUrl(project.id, b.id));
                                }}
                                className="w-full h-8 flex items-center justify-between gap-2 px-2 text-left text-xs font-medium text-text-inverse hover:bg-white/10 cursor-pointer"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <LayoutDashboard className="h-3.5 w-3.5 text-brand-accent shrink-0" />
                                  <span className="truncate">{b.name}</span>
                                </span>
                                {isRecent && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-white/10 border border-white/15 text-text-inverse-muted shrink-0">
                                    Recent
                                  </span>
                                )}
                              </button>
                            );
                          })
                        )}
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
              onClick={() => {
                setMobileMenuOpen(false);
                navigate('/admin');
              }}
              className={`w-full h-9 flex items-center px-3 text-xs font-medium border transition-colors cursor-pointer ${
                activeView === 'admin'
                  ? 'bg-white/12 border-white/20 text-white shadow-block-xs'
                  : 'border-transparent text-text-inverse-muted hover:text-white hover:bg-white/6 hover:border-white/10'
              }`}
            >
              Admin Console
            </button>
          )}
        </nav>
      )}
    </header>
  );
}
