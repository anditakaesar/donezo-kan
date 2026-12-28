import { ApiClient, ApiError, HistoryExpiredApiError, defaultApiClient } from '../api/client';
import type { BoardRole, Notification } from '../types/auth';
import type { BoardSnapshot } from '../types/board';
import type {
  BoardEvent,
  MutableOpType,
  OpPayloadMap,
  OutboxOp,
  SyncNotice,
} from '../types/sync';
import type { ServerWSFrame, WSConnectionState } from '../types/ws';
import { HLCClock } from './hlc';
import { SyncIDB, deleteUserDatabase } from './idb';
import { LeaderCoordinator, type LeaderMessage } from './leader';
import { applyServerEvent, deriveVisibleBoard, entityKindForOpType, reconcileLostOp } from './reducer';
import { WSClient } from './wsClient';

export type SyncAuthState = 'authenticated' | 'reauth_required';

export interface BoardViewState {
  boardId: string;
  loading: boolean;
  revoked: boolean;
  error: string | null;
  snapshot: BoardSnapshot | null;
  visibleBoard: BoardSnapshot | null;
  pendingOps: OutboxOp[];
}

export interface SyncEngineStatus {
  userId: string;
  isLeader: boolean;
  wsStatus: WSConnectionState;
  authState: SyncAuthState;
  totalPendingOps: number;
  notices: SyncNotice[];
  liveNotifications: Notification[];
}

export interface SyncEngineOptions {
  userId: string;
  api?: ApiClient;
  idbFactory?: IDBFactory;
  wsUrl?: string;
  webSocketFactory?: (url: string) => WebSocket;
  enableWebSocket?: boolean;
  nowFn?: () => number;
  onAuthExpiredWithoutOutbox?: () => void;
  onBoardRevoked?: (boardId: string) => void;
  onNotification?: (notification: Notification) => void;
}

const MAX_NOTICES = 20;
const MAX_LIVE_NOTIFICATIONS = 50;
const HLC_WIRE_RE = /^\d+:\d+$/;

interface CatchUpResult {
  status: 'ok' | 'resynced' | 'transient_error' | 'unauthorized' | 'revoked';
  snapshot: BoardSnapshot | null;
}

function collectHLCValues(value: unknown, out: string[], depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 4) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectHLCValues(item, out, depth + 1);
    }
    return;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (typeof val === 'string') {
      if ((key.endsWith('Hlc') || key.endsWith('HLC') || key === 'hlc') && HLC_WIRE_RE.test(val)) {
        out.push(val);
      }
    } else if (val && typeof val === 'object') {
      collectHLCValues(val, out, depth + 1);
    }
  }
}

function extractTargetEntityId(op: OutboxOp): string | undefined {
  const p = op.payload as Record<string, unknown>;
  for (const key of [
    'fieldId',
    'groupId',
    'baseGroupId',
    'commentId',
    'taskId',
    'taskListId',
    'labelId',
    'cardId',
    'listId',
  ]) {
    if (typeof p[key] === 'string') {
      return p[key] as string;
    }
  }
  return undefined;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 429 || err.status >= 500;
  }
  // Network failures / TypeError from fetch are retryable offline errors.
  return true;
}

/**
 * High-level per-user offline-first Kanban sync controller.
 * Coordinates per-user IndexedDB (`kanban_sync_{userId}`), Web Locks leader election,
 * multiplexed `/ws`, single-flight FIFO outbox flushing, flicker-free atomic gap catch-up,
 * `410 Gone` snapshot resync, explicit logout wipe, and `401` pause-and-reauth safety.
 */
export class SyncEngine {
  readonly userId: string;
  private readonly api: ApiClient;
  private readonly idb: SyncIDB;
  private readonly clock: HLCClock;
  private readonly leader: LeaderCoordinator;
  private readonly wsClient: WSClient | null;
  private readonly enableWebSocket: boolean;
  private readonly nowFn: () => number;
  private readonly onAuthExpiredWithoutOutbox?: () => void;
  private readonly onBoardRevokedCb?: (boardId: string) => void;
  private readonly onNotificationCb?: (notification: Notification) => void;

  private clientIdPromise: Promise<string> | null = null;
  private started = false;
  private stopped = false;

  private isLeader = false;
  private wsStatus: WSConnectionState = 'disconnected';
  private authState: SyncAuthState = 'authenticated';
  private totalPendingOps = 0;
  private notices: SyncNotice[] = [];
  private liveNotifications: Notification[] = [];

  private readonly localOpenBoards = new Map<string, number>(); // boardId -> refCount
  private readonly boardStates = new Map<string, BoardViewState>();
  private readonly boardLocks = new Map<string, Promise<void>>();
  private readonly flushInFlight = new Map<string, Promise<void>>();
  private readonly flushQueuedAgain = new Set<string>();
  private readonly catchUpInFlight = new Map<string, Promise<CatchUpResult>>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly statusListeners = new Set<() => void>();
  private readonly boardListeners = new Map<string, Set<() => void>>();
  private cachedStatusSnapshot: SyncEngineStatus;

