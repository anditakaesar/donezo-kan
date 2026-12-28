import { useEffect, useState } from 'react';

export interface AppRoute {
  pathname: string;
  search: string;
  searchParams: URLSearchParams;
}

export type AccountSection = 'profile' | 'security' | 'sessions' | 'preferences';
export type BoardViewMode = 'board' | 'timeline';

const ACCOUNT_SECTIONS = new Set<AccountSection>(['profile', 'security', 'sessions', 'preferences']);

export type ParsedRoute =
  | { view: 'setup' }
  | { view: 'login'; ssoError: string; next: string }
  | { view: 'register'; token: string }
  | { view: 'reset_password'; token: string }
  | { view: 'admin' }
  | { view: 'account'; section: AccountSection }
  | {
      view: 'board';
      projectId: string;
      boardId: string;
      cardId: string | null;
      boardView: BoardViewMode;
    }
  | { view: 'projects' };

function readLocation(): AppRoute {
  const pathname = window.location.pathname || '/';
  const search = window.location.search || '';
  return {
    pathname,
    search,
    searchParams: new URLSearchParams(search),
  };
}

export function navigate(to: string, options?: { replace?: boolean }): void {
  if (options?.replace) {
    window.history.replaceState(null, '', to);
  } else {
    window.history.pushState(null, '', to);
  }
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function useAppRoute(): AppRoute {
  const [route, setRoute] = useState<AppRoute>(readLocation);

  useEffect(() => {
    const onChange = () => setRoute(readLocation());
    window.addEventListener('popstate', onChange);
    return () => window.removeEventListener('popstate', onChange);
  }, []);

  return route;
}

export function sanitizeNextPath(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (
    !trimmed ||
    trimmed.length > 512 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001F\u007F]/.test(trimmed)
  ) {
    return '/';
  }
  return trimmed;
}

export function parseRoute(route: AppRoute): ParsedRoute {
  const p = route.pathname.replace(/\/+$/, '') || '/';
  if (p === '/setup') return { view: 'setup' };
  if (p === '/login') {
    return {
      view: 'login',
      ssoError: route.searchParams.get('sso_error') ?? '',
      next: sanitizeNextPath(route.searchParams.get('next')),
    };
  }
  if (p === '/register') {
    return { view: 'register', token: route.searchParams.get('token') ?? '' };
  }
  if (p === '/reset-password') {
    return { view: 'reset_password', token: route.searchParams.get('token') ?? '' };
  }
  if (p === '/admin') return { view: 'admin' };
  if (p === '/account') {
    const rawSection = route.searchParams.get('section') ?? 'profile';
    const section: AccountSection = ACCOUNT_SECTIONS.has(rawSection as AccountSection)
      ? (rawSection as AccountSection)
      : 'profile';
    return { view: 'account', section };
  }

  const boardMatch = /^\/projects\/([^/]+)\/boards\/([^/]+)$/.exec(p);
  if (boardMatch) {
    const rawView = route.searchParams.get('view');
    const boardView: BoardViewMode = rawView === 'timeline' ? 'timeline' : 'board';
    return {
      view: 'board',
      projectId: decodeURIComponent(boardMatch[1]),
      boardId: decodeURIComponent(boardMatch[2]),
      cardId: route.searchParams.get('card'),
      boardView,
    };
  }

  return { view: 'projects' };
}

export function buildBoardUrl(
  projectId: string,
  boardId: string,
  cardId?: string | null,
  boardView?: BoardViewMode,
): string {
  const base = `/projects/${encodeURIComponent(projectId)}/boards/${encodeURIComponent(boardId)}`;
  const params = new URLSearchParams();
  if (boardView === 'timeline') {
    params.set('view', 'timeline');
  }
  if (cardId) {
    params.set('card', cardId);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildAccountUrl(section?: AccountSection): string {
  if (!section || section === 'profile') return '/account';
  return `/account?section=${encodeURIComponent(section)}`;
}

export interface LastOpenedBoard {
  projectId: string;
  boardId: string;
  boardName?: string;
}

function lastBoardStorageKey(userId: string): string {
  return `donezo:lastBoard:${userId}`;
}

export function saveLastOpenedBoard(userId: string, entry: LastOpenedBoard): void {
  try {
    localStorage.setItem(lastBoardStorageKey(userId), JSON.stringify(entry));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

export function getLastOpenedBoard(userId: string): LastOpenedBoard | null {
  try {
    const raw = localStorage.getItem(lastBoardStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastOpenedBoard>;
    if (typeof parsed.projectId === 'string' && typeof parsed.boardId === 'string') {
      return {
        projectId: parsed.projectId,
        boardId: parsed.boardId,
        boardName: typeof parsed.boardName === 'string' ? parsed.boardName : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearLastOpenedBoard(userId: string): void {
  try {
    localStorage.removeItem(lastBoardStorageKey(userId));
  } catch {
    // Ignore.
  }
}
