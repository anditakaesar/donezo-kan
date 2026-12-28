import type { BoardRole, Notification } from '../types/auth';
import type { WSConnectionState } from '../types/ws';

export type LeaderMessage =
  | { type: 'TAB_HEARTBEAT'; tabId: string; boardIds: string[]; ts: number }
  | { type: 'TAB_CLOSED'; tabId: string }
  | { type: 'OUTBOX_ENQUEUED'; tabId: string; boardId: string; opId: string; hlc?: string }
  | { type: 'SYNC_COMMITTED'; tabId: string; boardId: string; lastSeq: number }
  | { type: 'WS_STATUS'; tabId: string; status: WSConnectionState }
  | { type: 'BOARD_ACCESS_REVOKED'; tabId: string; boardId: string }
  | {
      type: 'BOARD_ROLE_CHANGED';
      tabId: string;
      boardId: string;
      role: BoardRole;
      canComment: boolean;
    }
  | { type: 'NOTIFICATION'; tabId: string; notification: Notification }
  | { type: 'AUTH_EXPIRED'; tabId: string; userId: string; pendingOutboxCount: number }
  | { type: 'AUTH_RESUMED'; tabId: string; userId: string }
  | { type: 'LOGOUT'; tabId: string; userId: string };

export type LeaderMessageInput =
  | { type: 'TAB_HEARTBEAT'; boardIds: string[]; ts: number }
  | { type: 'TAB_CLOSED' }
  | { type: 'OUTBOX_ENQUEUED'; boardId: string; opId: string; hlc?: string }
  | { type: 'SYNC_COMMITTED'; boardId: string; lastSeq: number }
  | { type: 'WS_STATUS'; status: WSConnectionState }
  | { type: 'BOARD_ACCESS_REVOKED'; boardId: string }
  | { type: 'BOARD_ROLE_CHANGED'; boardId: string; role: BoardRole; canComment: boolean }
  | { type: 'NOTIFICATION'; notification: Notification }
  | { type: 'AUTH_EXPIRED'; userId: string; pendingOutboxCount: number }
  | { type: 'AUTH_RESUMED'; userId: string }
  | { type: 'LOGOUT'; userId: string };

export interface LeaderCoordinatorOptions {
  userId: string;
  tabId?: string;
  heartbeatIntervalMs?: number;
  peerTimeoutMs?: number;
  onLeaderChange: (isLeader: boolean) => void;
  onMessage: (msg: LeaderMessage) => void;
  onActiveBoardsChange?: (boardIds: Set<string>) => void;
}

interface PeerState {
  boardIds: Set<string>;
  lastSeenMs: number;
}

/**
 * Multi-tab coordinator using Web Locks API (`kanban-leader-{userId}`) for single-leader
 * election and `BroadcastChannel("kanban-sync-{userId}")` for cross-tab sync coordination.
 * Gracefully degrades to single-tab leader mode when Web Locks or BroadcastChannel is unavailable.
 */
export class LeaderCoordinator {
  readonly userId: string;
  readonly tabId: string;
  private readonly heartbeatIntervalMs: number;
  private readonly peerTimeoutMs: number;
  private readonly onLeaderChange: (isLeader: boolean) => void;
  private readonly onMessage: (msg: LeaderMessage) => void;
  private readonly onActiveBoardsChange?: (boardIds: Set<string>) => void;

