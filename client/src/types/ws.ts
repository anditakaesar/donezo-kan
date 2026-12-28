import type { BoardRole, Notification } from './auth';
import type { BoardEvent } from './sync';

export type WSConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'auth_expired';

export type ClientWSFrame =
  | { type: 'SUBSCRIBE_BOARD'; boardId: string; sinceSeq?: number }
  | { type: 'UNSUBSCRIBE_BOARD'; boardId: string };

export type ServerWSFrame =
  | { type: 'SUBSCRIBED'; boardId: string; lastSeq: number; minSeq: number }
  | { type: 'BOARD_EVENT'; boardId: string; event: BoardEvent }
  | { type: 'BOARD_ACCESS_REVOKED'; boardId: string }
  | { type: 'BOARD_ROLE_CHANGED'; boardId: string; role: BoardRole; canComment: boolean }
  | { type: 'NOTIFICATION'; notification: Notification }
  | { type: 'ERROR'; boardId?: string; code: string };
