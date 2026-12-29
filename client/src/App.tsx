import { useCallback, useEffect, useMemo, useState } from 'react';
import { defaultApiClient } from './api/client';
import { AccountPage } from './components/account/AccountPage';
import { AdminConsolePage } from './components/admin/AdminConsolePage';
import {
  FirstRunSetupPage,
  LoginPage,
  PasswordResetPage,
  RegisterPage,
} from './components/auth/AuthPages';
import { BoardAccessRevokedModal, ReauthModal } from './components/auth/SyncModals';
import { BoardWorkspacePage } from './components/board/BoardWorkspacePage';
import { TopBar } from './components/layout/TopBar';
import { MembersAccessModal } from './components/modals/MembersAccessModal';
import { NotificationsDrawer } from './components/notifications/NotificationsDrawer';
import { ProjectsPage } from './components/projects/ProjectsPage';
import { SyncToastStack } from './components/ui/Primitives';
import { SyncEngine } from './sync/SyncEngine';
import { useSyncEngineStatus } from './sync/useBoardSync';
import type { ProjectSummary, SSOStatus, User, UserPreferences } from './types/auth';
import {
  buildBoardUrl,
  clearLastOpenedBoard,
  navigate,
  parseRoute,
  sanitizeNextPath,
  useAppRoute,
} from './ui/router';

interface MembersModalConfig {
  projectId: string;
  projectName: string;
  boardId?: string;
  boardName?: string;
  initialTab: 'board' | 'project';
  canManageBoard: boolean;
  canManageProject: boolean;
}