  constructor(options: SyncEngineOptions) {
    this.userId = options.userId;
    this.api = options.api ?? defaultApiClient;
    this.idb = new SyncIDB(options.userId, options.idbFactory);
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.clock = new HLCClock({ nowFn: this.nowFn });
    this.enableWebSocket = options.enableWebSocket ?? typeof WebSocket !== 'undefined';
    this.onAuthExpiredWithoutOutbox = options.onAuthExpiredWithoutOutbox;
    this.onBoardRevokedCb = options.onBoardRevoked;
    this.onNotificationCb = options.onNotification;

    this.cachedStatusSnapshot = this.buildStatusSnapshot();

    this.leader = new LeaderCoordinator({
      userId: options.userId,
      onLeaderChange: (leaderNow) => {
        void this.handleLeaderChange(leaderNow);
      },
      onMessage: (msg) => {
        void this.handlePeerMessage(msg);
      },
      onActiveBoardsChange: () => {
        void this.syncWSSubscriptions();
      },
    });

    this.wsClient = this.enableWebSocket
      ? new WSClient({
          url: options.wsUrl,
          webSocketFactory: options.webSocketFactory,
          onStatusChange: (status) => {
            this.wsStatus = status;
            this.leader.broadcast({ type: 'WS_STATUS', status });
            this.emitStatus();
          },
          onFrame: (frame) => {
            void this.handleWSFrame(frame);
          },
          onSessionRevoked: () => {
            void this.handleUnauthorized();
          },
        })
      : null;
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) {
      return;
    }
    this.started = true;

