export type ProjectRole = 'owner' | 'admin' | 'member';
export type BoardRole = 'owner' | 'editor' | 'viewer';
export type ProjectSortMode = 'custom' | 'updated' | 'name';

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  hasPassword: boolean;
  ssoLinked: boolean;
  isAdmin: boolean;
  isDeactivated: boolean;
  passwordChangedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserPreferences {
  userId: string;
  subscribeToOwnCards: boolean;
  subscribeWhenCommenting: boolean;
  locale: string;
  projectsSortMode: ProjectSortMode;
  updatedAt: string;
}

export interface PreferencesPatch {
  subscribeToOwnCards?: boolean;
  subscribeWhenCommenting?: boolean;
  locale?: string;
  projectsSortMode?: ProjectSortMode;
}

export interface UserSessionSummary {
  id: string;
  userAgent?: string | null;
  isCurrent: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

export interface SSOStatus {
  enabled: boolean;
  displayName?: string;
  loginUrl?: string;
}

export interface AuthStatus {
  initialized: boolean;
  allowOpenSignup: boolean;
  localLoginEnabled: boolean;
  sso: SSOStatus;
  currentUser?: User | null;
}

export interface IssuedToken {
  token: string;
  url: string;
  email: string;
  expiresAt: string;
}

export interface ProjectMemberPreview {
  userId: string;
  name: string;
  avatarUrl?: string | null;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string | null;
  backgroundColor?: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  role?: ProjectRole | null;
  boardCount?: number;
  memberCount?: number;
  memberPreview?: ProjectMemberPreview[];
  customOrder?: number | null;
  isPinned?: boolean;
}

export interface ProjectMemberDetail {
  projectId: string;
  userId: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  role: ProjectRole;
  createdAt: string;
}

export interface BoardSummary {
  id: string;
  projectId: string;
  name: string;
  position: number;
  lastSeq: number;
  minSeq: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  effectiveRole: BoardRole;
  canComment: boolean;
}

export interface BoardMemberDetail {
  boardId: string;
  userId: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  role: BoardRole;
  canComment: boolean;
  inherited: boolean;
  createdAt: string;
}

export type NotificationType =
  | 'card_assigned'
  | 'card_commented'
  | 'card_mentioned'
  | 'card_due_soon'
  | 'board_invited';

export interface Notification {
  id: string;
  userId: string;
  actorUserId?: string | null;
  boardId: string;
  cardId?: string | null;
  type: NotificationType;
  payload: Record<string, unknown>;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationsPage {
  notifications: Notification[];
  nextCursor?: string;
  unreadCount: number;
}
