import type {
  AuthStatus,
  BoardMemberDetail,
  BoardRole,
  BoardSummary,
  IssuedToken,
  NotificationsPage,
  PreferencesPatch,
  ProjectMemberDetail,
  ProjectRole,
  ProjectSummary,
  User,
  UserPreferences,
  UserSessionSummary,
} from '../types/auth';
import type {
  ArchivedCardDetail,
  ArchivedCardsPage,
  BoardSnapshot,
  CardActivitiesPage,
  CardActivityCategory,
  CardAttachmentEntity,
  CardAttachmentsResponse,
} from '../types/board';
import type { EventsPage, MutableOpType, OpRequest, OpResponse } from '../types/sync';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class HistoryExpiredApiError extends ApiError {
  readonly minSeq: number;
  readonly lastSeq: number;

  constructor(minSeq: number, lastSeq: number, message: string) {
    super(410, 'SYNC_HISTORY_EXPIRED', message, { minSeq, lastSeq });
    this.name = 'HistoryExpiredApiError';
    this.minSeq = minSeq;
    this.lastSeq = lastSeq;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const upper = method.toUpperCase();
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    if (MUTATION_METHODS.has(upper)) {
      headers['X-CSRF-Protection'] = '1';
    }

    let encodedBody: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      encodedBody = JSON.stringify(body);
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: upper,
      credentials: 'same-origin',
      headers,
      body: encodedBody,
      signal,
    });

    const contentType = res.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const data = isJson ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;

    if (!res.ok) {
      const code = typeof data?.code === 'string' ? data.code : `HTTP_${res.status}`;
      const message =
        typeof data?.message === 'string'
          ? data.message
          : typeof data?.error === 'string'
            ? data.error
            : res.statusText || 'Request failed';

      if (res.status === 410 && code === 'SYNC_HISTORY_EXPIRED') {
        const minSeq = typeof data?.minSeq === 'number' ? data.minSeq : 0;
        const lastSeq = typeof data?.lastSeq === 'number' ? data.lastSeq : 0;
        throw new HistoryExpiredApiError(minSeq, lastSeq, message);
      }

      throw new ApiError(res.status, code, message, data ?? undefined);
    }

    return data as T;
  }

  // --- Auth & Profile ---

  getAuthStatus(): Promise<AuthStatus> {
    return this.request<AuthStatus>('GET', '/api/auth/status');
  }

  setupAdmin(input: { email: string; name: string; password: string }): Promise<{ user: User }> {
    return this.request<{ user: User }>('POST', '/api/auth/setup', input);
  }

  login(input: { email: string; password: string }): Promise<{ user: User }> {
    return this.request<{ user: User }>('POST', '/api/auth/login', input);
  }

  logout(): Promise<{ ok: boolean; logoutRedirectUrl?: string }> {
    return this.request<{ ok: boolean; logoutRedirectUrl?: string }>('POST', '/api/auth/logout');
  }

  register(input: {
    token?: string;
    email: string;
    name: string;
    password: string;
  }): Promise<{ user: User }> {
    return this.request<{ user: User }>('POST', '/api/auth/register', input);
  }

  confirmPasswordReset(input: { token: string; newPassword: string }): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('POST', '/api/auth/password-reset/confirm', input);
  }

  getMe(): Promise<{ user: User; preferences: UserPreferences; version?: string }> {
    return this.request<{ user: User; preferences: UserPreferences; version?: string }>('GET', '/api/me');
  }

  updateMe(input: { name: string }): Promise<{ user: User }> {
    return this.request<{ user: User }>('PATCH', '/api/me', input);
  }

  changeMyPassword(input: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{ user: User; revokedOtherSessions: number }> {
    return this.request<{ user: User; revokedOtherSessions: number }>(
      'POST',
      '/api/me/password',
      input,
    );
  }

  listMySessions(): Promise<{ sessions: UserSessionSummary[] }> {
    return this.request<{ sessions: UserSessionSummary[] }>('GET', '/api/me/sessions');
  }

  revokeMySession(sessionId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      'DELETE',
      `/api/me/sessions/${encodeURIComponent(sessionId)}`,
    );
  }

  revokeOtherSessions(): Promise<{ revokedCount: number }> {
    return this.request<{ revokedCount: number }>('POST', '/api/me/sessions/revoke-others');
  }

  updateMyPreferences(patch: PreferencesPatch): Promise<{ preferences: UserPreferences }> {
    return this.request<{ preferences: UserPreferences }>('PATCH', '/api/me/preferences', patch);
  }

  // --- Admin ---

  listUsers(): Promise<{ users: User[] }> {
    return this.request<{ users: User[] }>('GET', '/api/admin/users');
  }

  createInvite(email: string): Promise<IssuedToken> {
    return this.request<IssuedToken>('POST', '/api/admin/invites', { email });
  }

  createPasswordResetLink(userId: string): Promise<IssuedToken> {
    return this.request<IssuedToken>(
      'POST',
      `/api/admin/users/${encodeURIComponent(userId)}/reset-link`,
    );
  }

  setUserDeactivated(userId: string, isDeactivated: boolean): Promise<{ user: User }> {
    return this.request<{ user: User }>(
      'PATCH',
      `/api/admin/users/${encodeURIComponent(userId)}`,
      { isDeactivated },
    );
  }

  // --- Projects & Boards ---

  listProjects(): Promise<{ projects: ProjectSummary[] }> {
    return this.request<{ projects: ProjectSummary[] }>('GET', '/api/projects');
  }

  createProject(input: {
    name: string;
    description?: string | null;
    backgroundColor?: string | null;
  }): Promise<{ project: ProjectSummary }> {
    return this.request<{ project: ProjectSummary }>('POST', '/api/projects', input);
  }

  updateProject(
    projectId: string,
    input: {
      name?: string;
      description?: string | null;
      backgroundColor?: string | null;
    },
  ): Promise<{ project: ProjectSummary }> {
    return this.request<{ project: ProjectSummary }>(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}`,
      input,
    );
  }

  deleteProject(projectId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}`,
    );
  }

  reorderProjects(projectIds: string[]): Promise<{ projectIds: string[] }> {
    return this.request<{ projectIds: string[] }>('PUT', '/api/projects/order', {
      projectIds,
    });
  }

  setProjectPinned(
    projectId: string,
    isPinned: boolean,
  ): Promise<{ projectId: string; isPinned: boolean }> {
    return this.request<{ projectId: string; isPinned: boolean }>(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/pin`,
      { isPinned },
    );
  }

  listProjectMembers(projectId: string): Promise<{ members: ProjectMemberDetail[] }> {
    return this.request<{ members: ProjectMemberDetail[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/members`,
    );
  }

  addProjectMember(
    projectId: string,
    input: { userId?: string; email?: string; role: ProjectRole },
  ): Promise<{ member: ProjectMemberDetail }> {
    return this.request<{ member: ProjectMemberDetail }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/members`,
      input,
    );
  }

  updateProjectMember(
    projectId: string,
    userId: string,
    role: ProjectRole,
  ): Promise<{ member: ProjectMemberDetail }> {
    return this.request<{ member: ProjectMemberDetail }>(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      { role },
    );
  }

  removeProjectMember(projectId: string, userId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    );
  }

  listBoards(projectId: string): Promise<{ boards: BoardSummary[] }> {
    return this.request<{ boards: BoardSummary[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/boards`,
    );
  }

  createBoard(projectId: string, name: string): Promise<{ board: BoardSummary }> {
    return this.request<{ board: BoardSummary }>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/boards`,
      { name },
    );
  }

  updateBoard(
    boardId: string,
    input: { name?: string; position?: number },
  ): Promise<{ board: BoardSummary }> {
    return this.request<{ board: BoardSummary }>(
      'PATCH',
      `/api/boards/${encodeURIComponent(boardId)}`,
      input,
    );
  }

  deleteBoard(boardId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>('DELETE', `/api/boards/${encodeURIComponent(boardId)}`);
  }

  listBoardMembers(boardId: string): Promise<{ members: BoardMemberDetail[] }> {
    return this.request<{ members: BoardMemberDetail[] }>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/members`,
    );
  }

  addBoardMember(
    boardId: string,
    input: { userId?: string; email?: string; role: BoardRole; canComment?: boolean },
  ): Promise<{ member: BoardMemberDetail }> {
    return this.request<{ member: BoardMemberDetail }>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/members`,
      input,
    );
  }

  updateBoardMember(
    boardId: string,
    userId: string,
    input: { role: BoardRole; canComment?: boolean },
  ): Promise<{ member: BoardMemberDetail }> {
    return this.request<{ member: BoardMemberDetail }>(
      'PATCH',
      `/api/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(userId)}`,
      input,
    );
  }

  removeBoardMember(boardId: string, userId: string): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      'DELETE',
      `/api/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(userId)}`,
    );
  }

  // --- Notifications ---

  listNotifications(params?: { cursor?: string; limit?: number }): Promise<NotificationsPage> {
    const qs = new URLSearchParams();
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.size > 0 ? `?${qs.toString()}` : '';
    return this.request<NotificationsPage>('GET', `/api/notifications${suffix}`);
  }

  markNotificationsRead(input: {
    id?: string;
    ids?: string[];
    markAll?: boolean;
  }): Promise<{ updated: number }> {
    return this.request<{ updated: number }>('POST', '/api/notifications/mark-read', input);
  }

  // --- Offline-First Board Sync ---

  getBoardSnapshot(boardId: string, signal?: AbortSignal): Promise<BoardSnapshot> {
    return this.request<BoardSnapshot>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/snapshot`,
      undefined,
      signal,
    );
  }

  applyBoardOp<T extends MutableOpType>(
    boardId: string,
    op: OpRequest<T>,
    signal?: AbortSignal,
  ): Promise<OpResponse> {
    return this.request<OpResponse>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/ops`,
      op,
      signal,
    );
  }

  getBoardEvents(
    boardId: string,
    sinceSeq: number,
    limit = 500,
    signal?: AbortSignal,
  ): Promise<EventsPage> {
    const qs = new URLSearchParams({
      since: String(sinceSeq),
      limit: String(limit),
    });
    return this.request<EventsPage>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/events?${qs.toString()}`,
      undefined,
      signal,
    );
  }

  // --- Archived Cards (Online REST) ---

  listArchivedCards(
    boardId: string,
    params?: { q?: string; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<ArchivedCardsPage> {
    const qs = new URLSearchParams();
    if (params?.q && params.q.trim() !== '') qs.set('q', params.q.trim());
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.cursor) qs.set('cursor', params.cursor);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : '';
    return this.request<ArchivedCardsPage>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/archived-cards${suffix}`,
      undefined,
      signal,
    );
  }

  getArchivedCardDetail(
    boardId: string,
    cardId: string,
    signal?: AbortSignal,
  ): Promise<ArchivedCardDetail> {
    return this.request<ArchivedCardDetail>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/archived-cards/${encodeURIComponent(cardId)}`,
      undefined,
      signal,
    );
  }

  // --- Card Action History (Online REST) ---

  listCardActivities(
    boardId: string,
    cardId: string,
    params?: { category?: CardActivityCategory; limit?: number; cursor?: string },
    signal?: AbortSignal,
  ): Promise<CardActivitiesPage> {
    const qs = new URLSearchParams();
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.cursor) qs.set('cursor', params.cursor);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : '';
    return this.request<CardActivitiesPage>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/activities${suffix}`,
      undefined,
      signal,
    );
  }

  // --- File Attachments (Online-Only REST) ---

  listCardAttachments(
    boardId: string,
    cardId: string,
    signal?: AbortSignal,
  ): Promise<CardAttachmentsResponse> {
    return this.request<CardAttachmentsResponse>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/attachments`,
      undefined,
      signal,
    );
  }

  async uploadCardAttachment(
    boardId: string,
    cardId: string,
    file: File,
    signal?: AbortSignal,
  ): Promise<{ attachment: CardAttachmentEntity }> {
    const form = new FormData();
    form.append('file', file, file.name);

    const res = await this.fetchImpl(
      `${this.baseUrl}/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/attachments`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Protection': '1',
        },
        body: form,
        signal,
      },
    );

    const contentType = res.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const data = isJson
      ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
      : null;

    if (!res.ok) {
      const code = typeof data?.code === 'string' ? data.code : `HTTP_${res.status}`;
      const message =
        typeof data?.message === 'string'
          ? data.message
          : typeof data?.error === 'string'
            ? data.error
            : res.statusText || 'Upload failed';
      throw new ApiError(res.status, code, message, data ?? undefined);
    }

    return data as { attachment: CardAttachmentEntity };
  }

  deleteCardAttachment(
    boardId: string,
    cardId: string,
    attachmentId: string,
  ): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>(
      'DELETE',
      `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/attachments/${encodeURIComponent(attachmentId)}`,
    );
  }

  getAttachmentDownloadUrl(
    boardId: string,
    cardId: string,
    attachmentId: string,
    inline = false,
  ): string {
    const base = `${this.baseUrl}/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/attachments/${encodeURIComponent(attachmentId)}/download`;
    return inline ? `${base}?inline=1` : base;
  }
}

export const defaultApiClient = new ApiClient();