    const [savedHlc, savedOffset, pendingCount] = await Promise.all([
      this.idb.getMeta<string>('lastHlc'),
      this.idb.getMeta<number>('serverOffsetMs'),
      this.idb.countOutboxOps(),
    ]);
    if (savedHlc) {
      this.clock.observe(savedHlc);
    }
    if (typeof savedOffset === 'number' && Number.isFinite(savedOffset)) {
      this.clock.syncServerTime(this.nowFn() + savedOffset, this.nowFn());
    }
    this.totalPendingOps = pendingCount;
    this.emitStatus();

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('online', this.handleWindowOnline);
    }

    this.leader.start();
  }

  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;

    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('online', this.handleWindowOnline);
    }
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();

    this.wsClient?.stop();
    this.leader.stop();
    this.idb.close();
  }

  // --- Reactive Subscriptions (for React useSyncExternalStore) ---

  getStatusSnapshot = (): SyncEngineStatus => {
    return this.cachedStatusSnapshot;
  };

  subscribeStatus = (listener: () => void): (() => void) => {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  };

  getBoardStateSnapshot = (boardId: string): BoardViewState => {
    let state = this.boardStates.get(boardId);
    if (!state) {
      state = {
        boardId,
        loading: true,
        revoked: false,
        error: null,
        snapshot: null,
        visibleBoard: null,
        pendingOps: [],
      };
      this.boardStates.set(boardId, state);
    }
    return state;
  };

  subscribeBoard = (boardId: string, listener: () => void): (() => void) => {
    let set = this.boardListeners.get(boardId);
    if (!set) {
      set = new Set();
      this.boardListeners.set(boardId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.boardListeners.delete(boardId);
      }
    };
  };

  dismissNotice(noticeId: string): void {
    this.notices = this.notices.filter((n) => n.id !== noticeId);
    this.emitStatus();
  }

  // --- Board Lifecycle ---

  async openBoard(boardId: string): Promise<void> {
    if (this.stopped) {
      return;
    }
    const prevCount = this.localOpenBoards.get(boardId) ?? 0;
    this.localOpenBoards.set(boardId, prevCount + 1);
    this.leader.setLocalBoards(this.localOpenBoards.keys());

    // Reset any stale revoked flag when explicitly re-opening a board (e.g., after regaining access).
    const existingState = this.boardStates.get(boardId);
    if (existingState?.revoked) {
      this.setBoardState(boardId, {
        ...existingState,
        loading: true,
        revoked: false,
        error: null,
      });
    }

    // Immediately hydrate from IndexedDB for 0 ms offline-first paint.
    await this.reloadBoardFromIDB(boardId, true);
    await this.syncWSSubscriptions();

    const cached = this.boardStates.get(boardId)?.snapshot;
    if (!cached) {
      await this.fetchInitialSnapshot(boardId);
    } else if (this.authState === 'authenticated') {
      // Catch up missed events while tab was closed.
      void this.catchUpEvents(boardId);
    }

    if (this.isLeader && this.authState === 'authenticated') {
      void this.flushOutbox(boardId);
    }
  }

  closeBoard(boardId: string): void {
    const prevCount = this.localOpenBoards.get(boardId) ?? 0;
    if (prevCount <= 1) {
      this.localOpenBoards.delete(boardId);
    } else {
      this.localOpenBoards.set(boardId, prevCount - 1);
    }
    this.leader.setLocalBoards(this.localOpenBoards.keys());
    void this.syncWSSubscriptions();
  }

  // --- Optimistic Write Path ---

  async enqueueOp<T extends MutableOpType>(
    boardId: string,
    type: T,
    payload: OpPayloadMap[T],
  ): Promise<OutboxOp<T>> {
    if (this.stopped) {
      throw new Error('SyncEngine is stopped');
    }

    const clientId = await this.getClientId();
    const savedHlc = await this.idb.getMeta<string>('lastHlc');
    if (savedHlc && HLC_WIRE_RE.test(savedHlc)) {
      this.clock.observe(savedHlc);
    }
    const hlcStr = this.clock.tickString();
    await this.idb.setMeta('lastHlc', hlcStr);

    const queued = (await this.idb.enqueueOutboxOp({
      opId: crypto.randomUUID(),
      boardId,
      clientId,
      actorUserId: this.userId,
      type,
      hlc: hlcStr,
      payload,
      createdAtMs: this.nowFn(),
      attempts: 0,
    })) as OutboxOp<T>;

    await this.reloadBoardFromIDB(boardId, false);
    await this.refreshPendingCount();

    this.leader.broadcast({
      type: 'OUTBOX_ENQUEUED',
      boardId,
      opId: queued.opId,
      hlc: hlcStr,
    });

    if (this.isLeader && this.authState === 'authenticated') {
      void this.flushOutbox(boardId);
    }

    return queued;
  }

  // --- Single-Flight FIFO Outbox Flush (Leader-Only) ---

  async flushOutbox(boardId: string): Promise<void> {
    if (this.stopped || !this.isLeader || this.authState !== 'authenticated') {
      return;
    }

    const existing = this.flushInFlight.get(boardId);
    if (existing) {
      this.flushQueuedAgain.add(boardId);
      return existing;
    }

    const promise = this.runFlushLoop(boardId).finally(() => {
      this.flushInFlight.delete(boardId);
      if (this.flushQueuedAgain.delete(boardId)) {
        void this.flushOutbox(boardId);
      }
    });
    this.flushInFlight.set(boardId, promise);
    return promise;
  }

  async flushAllOutboxes(): Promise<void> {
    if (this.stopped || !this.isLeader || this.authState !== 'authenticated') {
      return;
    }
    const allOps = await this.idb.listOutboxOps();
    const boardIds = new Set(allOps.map((o) => o.boardId));
    await Promise.all(Array.from(boardIds, (id) => this.flushOutbox(id)));
  }

  private async runFlushLoop(boardId: string): Promise<void> {
    this.clearRetryTimer(boardId);

    while (!this.stopped && this.isLeader && this.authState === 'authenticated') {
      const pending = await this.idb.listOutboxOps(boardId);
      if (pending.length === 0) {
        break;
      }

      const op = pending[0];

      try {
        const resp = await this.api.applyBoardOp(boardId, {
          opId: op.opId,
          clientId: op.clientId,
          type: op.type,
          hlc: op.hlc,
          payload: op.payload,
        });
        if (this.stopped) {
          break;
        }

        this.clock.syncServerTime(resp.serverTimeMs);
        await this.idb.setMeta('serverOffsetMs', this.clock.getServerOffsetMs());

        if (resp.alreadyProcessed) {
          // Idempotent replay: ensure local snapshot has caught up before deleting outbox op.
          const cu = await this.catchUpEventsDetailed(boardId);
          if (this.stopped || cu.status === 'unauthorized' || cu.status === 'revoked') {
            break;
          }
          if (cu.status === 'transient_error') {
            await this.idb.incrementOutboxAttempt(op.opId);
            this.scheduleFlushRetry(boardId, op.attempts + 1);
            break;
          }
          await this.idb.removeOutboxOp(op.opId);
          const snap = await this.idb.getBoardSnapshot(boardId);
          await this.reloadBoardFromIDB(boardId, false);
          await this.refreshPendingCount();
          this.leader.broadcast({
            type: 'SYNC_COMMITTED',
            boardId,
            lastSeq: snap?.lastSeq ?? 0,
          });
          continue;
        }

        if (resp.won === true) {
          const events = resp.events ?? [];
          if (events.length > 0) {
            await this.observeRemoteHLCs(events);
          }
          let currentSnap: BoardSnapshot | null = (await this.idb.getBoardSnapshot(boardId)) ?? null;
          if (!currentSnap) {
            currentSnap = await this.fetchInitialSnapshot(boardId);
            if (!currentSnap) {
              if (this.authState !== 'authenticated' || this.boardStates.get(boardId)?.revoked) {
                break;
              }
              await this.idb.incrementOutboxAttempt(op.opId);
              this.scheduleFlushRetry(boardId, op.attempts + 1);
              break;
            }
          }

          if (currentSnap && events.length > 0) {
            const firstSeq = events[0].seq;
            // FLICKER-FREE COMMIT INVARIANT:
            // Never delete opId from outbox or skip past a sequence gap before serverState catches up!
            if (firstSeq > currentSnap.lastSeq + 1) {
              const cu = await this.catchUpEventsDetailed(boardId);
              if (this.stopped || cu.status === 'unauthorized' || cu.status === 'revoked') {
                break;
              }
              if (cu.status === 'transient_error') {
                await this.idb.incrementOutboxAttempt(op.opId);
                this.scheduleFlushRetry(boardId, op.attempts + 1);
                break;
              }
            }

            const commitResult = await this.withBoardLock(boardId, async () => {
              // Never fall back to stale in-memory currentSnap — if missing, the board was revoked.
              const latest = await this.idb.getBoardSnapshot(boardId);
              if (!latest) {
                return { status: 'revoked' as const, lastSeq: 0 };
              }
              if (latest.lastSeq < firstSeq - 1) {
                return { status: 'gap' as const, lastSeq: latest.lastSeq };
              }
              let nextSnap = latest;
              for (const ev of events) {
                nextSnap = applyServerEvent(nextSnap, ev);
              }
              nextSnap = { ...nextSnap, serverTimeMs: resp.serverTimeMs };
              await this.idb.commitSyncedOp(boardId, nextSnap, op.opId);
              return { status: 'committed' as const, lastSeq: nextSnap.lastSeq };
            });

            if (commitResult.status === 'revoked') {
              break;
            }
            if (commitResult.status === 'gap') {
              await this.idb.incrementOutboxAttempt(op.opId);
              this.scheduleFlushRetry(boardId, op.attempts + 1);
              break;
            }

            await this.reloadBoardFromIDB(boardId, false);
            await this.refreshPendingCount();
            this.leader.broadcast({
              type: 'SYNC_COMMITTED',
              boardId,
              lastSeq: commitResult.lastSeq,
            });
          } else {
            await this.idb.removeOutboxOp(op.opId);
            await this.reloadBoardFromIDB(boardId, false);
            await this.refreshPendingCount();
          }
          continue;
        }

        if (resp.won === false) {
          if (resp.currentEntity) {
            await this.observeRemoteHLCs(resp.currentEntity);
          }
          const latestSeq = await this.withBoardLock(boardId, async () => {
            const currentSnap = await this.idb.getBoardSnapshot(boardId);
            if (currentSnap) {
              const entityKind = entityKindForOpType(op.type);
              const fallbackId =
                resp.reason === 'ENTITY_DELETED' || resp.reason === 'ENTITY_ARCHIVED'
                  ? extractTargetEntityId(op)
                  : undefined;
              const reconciled = reconcileLostOp(
                currentSnap,
                resp.currentEntity ?? null,
                entityKind,
                fallbackId,
              );
              await this.idb.commitLostOp(boardId, reconciled, op.opId);
              return reconciled.lastSeq;
            }
            await this.idb.removeOutboxOp(op.opId);
            return 0;
          });

          if (
            resp.reason === 'ENTITY_DELETED' ||
            resp.reason === 'PARENT_DELETED' ||
            resp.reason === 'ENTITY_ARCHIVED'
          ) {
            this.pushNotice({
              boardId,
              level: 'info',
              code: resp.reason,
              message:
                resp.reason === 'PARENT_DELETED'
                  ? 'An offline edit was discarded because its parent list or card was deleted or archived.'
                  : resp.reason === 'ENTITY_ARCHIVED'
                    ? 'An offline edit was discarded because the card was archived.'
                    : 'An offline edit was discarded because the item was already deleted.',
            });
          }

          await this.reloadBoardFromIDB(boardId, false);
          await this.refreshPendingCount();
          this.leader.broadcast({
            type: 'SYNC_COMMITTED',
            boardId,
            lastSeq: latestSeq,
          });
          continue;
        }
      } catch (err) {
        if (this.stopped) {
          break;
        }
        if (err instanceof ApiError && err.status === 401) {
          await this.handleUnauthorized();
          break;
        }

        if (
          err instanceof ApiError &&
          (err.status === 403 || err.status === 400 || err.status === 422 || err.status === 404)
        ) {
          // Non-retryable error: drop the rejected op and inform the user clearly.
          await this.idb.removeOutboxOp(op.opId);
          await this.reloadBoardFromIDB(boardId, false);
          await this.refreshPendingCount();

          const message =
            err.status === 403
              ? 'Your board write access was revoked; queued offline change was discarded.'
              : err.status === 422 && err.code === 'CLOCK_TOO_STALE'
                ? 'An offline change was older than the 30-day retention window and was discarded.'
                : err.message || 'Queued offline change was rejected by the server.';

          this.pushNotice({
            boardId,
            level: err.status === 403 ? 'error' : 'warning',
            code: err.code,
            message,
          });

          const latest = await this.idb.getBoardSnapshot(boardId);
          this.leader.broadcast({
            type: 'SYNC_COMMITTED',
            boardId,
            lastSeq: latest?.lastSeq ?? 0,
          });
          continue;
        }

        if (isRetryableError(err)) {
          await this.idb.incrementOutboxAttempt(op.opId);
          this.scheduleFlushRetry(boardId, op.attempts + 1);
          break;
        }

        // Unexpected non-retryable error: stop loop without losing data.
        break;
      }
    }
  }

  private scheduleFlushRetry(boardId: string, attempts: number): void {
    this.clearRetryTimer(boardId);
    const delayMs = Math.min(1_000 * Math.pow(2, Math.min(attempts, 5)), 30_000);
    const timer = setTimeout(() => {
      this.retryTimers.delete(boardId);
      void this.flushOutbox(boardId);
    }, delayMs);
    this.retryTimers.set(boardId, timer);
  }

  private clearRetryTimer(boardId: string): void {
    const existing = this.retryTimers.get(boardId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.retryTimers.delete(boardId);
    }
  }

  // --- Catch-Up & 410 Gone Recovery ---

  async catchUpEvents(boardId: string): Promise<BoardSnapshot | null> {
    const res = await this.catchUpEventsDetailed(boardId);
    return res.snapshot;
  }

  private async catchUpEventsDetailed(boardId: string): Promise<CatchUpResult> {
    if (this.stopped || this.authState !== 'authenticated') {
      return {
        status: this.authState === 'reauth_required' ? 'unauthorized' : 'transient_error',
        snapshot: null,
      };
    }

    const existing = this.catchUpInFlight.get(boardId);
    if (existing) {
      return existing;
    }

    const promise = this.runCatchUpDetailed(boardId).finally(() => {
      this.catchUpInFlight.delete(boardId);
    });
    this.catchUpInFlight.set(boardId, promise);
    return promise;
  }

  private async runCatchUpDetailed(boardId: string): Promise<CatchUpResult> {
    const initialSnap = await this.idb.getBoardSnapshot(boardId);
    if (!initialSnap) {
      const fetched = await this.fetchInitialSnapshot(boardId);
      if (fetched) {
        return { status: 'resynced', snapshot: fetched };
      }
      if (this.authState !== 'authenticated') {
        return { status: 'unauthorized', snapshot: null };
      }
      if (this.boardStates.get(boardId)?.revoked) {
        return { status: 'revoked', snapshot: null };
      }
      return { status: 'transient_error', snapshot: null };
    }
    let snap: BoardSnapshot = initialSnap;

    try {
      let hasMore = true;
      while (hasMore && !this.stopped && this.authState === 'authenticated') {
        const page = await this.api.getBoardEvents(boardId, snap.lastSeq, 500);
        this.clock.syncServerTime(page.serverTimeMs);
        await this.idb.setMeta('serverOffsetMs', this.clock.getServerOffsetMs());
        if (page.events.length > 0) {
          await this.observeRemoteHLCs(page.events);
        }

        snap = await this.withBoardLock(boardId, async () => {
          const latest = (await this.idb.getBoardSnapshot(boardId)) ?? snap;
          let updated = latest;
          for (const ev of page.events) {
            updated = applyServerEvent(updated, ev);
          }
          updated = { ...updated, serverTimeMs: page.serverTimeMs };
          await this.idb.putBoardSnapshotIfNewer(updated);
          return (await this.idb.getBoardSnapshot(boardId)) ?? updated;
        });
        hasMore = page.hasMore;
      }

      await this.reloadBoardFromIDB(boardId, false);
      this.leader.broadcast({
        type: 'SYNC_COMMITTED',
        boardId,
        lastSeq: snap.lastSeq,
      });
      return { status: 'ok', snapshot: snap };
    } catch (err) {
      if (err instanceof HistoryExpiredApiError) {
        // 410 Gone recovery: fetch full snapshot, replace board_snapshots while keeping pending outbox,
        // and resume outbox flushing.
        const fresh = await this.api.getBoardSnapshot(boardId);
        this.clock.syncServerTime(fresh.serverTimeMs);
        await this.idb.setMeta('serverOffsetMs', this.clock.getServerOffsetMs());
        await this.observeRemoteHLCs(fresh);
        await this.withBoardLock(boardId, async () => {
          await this.idb.replaceSnapshotKeepOutbox(boardId, fresh);
        });
        await this.reloadBoardFromIDB(boardId, false);
        this.leader.broadcast({
          type: 'SYNC_COMMITTED',
          boardId,
          lastSeq: fresh.lastSeq,
        });
        this.pushNotice({
          boardId,
          level: 'info',
          code: 'SYNC_RESYNCED',
          message: 'Board was offline past history retention and has been resynced cleanly.',
        });
        if (this.isLeader) {
          void this.flushOutbox(boardId);
        }
        return { status: 'resynced', snapshot: fresh };
      }

      if (err instanceof ApiError && err.status === 401) {
        await this.handleUnauthorized();
        return { status: 'unauthorized', snapshot: null };
      }

      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        await this.handleBoardAccessRevoked(boardId);
        return { status: 'revoked', snapshot: null };
      }

      // Network/transient failure: keep cached snapshot usable offline, but signal failure to callers.
      return { status: 'transient_error', snapshot: snap };
    }
  }

  /**
   * Refreshes the cached board snapshot from GET /snapshot while keeping pending outbox ops
   * (e.g., after membership or board metadata changes in REST modals) without regressing lastSeq.
   */
  async refreshBoardSnapshot(boardId: string): Promise<BoardSnapshot | null> {
    if (this.stopped || this.authState !== 'authenticated') {
      return null;
    }
    return this.fetchInitialSnapshot(boardId, true);
  }

  private async fetchInitialSnapshot(
    boardId: string,
    monotonicMerge = false,
  ): Promise<BoardSnapshot | null> {
    try {
      const fresh = await this.api.getBoardSnapshot(boardId);
      this.clock.syncServerTime(fresh.serverTimeMs);
      await this.idb.setMeta('serverOffsetMs', this.clock.getServerOffsetMs());
      await this.observeRemoteHLCs(fresh);
      const stored = await this.withBoardLock(boardId, async () => {
        if (monotonicMerge) {
          return this.idb.mergeRefreshedSnapshotKeepOutbox(boardId, fresh);
        }
        await this.idb.replaceSnapshotKeepOutbox(boardId, fresh);
        return fresh;
      });
      await this.reloadBoardFromIDB(boardId, false, true);
      this.leader.broadcast({
        type: 'SYNC_COMMITTED',
        boardId,
        lastSeq: stored.lastSeq,
      });
      await this.syncWSSubscriptions();
      return stored;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await this.handleUnauthorized();
        return null;
      }
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        await this.handleBoardAccessRevoked(boardId);
        return null;
      }
      const prev = this.getBoardStateSnapshot(boardId);
      this.setBoardState(boardId, {
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load board',
      });
      return null;
    }
  }

  // --- Safe 401 Re-Auth & Explicit Logout Wipe ---

  private async handleUnauthorized(): Promise<void> {
    const pendingCount = await this.idb.countOutboxOps();
    this.totalPendingOps = pendingCount;

    if (pendingCount > 0) {
      // Preserve kanban_sync_{userId} while pausing all sync network activity.
      this.authState = 'reauth_required';
      this.wsClient?.stop();
      this.leader.broadcast({
        type: 'AUTH_EXPIRED',
        userId: this.userId,
        pendingOutboxCount: pendingCount,
      });
      this.emitStatus();
    } else {
      this.wsClient?.stop();
      this.leader.broadcast({
        type: 'AUTH_EXPIRED',
        userId: this.userId,
        pendingOutboxCount: 0,
      });
      this.onAuthExpiredWithoutOutbox?.();
    }
  }

  /**
   * Called after the user completes the re-authentication modal.
   * - If the same userId signed back in: resumes WS and outbox flushing with zero data loss.
   * - If a different userId signed in: wipes `kanban_sync_{previousUserId}` before returning.
   */
  async handleReauthSuccess(authenticatedUserId: string): Promise<'resumed' | 'wiped_different_user'> {
    if (authenticatedUserId === this.userId) {
      this.authState = 'authenticated';
      this.leader.broadcast({ type: 'AUTH_RESUMED', userId: this.userId });
      this.emitStatus();
      if (this.isLeader) {
        this.wsClient?.start();
        await this.syncWSSubscriptions();
        await this.flushAllOutboxes();
      }
      return 'resumed';
    }

    await this.discardPendingAndWipe();
    return 'wiped_different_user';
  }

  /**
   * Explicit logout or discard-and-logout: broadcasts LOGOUT to sibling tabs,
   * closes handles, and permanently deletes `kanban_sync_{userId}`.
   */
  async logoutAndWipe(): Promise<void> {
    this.leader.broadcast({ type: 'LOGOUT', userId: this.userId });
    this.stop();
    await deleteUserDatabase(this.userId, this.idb, undefined);
  }

  async discardPendingAndWipe(): Promise<void> {
    return this.logoutAndWipe();
  }

  // --- Leader / WS / Peer Event Handling ---

  private async handleLeaderChange(leaderNow: boolean): Promise<void> {
    if (this.stopped) {
      return;
    }
    this.isLeader = leaderNow;
    this.emitStatus();

    if (leaderNow && this.authState === 'authenticated') {
      this.wsClient?.start();
      await this.syncWSSubscriptions();
      await this.flushAllOutboxes();
    } else {
      this.wsClient?.stop();
    }
  }

  private async syncWSSubscriptions(): Promise<void> {
    if (!this.isLeader || !this.wsClient || this.stopped) {
      return;
    }
    const union = this.leader.getActiveBoardUnion();
    const desired = new Map<string, number | undefined>();
    for (const boardId of union) {
      const snap = await this.idb.getBoardSnapshot(boardId);
      desired.set(boardId, snap?.lastSeq);
    }
    this.wsClient.setDesiredBoards(desired);
  }

  private async handleWSFrame(frame: ServerWSFrame): Promise<void> {
    if (this.stopped) {
      return;
    }
    switch (frame.type) {
      case 'SUBSCRIBED': {
        const snap = await this.idb.getBoardSnapshot(frame.boardId);
        if (!snap || frame.lastSeq > snap.lastSeq) {
          await this.catchUpEvents(frame.boardId);
        }
        break;
      }

      case 'BOARD_EVENT': {
        await this.handleLiveBoardEvent(frame.boardId, frame.event);
        break;
      }

      case 'BOARD_ACCESS_REVOKED': {
        await this.handleBoardAccessRevoked(frame.boardId);
        this.leader.broadcast({ type: 'BOARD_ACCESS_REVOKED', boardId: frame.boardId });
        break;
      }

      case 'BOARD_ROLE_CHANGED': {
        await this.handleBoardRoleChanged(frame.boardId, frame.role, frame.canComment);
        this.leader.broadcast({
          type: 'BOARD_ROLE_CHANGED',
          boardId: frame.boardId,
          role: frame.role,
          canComment: frame.canComment,
        });
        break;
      }

      case 'NOTIFICATION': {
        this.recordLiveNotification(frame.notification);
        this.leader.broadcast({ type: 'NOTIFICATION', notification: frame.notification });
        break;
      }

      case 'ERROR': {
        if ((frame.code === 'FORBIDDEN_BOARD' || frame.code === 'FORBIDDEN') && frame.boardId) {
          await this.handleBoardAccessRevoked(frame.boardId);
        }
        break;
      }
    }
  }

  private async handleLiveBoardEvent(boardId: string, event: BoardEvent): Promise<void> {
    await this.observeRemoteHLCs(event);
    const action = await this.withBoardLock<'none' | 'fetch_initial' | 'catch_up' | number>(
      boardId,
      async () => {
        const snap = await this.idb.getBoardSnapshot(boardId);
        if (!snap) {
          return 'fetch_initial';
        }
        if (event.seq <= snap.lastSeq) {
          return 'none';
        }
        if (event.seq > snap.lastSeq + 1) {
          return 'catch_up';
        }
        const next = applyServerEvent(snap, event);
        const written = await this.idb.putBoardSnapshotIfNewer(next);
        return written ? next.lastSeq : 'none';
      },
    );

    if (action === 'fetch_initial') {
      await this.fetchInitialSnapshot(boardId);
      return;
    }
    if (action === 'catch_up') {
      await this.catchUpEvents(boardId);
      return;
    }
    if (typeof action === 'number') {
      await this.reloadBoardFromIDB(boardId, false);
      this.leader.broadcast({
        type: 'SYNC_COMMITTED',
        boardId,
        lastSeq: action,
      });
    }
  }

  private async handleBoardAccessRevoked(boardId: string): Promise<void> {
    await this.withBoardLock(boardId, async () => {
      await this.idb.clearBoardLocalData(boardId);
    });
    await this.refreshPendingCount();
    this.setBoardState(boardId, {
      boardId,
      loading: false,
      revoked: true,
      error: 'Your access to this board was revoked.',
      snapshot: null,
      visibleBoard: null,
      pendingOps: [],
    });
    this.pushNotice({
      boardId,
      level: 'error',
      code: 'BOARD_ACCESS_REVOKED',
      message: 'Your access to this board was revoked.',
    });
    this.onBoardRevokedCb?.(boardId);
  }

  private async handleBoardRoleChanged(
    boardId: string,
    role: BoardRole,
    canComment: boolean,
  ): Promise<void> {
    await this.withBoardLock(boardId, async () => {
      const snap = await this.idb.getBoardSnapshot(boardId);
      if (snap) {
        const updated: BoardSnapshot = {
          ...snap,
          effectiveRole: role,
          canComment,
        };
        await this.idb.putBoardSnapshotIfNewer(updated);
      }
    });
    await this.reloadBoardFromIDB(boardId, false);
    this.pushNotice({
      boardId,
      level: 'info',
      code: 'BOARD_ROLE_CHANGED',
      message: `Your board role changed to ${role}.`,
    });
  }

  private async handlePeerMessage(msg: LeaderMessage): Promise<void> {
    if (this.stopped) {
      return;
    }
    switch (msg.type) {
      case 'OUTBOX_ENQUEUED': {
        if (msg.hlc && HLC_WIRE_RE.test(msg.hlc)) {
          this.clock.observe(msg.hlc);
        }
        await this.reloadBoardFromIDB(msg.boardId, false);
        await this.refreshPendingCount();
        if (this.isLeader && this.authState === 'authenticated') {
          void this.flushOutbox(msg.boardId);
        }
        break;
      }

      case 'SYNC_COMMITTED': {
        await this.reloadBoardFromIDB(msg.boardId, false);
        await this.refreshPendingCount();
        break;
      }

      case 'WS_STATUS': {
        if (!this.isLeader) {
          this.wsStatus = msg.status;
          this.emitStatus();
        }
        break;
      }

      case 'BOARD_ACCESS_REVOKED': {
        this.setBoardState(msg.boardId, {
          boardId: msg.boardId,
          loading: false,
          revoked: true,
          error: 'Your access to this board was revoked.',
          snapshot: null,
          visibleBoard: null,
          pendingOps: [],
        });
        this.onBoardRevokedCb?.(msg.boardId);
        break;
      }

      case 'BOARD_ROLE_CHANGED': {
        await this.reloadBoardFromIDB(msg.boardId, false);
        break;
      }

      case 'NOTIFICATION': {
        this.recordLiveNotification(msg.notification);
        break;
      }

      case 'AUTH_EXPIRED': {
        if (msg.pendingOutboxCount > 0) {
          this.authState = 'reauth_required';
          this.totalPendingOps = msg.pendingOutboxCount;
          this.emitStatus();
        } else {
          this.onAuthExpiredWithoutOutbox?.();
        }
        break;
      }

      case 'AUTH_RESUMED': {
        if (msg.userId === this.userId) {
          this.authState = 'authenticated';
          this.emitStatus();
          if (this.isLeader) {
            this.wsClient?.start();
            await this.syncWSSubscriptions();
            await this.flushAllOutboxes();
          }
        }
        break;
      }

      case 'LOGOUT': {
        if (msg.userId === this.userId) {
          this.stop();
          this.onAuthExpiredWithoutOutbox?.();
        }
        break;
      }
    }
  }

  private handleWindowOnline = (): void => {
    if (this.isLeader && this.authState === 'authenticated') {
      void this.flushAllOutboxes();
    }
  };

  // --- Internal Helpers ---

  private async observeRemoteHLCs(source: unknown): Promise<void> {
    const values: string[] = [];
    collectHLCValues(source, values);
    if (values.length === 0) {
      return;
    }
    const before = this.clock.getLastString();
    for (const hlcStr of values) {
      try {
        this.clock.observe(hlcStr);
      } catch {
        // Ignore malformed HLC wire strings from unexpected fields.
      }
    }
    const after = this.clock.getLastString();
    if (after !== before) {
      await this.idb.setMeta('lastHlc', after);
    }
  }

  private getClientId(): Promise<string> {
    if (!this.clientIdPromise) {
      this.clientIdPromise = this.idb.getOrCreateClientId();
    }
    return this.clientIdPromise;
  }

  private withBoardLock<T>(boardId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.boardLocks.get(boardId) ?? Promise.resolve();
    const result = prev.then(fn, fn);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.boardLocks.set(boardId, tail);
    void tail.finally(() => {
      if (this.boardLocks.get(boardId) === tail) {
        this.boardLocks.delete(boardId);
      }
    });
    return result;
  }

  private async reloadBoardFromIDB(
    boardId: string,
    keepLoadingIfMissing: boolean,
    clearRevoked = false,
  ): Promise<void> {
    const [snapshot, pendingOps] = await Promise.all([
      this.idb.getBoardSnapshot(boardId),
      this.idb.listOutboxOps(boardId),
    ]);
    const prev = this.boardStates.get(boardId);
    const visibleBoard = snapshot ? deriveVisibleBoard(snapshot, pendingOps) : null;

    this.setBoardState(boardId, {
      boardId,
      loading: snapshot ? false : keepLoadingIfMissing,
      revoked: clearRevoked ? false : (prev?.revoked ?? false),
      error: snapshot ? null : (prev?.error ?? null),
      snapshot: snapshot ?? null,
      visibleBoard,
      pendingOps,
    });
  }

  private async refreshPendingCount(): Promise<void> {
    this.totalPendingOps = await this.idb.countOutboxOps();
    this.emitStatus();
  }

  private setBoardState(boardId: string, next: BoardViewState): void {
    this.boardStates.set(boardId, next);
    const listeners = this.boardListeners.get(boardId);
    if (listeners) {
      for (const fn of listeners) {
        fn();
      }
    }
  }

  private pushNotice(input: Omit<SyncNotice, 'id' | 'createdAtMs'>): void {
    const notice: SyncNotice = {
      ...input,
      id: crypto.randomUUID(),
      createdAtMs: this.nowFn(),
    };
    this.notices = [notice, ...this.notices].slice(0, MAX_NOTICES);
    this.emitStatus();
  }

  private recordLiveNotification(notification: Notification): void {
    if (this.liveNotifications.some((n) => n.id === notification.id)) {
      return;
    }
    this.liveNotifications = [notification, ...this.liveNotifications].slice(
      0,
      MAX_LIVE_NOTIFICATIONS,
    );
    this.emitStatus();
    this.onNotificationCb?.(notification);
  }

  private buildStatusSnapshot(): SyncEngineStatus {
    return {
      userId: this.userId,
      isLeader: this.isLeader,
      wsStatus: this.wsStatus,
      authState: this.authState,
      totalPendingOps: this.totalPendingOps,
      notices: this.notices,
      liveNotifications: this.liveNotifications,
    };
  }

  private emitStatus(): void {
    this.cachedStatusSnapshot = this.buildStatusSnapshot();
    for (const fn of this.statusListeners) {
      fn();
    }
  }
}