  private channel: BroadcastChannel | null = null;
  private isLeader = false;
  private started = false;
  private stopped = false;
  private releaseLock: (() => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;

  private readonly localBoards = new Set<string>();
  private readonly peers = new Map<string, PeerState>();
  private lastUnionKey = '';

  constructor(options: LeaderCoordinatorOptions) {
    this.userId = options.userId;
    this.tabId = options.tabId ?? crypto.randomUUID();
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 4_000;
    this.peerTimeoutMs = options.peerTimeoutMs ?? 15_000;
    this.onLeaderChange = options.onLeaderChange;
    this.onMessage = options.onMessage;
    this.onActiveBoardsChange = options.onActiveBoardsChange;
  }

  getIsLeader(): boolean {
    return this.isLeader;
  }

  start(): void {
    if (this.started || this.stopped) {
      return;
    }
    this.started = true;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`kanban-sync-${this.userId}`);
      this.channel.onmessage = (ev: MessageEvent<LeaderMessage>) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object' || msg.tabId === this.tabId) {
          return;
        }
        this.handleIncomingMessage(msg);
      };
    }

    this.acquireLeadership();
    this.sendHeartbeat();

    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat();
    }, this.heartbeatIntervalMs);

    this.pruneTimer = setInterval(() => {
      this.pruneStalePeers();
    }, this.heartbeatIntervalMs);

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('beforeunload', this.handleBeforeUnload);
    }
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;

    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('beforeunload', this.handleBeforeUnload);
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }

    this.broadcast({ type: 'TAB_CLOSED' });

    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }

    if (this.releaseLock) {
      const release = this.releaseLock;
      this.releaseLock = null;
      release();
    }

    if (this.isLeader) {
      this.isLeader = false;
      this.onLeaderChange(false);
    }
  }

  setLocalBoards(boardIds: Iterable<string>): void {
    this.localBoards.clear();
    for (const id of boardIds) {
      this.localBoards.add(id);
    }
    this.sendHeartbeat();
    this.emitUnionIfChanged();
  }

  getActiveBoardUnion(): Set<string> {
    const union = new Set<string>(this.localBoards);
    for (const peer of this.peers.values()) {
      for (const id of peer.boardIds) {
        union.add(id);
      }
    }
    return union;
  }

  broadcast(message: LeaderMessageInput): void {
    if (!this.channel || this.stopped) {
      return;
    }
    const envelope = { ...message, tabId: this.tabId } as LeaderMessage;
    try {
      this.channel.postMessage(envelope);
    } catch {
      // Ignore closed channel races during teardown.
    }
  }

  private handleBeforeUnload = (): void => {
    this.broadcast({ type: 'TAB_CLOSED' });
  };

  private sendHeartbeat(): void {
    this.broadcast({
      type: 'TAB_HEARTBEAT',
      boardIds: Array.from(this.localBoards),
      ts: Date.now(),
    });
  }

  private handleIncomingMessage(msg: LeaderMessage): void {
    if (msg.type === 'TAB_HEARTBEAT') {
      this.peers.set(msg.tabId, {
        boardIds: new Set(msg.boardIds),
        lastSeenMs: Date.now(),
      });
      this.emitUnionIfChanged();
    } else if (msg.type === 'TAB_CLOSED') {
      if (this.peers.delete(msg.tabId)) {
        this.emitUnionIfChanged();
      }
    }
    this.onMessage(msg);
  }

  private pruneStalePeers(): void {
    const cutoff = Date.now() - this.peerTimeoutMs;
    let changed = false;
    for (const [tabId, peer] of this.peers.entries()) {
      if (peer.lastSeenMs < cutoff) {
        this.peers.delete(tabId);
        changed = true;
      }
    }
    if (changed) {
      this.emitUnionIfChanged();
    }
  }

  private emitUnionIfChanged(): void {
    const union = this.getActiveBoardUnion();
    const key = Array.from(union).sort().join(',');
    if (key !== this.lastUnionKey) {
      this.lastUnionKey = key;
      this.onActiveBoardsChange?.(union);
    }
  }

  private acquireLeadership(): void {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks || typeof locks.request !== 'function') {
      // Graceful single-tab fallback when Web Locks API is unavailable.
      if (!this.stopped) {
        this.isLeader = true;
        this.onLeaderChange(true);
      }
      return;
    }

    const lockName = `kanban-leader-${this.userId}`;
    void locks
      .request(lockName, () => {
        if (this.stopped) {
          return Promise.resolve();
        }
        this.isLeader = true;
        this.onLeaderChange(true);
        return new Promise<void>((resolve) => {
          this.releaseLock = resolve;
        });
      })
      .catch(() => {
        // Ignore abort/teardown errors.
      });
  }
}