export default function App() {
  const rawRoute = useAppRoute();
  const route = useMemo(() => parseRoute(rawRoute), [rawRoute]);

  const [booting, setBooting] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [allowOpenSignup, setAllowOpenSignup] = useState(false);
  const [localLoginEnabled, setLocalLoginEnabled] = useState(true);
  const [ssoStatus, setSsoStatus] = useState<SSOStatus>({ enabled: false });
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [appVersion, setAppVersion] = useState<string>(() =>
    typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim() !== ''
      ? __APP_VERSION__.trim()
      : 'dev',
  );

  const [engine, setEngine] = useState<SyncEngine | null>(null);
  const syncStatus = useSyncEngineStatus(engine);

  const [activeBoardProject, setActiveBoardProject] = useState<ProjectSummary | null>(null);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [membersModal, setMembersModal] = useState<MembersModalConfig | null>(null);
  const [revokedBoardModal, setRevokedBoardModal] = useState<{ open: boolean; boardName?: string }>({
    open: false,
  });

  // Initial auth bootstrap
  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      try {
        const status = await defaultApiClient.getAuthStatus();
        if (cancelled) return;
        setInitialized(status.initialized);
        setAllowOpenSignup(status.allowOpenSignup);
        setLocalLoginEnabled(status.localLoginEnabled ?? true);
        setSsoStatus(status.sso ?? { enabled: false });
        setCurrentUser(status.currentUser ?? null);
      } catch {
        // Offline or network hiccup during boot: keep UI responsive.
      } finally {
        if (!cancelled) setBooting(false);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load user preferences & unread notification count when authenticated
  useEffect(() => {
    if (!currentUser) {
      setPreferences(null);
      setUnreadCount(0);
      return;
    }
    let cancelled = false;
    void defaultApiClient
      .getMe()
      .then((res) => {
        if (!cancelled) {
          setPreferences(res.preferences);
          if (typeof res.version === 'string' && res.version.trim() !== '') {
            setAppVersion(res.version.trim());
          }
        }
      })
      .catch(() => {});

    void defaultApiClient
      .listNotifications({ limit: 1 })
      .then((page) => {
        if (!cancelled) setUnreadCount(page.unreadCount);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id]);

  // Create & manage per-user SyncEngine lifecycle
  useEffect(() => {
    if (!currentUser) {
      setEngine((prev) => {
        prev?.stop();
        return null;
      });
      return;
    }

    const nextEngine = new SyncEngine({
      userId: currentUser.id,
      api: defaultApiClient,
      onAuthExpiredWithoutOutbox: () => {
        setCurrentUser(null);
        navigate('/login', { replace: true });
      },
      onNotification: () => {
        setUnreadCount((c) => c + 1);
      },
    });
    setEngine(nextEngine);
    void nextEngine.start();

    return () => {
      nextEngine.stop();
    };
  }, [currentUser?.id]);

  // Route guards once bootstrap completes
  useEffect(() => {
    if (booting) return;

    if (!initialized) {
      if (route.view !== 'setup') {
        navigate('/setup', { replace: true });
      }
      return;
    }

    if (route.view === 'setup') {
      navigate(currentUser ? '/' : '/login', { replace: true });
      return;
    }

    const isPublicRoute =
      route.view === 'login' || route.view === 'register' || route.view === 'reset_password';

    if (!currentUser && !isPublicRoute) {
      const target = sanitizeNextPath(`${rawRoute.pathname}${rawRoute.search}`);
      const loginUrl =
        target !== '/' ? `/login?next=${encodeURIComponent(target)}` : '/login';
      navigate(loginUrl, { replace: true });
      return;
    }

    if (currentUser && isPublicRoute) {
      navigate('/', { replace: true });
      return;
    }

    if (currentUser && route.view === 'admin' && !currentUser.isAdmin) {
      navigate('/', { replace: true });
    }
  }, [booting, initialized, currentUser, route.view, rawRoute.pathname, rawRoute.search]);

  const handleAuthenticated = useCallback((user: User) => {
    setInitialized(true);
    setCurrentUser(user);
  }, []);

  const handleSignOutAndWipe = useCallback(async () => {
    const uid = currentUser?.id;
    let logoutRedirectUrl: string | undefined;
    try {
      const res = await defaultApiClient.logout();
      if (typeof res?.logoutRedirectUrl === 'string' && res.logoutRedirectUrl.trim()) {
        logoutRedirectUrl = res.logoutRedirectUrl.trim();
      }
    } catch {
      // Proceed with local wipe even if network/session is already gone.
    }
    if (engine) {
      await engine.logoutAndWipe();
    }
    if (uid) {
      clearLastOpenedBoard(uid);
    }
    setNotificationsOpen(false);
    setMembersModal(null);
    setCurrentUser(null);
    if (logoutRedirectUrl) {
      window.location.assign(logoutRedirectUrl);
      return;
    }
    navigate('/login', { replace: true });
  }, [currentUser?.id, engine]);

  const handleReauthenticated = useCallback(
    async (authenticatedUser: User) => {
      if (!engine) {
        setCurrentUser(authenticatedUser);
        return;
      }
      const result = await engine.handleReauthSuccess(authenticatedUser.id);
      if (result === 'wiped_different_user') {
        setCurrentUser(authenticatedUser);
      }
    },
    [engine],
  );

  // Resolve a boardId from Notifications Drawer into /projects/:projectId/boards/:boardId?card=...
  const handleNavigateFromNotification = useCallback(
    async (targetBoardId: string, cardId?: string | null) => {
      try {
        const { projects } = await defaultApiClient.listProjects();
        for (const p of projects) {
          const { boards } = await defaultApiClient.listBoards(p.id);
          if (boards.some((b) => b.id === targetBoardId)) {
            navigate(buildBoardUrl(p.id, targetBoardId, cardId));
            return;
          }
        }
      } catch {
        // Fallback to projects home if lookup fails.
      }
      navigate('/');
    },
    [],
  );

  if (booting) {
    return (
      <div className="min-h-screen bg-bg-auth flex items-center justify-center text-sm text-text-inverse">
        Loading Donezo...
      </div>
    );
  }

  // Public / Auth routes
  if (!initialized || route.view === 'setup') {
    return <FirstRunSetupPage onAuthenticated={handleAuthenticated} />;
  }
  if (route.view === 'login') {
    return (
      <LoginPage
        allowOpenSignup={allowOpenSignup}
        localLoginEnabled={localLoginEnabled}
        sso={ssoStatus}
        ssoError={route.ssoError}
        nextPath={route.next}
        onAuthenticated={handleAuthenticated}
      />
    );
  }
  if (route.view === 'register') {
    return (
      <RegisterPage
        token={route.token}
        allowOpenSignup={allowOpenSignup}
        localLoginEnabled={localLoginEnabled}
        sso={ssoStatus}
        onAuthenticated={handleAuthenticated}
      />
    );
  }
  if (route.view === 'reset_password') {
    return <PasswordResetPage token={route.token} />;
  }

  if (!currentUser || !engine) {
    return null;
  }

  const isBoardView = route.view === 'board';
  const topBarActiveView =
    route.view === 'admin'
      ? 'admin'
      : route.view === 'account'
        ? 'account'
        : isBoardView
          ? 'board'
          : 'projects';

  return (
    <div className="min-h-screen flex flex-col bg-bg-projects">
      <TopBar
        mode={isBoardView ? 'board' : 'app'}
        activeView={topBarActiveView}
        projectName={activeBoardProject?.name}
        user={currentUser}
        syncStatus={syncStatus}
        unreadCount={unreadCount}
        notificationsOpen={notificationsOpen}
        onToggleNotifications={() => setNotificationsOpen((v) => !v)}
        onOpenAccount={() => navigate('/account')}
      />

      <main className="flex-1">
        {route.view === 'admin' && currentUser.isAdmin ? (
          <AdminConsolePage currentUser={currentUser} />
        ) : route.view === 'account' ? (
          <AccountPage
            section={route.section}
            user={currentUser}
            preferences={preferences}
            sso={ssoStatus}
            localLoginEnabled={localLoginEnabled}
            appVersion={appVersion}
            onUserUpdated={setCurrentUser}
            onPreferencesUpdated={setPreferences}
            onSignOutAndWipe={handleSignOutAndWipe}
          />
        ) : route.view === 'board' ? (
          <BoardWorkspacePage
            engine={engine}
            syncStatus={syncStatus}
            currentUser={currentUser}
            projectId={route.projectId}
            boardId={route.boardId}
            selectedCardId={route.cardId}
            boardView={route.boardView}
            onProjectInfoLoaded={setActiveBoardProject}
            onOpenMembersModal={(opts) =>
              setMembersModal({
                ...opts,
                initialTab: 'board',
              })
            }
            onBoardRevoked={(boardName) => setRevokedBoardModal({ open: true, boardName })}
          />
        ) : (
          <ProjectsPage
            preferences={preferences}
            onPreferencesUpdated={setPreferences}
            onOpenProjectMembers={(project) =>
              setMembersModal({
                projectId: project.id,
                projectName: project.name,
                initialTab: 'project',
                canManageBoard: false,
                canManageProject: project.role === 'owner' || project.role === 'admin',
              })
            }
          />
        )}
      </main>

      {/* Live Notifications Inbox Drawer */}
      <NotificationsDrawer
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        liveNotifications={syncStatus?.liveNotifications ?? []}
        unreadCount={unreadCount}
        onUnreadCountChange={setUnreadCount}
        onNavigateToBoard={handleNavigateFromNotification}
      />

      {/* Hierarchical RBAC Members & Access Modal */}
      {membersModal && (
        <MembersAccessModal
          open
          onClose={() => setMembersModal(null)}
          projectId={membersModal.projectId}
          projectName={membersModal.projectName}
          boardId={membersModal.boardId}
          boardName={membersModal.boardName}
          initialTab={membersModal.initialTab}
          canManageBoard={membersModal.canManageBoard}
          canManageProject={membersModal.canManageProject}
          onMembersChanged={() => {
            if (membersModal.boardId) {
              void engine.refreshBoardSnapshot(membersModal.boardId);
            }
          }}
        />
      )}

      {/* Non-Destructive 401 Re-Auth Modal (preserves offline outbox!) */}
      <ReauthModal
        open={syncStatus?.authState === 'reauth_required'}
        user={currentUser}
        pendingCount={syncStatus?.totalPendingOps ?? 0}
        sso={ssoStatus}
        localLoginEnabled={localLoginEnabled}
        onReauthenticated={handleReauthenticated}
        onDiscardAndSignOut={handleSignOutAndWipe}
      />

      {/* Live BOARD_ACCESS_REVOKED Modal */}
      <BoardAccessRevokedModal
        open={revokedBoardModal.open}
        boardName={revokedBoardModal.boardName}
        onReturnToProjects={() => {
          setRevokedBoardModal({ open: false });
          navigate('/', { replace: true });
        }}
      />

      {/* Non-blocking sync / conflict / revocation toasts */}
      <SyncToastStack
        notices={syncStatus?.notices ?? []}
        onDismiss={(id) => engine.dismissNotice(id)}
      />
    </div>
  );
}
