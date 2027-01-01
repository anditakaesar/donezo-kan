import type { BoardSnapshot } from '../types/board';
import type { OutboxOp } from '../types/sync';

const DB_PREFIX = 'kanban_sync_';
const DB_VERSION = 1;

export const STORE_META = 'meta';
export const STORE_BOARD_SNAPSHOTS = 'board_snapshots';
export const STORE_OUTBOX = 'outbox';

interface MetaRecord<T = unknown> {
  key: string;
  value: T;
}

export function userDatabaseName(userId: string): string {
  return `${DB_PREFIX}${userId}`;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction error'));
  });
}

function normalizeSnapshot(snapshot: BoardSnapshot): BoardSnapshot {
  const listsNeedNormalize = snapshot.lists.some(
    (l) => typeof l.isDone !== 'boolean' || !l.isDoneHlc || l.isDoneActorId === undefined,
  );
  if (
    !listsNeedNormalize &&
    Array.isArray(snapshot.baseCustomFieldGroups) &&
    Array.isArray(snapshot.customFieldGroups) &&
    Array.isArray(snapshot.customFields)
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    lists: listsNeedNormalize
      ? snapshot.lists.map((l) => ({
          ...l,
          isDone: Boolean(l.isDone),
          isDoneHlc: l.isDoneHlc ?? l.titleHlc,
          isDoneActorId: l.isDoneActorId ?? l.titleActorId,
        }))
      : snapshot.lists,
    baseCustomFieldGroups: snapshot.baseCustomFieldGroups ?? [],
    customFieldGroups: snapshot.customFieldGroups ?? [],
    customFields: snapshot.customFields ?? [],
  };
}

function generateUUID(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Native IndexedDB persistence layer scoped strictly to one authenticated user:
 * database name `kanban_sync_{userId}`.
 */
export class SyncIDB {
  readonly userId: string;
  readonly dbName: string;
  private readonly idbFactory: IDBFactory;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private dbHandle: IDBDatabase | null = null;
  private closed = false;

  constructor(userId: string, idbFactory: IDBFactory = globalThis.indexedDB) {
    if (!userId) {
      throw new Error('SyncIDB requires a non-empty userId');
    }
    this.userId = userId;
    this.dbName = userDatabaseName(userId);
    this.idbFactory = idbFactory;
  }

  private open(): Promise<IDBDatabase> {
    if (this.closed) {
      return Promise.reject(new Error(`SyncIDB(${this.dbName}) is closed`));
    }
    if (this.dbPromise) {
      return this.dbPromise;
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = this.idbFactory.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_BOARD_SNAPSHOTS)) {
          db.createObjectStore(STORE_BOARD_SNAPSHOTS, { keyPath: 'boardId' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const outbox = db.createObjectStore(STORE_OUTBOX, {
            keyPath: 'seq',
            autoIncrement: true,
          });
          outbox.createIndex('by_boardId', 'boardId', { unique: false });
          outbox.createIndex('by_opId', 'opId', { unique: true });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (this.dbHandle === db) {
            this.dbHandle = null;
          }
          this.dbPromise = null;
        };
        this.dbHandle = db;
        resolve(db);
      };
      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error(`Failed to open IndexedDB ${this.dbName}`));
      };
    });

    return this.dbPromise;
  }

  close(): void {
    this.closed = true;
    if (this.dbHandle) {
      this.dbHandle.close();
      this.dbHandle = null;
    }
    this.dbPromise = null;
  }

  // --- Meta store ---

  async getMeta<T>(key: string): Promise<T | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_META, 'readonly');
    const rec = (await requestToPromise(tx.objectStore(STORE_META).get(key))) as
      | MetaRecord<T>
      | undefined;
    return rec?.value;
  }

  async setMeta<T>(key: string, value: T): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key, value } satisfies MetaRecord<T>);
    await txDone(tx);
  }

  async getOrCreateClientId(): Promise<string> {
    const existing = await this.getMeta<string>('clientId');
    if (existing) {
      return existing;
    }
    const clientId = generateUUID();
    await this.setMeta('clientId', clientId);
    return clientId;
  }

  // --- Board snapshots ---

  async getBoardSnapshot(boardId: string): Promise<BoardSnapshot | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readonly');
    const raw = (await requestToPromise(tx.objectStore(STORE_BOARD_SNAPSHOTS).get(boardId))) as
      | BoardSnapshot
      | undefined;
    return raw ? normalizeSnapshot(raw) : undefined;
  }

  async putBoardSnapshot(snapshot: BoardSnapshot): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_BOARD_SNAPSHOTS).put(normalizeSnapshot(snapshot));
    await txDone(tx);
  }

  /**
   * Monotonically writes `snapshot` inside a single readwrite transaction ONLY if no
   * newer snapshot (`existing.lastSeq > snapshot.lastSeq`) is already stored.
   * Returns true if written, false if skipped because IDB is already ahead.
   */
  async putBoardSnapshotIfNewer(snapshot: BoardSnapshot): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readwrite');
    const store = tx.objectStore(STORE_BOARD_SNAPSHOTS);
    const existing = (await requestToPromise(store.get(snapshot.boardId))) as
      | BoardSnapshot
      | undefined;
    if (existing && existing.lastSeq > snapshot.lastSeq) {
      await txDone(tx);
      return false;
    }
    store.put(normalizeSnapshot(snapshot));
    await txDone(tx);
    return true;
  }

  async listBoardSnapshots(): Promise<BoardSnapshot[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readonly');
    const all = (await requestToPromise(tx.objectStore(STORE_BOARD_SNAPSHOTS).getAll())) as BoardSnapshot[];
    return all.map(normalizeSnapshot);
  }

  // --- Outbox ---

  async enqueueOutboxOp(op: Omit<OutboxOp, 'seq'>): Promise<OutboxOp> {
    const db = await this.open();
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    const seq = (await requestToPromise(store.add(op))) as number;
    await txDone(tx);
    return { ...op, seq };
  }

  async listOutboxOps(boardId?: string): Promise<OutboxOp[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const store = tx.objectStore(STORE_OUTBOX);
    const items = (
      boardId
        ? await requestToPromise(store.index('by_boardId').getAll(boardId))
        : await requestToPromise(store.getAll())
    ) as OutboxOp[];
    // Ensure strict FIFO order by auto-increment seq.
    return items.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }

  async countOutboxOps(boardId?: string): Promise<number> {
    const db = await this.open();
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const store = tx.objectStore(STORE_OUTBOX);
    if (boardId) {
      return requestToPromise(store.index('by_boardId').count(boardId));
    }
    return requestToPromise(store.count());
  }

  async incrementOutboxAttempt(opId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    const existing = (await requestToPromise(store.index('by_opId').get(opId))) as
      | OutboxOp
      | undefined;
    if (existing && existing.seq !== undefined) {
      store.put({ ...existing, attempts: existing.attempts + 1 });
    }
    await txDone(tx);
  }

  async removeOutboxOp(opId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    const key = (await requestToPromise(store.index('by_opId').getKey(opId))) as
      | IDBValidKey
      | undefined;
    if (key !== undefined) {
      store.delete(key);
    }
    await txDone(tx);
  }

  // --- Atomic Sync Transactions ---

  /**
   * Atomically updates `board_snapshots` AND deletes `opId` from `outbox` inside a single
   * readwrite transaction. Prevents the flicker-on-gap-catchup bug where an op is removed
   * before `serverState` has caught up past `event.seq`.
   */
  async commitSyncedOp(
    boardId: string,
    updatedSnapshot: BoardSnapshot,
    opId: string,
  ): Promise<void> {
    if (updatedSnapshot.boardId !== boardId) {
      throw new Error(
        `Snapshot boardId (${updatedSnapshot.boardId}) does not match target (${boardId})`,
      );
    }
    const db = await this.open();
    const tx = db.transaction([STORE_BOARD_SNAPSHOTS, STORE_OUTBOX], 'readwrite');
    const snapStore = tx.objectStore(STORE_BOARD_SNAPSHOTS);
    const existing = (await requestToPromise(snapStore.get(boardId))) as
      | BoardSnapshot
      | undefined;
    if (!existing || updatedSnapshot.lastSeq >= existing.lastSeq) {
      snapStore.put(updatedSnapshot);
    }
    const outboxStore = tx.objectStore(STORE_OUTBOX);
    const key = (await requestToPromise(outboxStore.index('by_opId').getKey(opId))) as
      | IDBValidKey
      | undefined;
    if (key !== undefined) {
      outboxStore.delete(key);
    }
    await txDone(tx);
  }

  /**
   * Atomically reconciles a losing op (`won: false`) by snapping `board_snapshots` to the
   * authoritative server entity AND deleting `opId` from `outbox` in one readwrite tx.
   */
  async commitLostOp(
    boardId: string,
    updatedSnapshot: BoardSnapshot,
    opId: string,
  ): Promise<void> {
    return this.commitSyncedOp(boardId, updatedSnapshot, opId);
  }

  /**
   * Replaces `board_snapshots` after a 410 Gone snapshot resync while preserving all pending
   * `outbox` operations so offline edits can replay against the fresh snapshot.
   */
  async replaceSnapshotKeepOutbox(boardId: string, freshSnapshot: BoardSnapshot): Promise<void> {
    if (freshSnapshot.boardId !== boardId) {
      throw new Error(
        `Snapshot boardId (${freshSnapshot.boardId}) does not match target (${boardId})`,
      );
    }
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_BOARD_SNAPSHOTS).put(normalizeSnapshot(freshSnapshot));
    await txDone(tx);
  }

  /**
   * Monotonically refreshes a cached snapshot while preserving pending outbox operations.
   * If IndexedDB already holds a newer `lastSeq` (e.g. a concurrent `commitSyncedOp` finished
   * while `GET /snapshot` was in flight), preserves the newer entity state & sequence while
   * refreshing board-level metadata (`name`, `members`, `effectiveRole`, `canComment`, `serverTimeMs`).
   */
  async mergeRefreshedSnapshotKeepOutbox(
    boardId: string,
    freshSnapshot: BoardSnapshot,
  ): Promise<BoardSnapshot> {
    if (freshSnapshot.boardId !== boardId) {
      throw new Error(
        `Snapshot boardId (${freshSnapshot.boardId}) does not match target (${boardId})`,
      );
    }
    const normalizedFresh = normalizeSnapshot(freshSnapshot);
    const db = await this.open();
    const tx = db.transaction(STORE_BOARD_SNAPSHOTS, 'readwrite');
    const store = tx.objectStore(STORE_BOARD_SNAPSHOTS);
    const existingRaw = (await requestToPromise(store.get(boardId))) as BoardSnapshot | undefined;
    let stored: BoardSnapshot = normalizedFresh;
    if (existingRaw && existingRaw.lastSeq > normalizedFresh.lastSeq) {
      const existing = normalizeSnapshot(existingRaw);
      stored = {
        ...existing,
        name: normalizedFresh.name,
        members: normalizedFresh.members,
        effectiveRole: normalizedFresh.effectiveRole,
        canComment: normalizedFresh.canComment,
        serverTimeMs: Math.max(existing.serverTimeMs, normalizedFresh.serverTimeMs),
      };
    }
    store.put(stored);
    await txDone(tx);
    return stored;
  }

  /**
   * Atomically clears both the cached snapshot and all queued outbox ops for a board
   * (e.g., on BOARD_ACCESS_REVOKED).
   */
  async clearBoardLocalData(boardId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STORE_BOARD_SNAPSHOTS, STORE_OUTBOX], 'readwrite');
    tx.objectStore(STORE_BOARD_SNAPSHOTS).delete(boardId);
    const outboxStore = tx.objectStore(STORE_OUTBOX);
    const keys = (await requestToPromise(outboxStore.index('by_boardId').getAllKeys(boardId))) as
      | IDBValidKey[]
      | undefined;
    if (keys) {
      for (const k of keys) {
        outboxStore.delete(k);
      }
    }
    await txDone(tx);
  }
}

/**
 * Cleanly closes an optional open SyncIDB handle and deletes `kanban_sync_{userId}`
 * from IndexedDB (used on explicit logout, different-user login, or discard-and-logout).
 */
export function deleteUserDatabase(
  userId: string,
  openInstance?: SyncIDB | null,
  idbFactory: IDBFactory = globalThis.indexedDB,
): Promise<void> {
  if (openInstance) {
    openInstance.close();
  }
  const dbName = userDatabaseName(userId);
  return new Promise<void>((resolve, reject) => {
    const req = idbFactory.deleteDatabase(dbName);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error(`Failed to delete IndexedDB ${dbName}`));
    req.onblocked = () => {
      // If another handle is still closing asynchronously, wait for onsuccess/onerror.
    };
  });
}
