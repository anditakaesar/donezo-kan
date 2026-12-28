import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { BoardSnapshot } from '../types/board';
import type { OutboxOp } from '../types/sync';
import { SyncIDB, deleteUserDatabase } from './idb';

function makeSnapshot(boardId: string, lastSeq: number, name = 'Board'): BoardSnapshot {
  return {
    boardId,
    name,
    lastSeq,
    minSeq: 0,
    serverTimeMs: 1_750_000_000_000,
    effectiveRole: 'owner',
    canComment: true,
    lists: [],
    cards: [],
    labels: [],
    cardLabels: [],
    cardAssignees: [],
    taskLists: [],
    tasks: [],
    comments: [],
    baseCustomFieldGroups: [],
    customFieldGroups: [],
    customFields: [],
    members: [],
  };
}

function makeOp(boardId: string, opId: string, title = 'List 1'): Omit<OutboxOp<'LIST_CREATED'>, 'seq'> {
  return {
    opId,
    boardId,
    clientId: 'client-1',
    actorUserId: 'user-1',
    type: 'LIST_CREATED',
    hlc: '1750000000000:00001',
    payload: {
      listId: 'list-1',
      title,
      position: 65536,
    },
    createdAtMs: 1_750_000_000_000,
    attempts: 0,
  };
}

describe('SyncIDB', () => {
  it('atomically commits synced op by updating snapshot and deleting outbox op in one tx', async () => {
    const userId = `u-commit-${crypto.randomUUID()}`;
    const boardId = 'board-1';
    const store = new SyncIDB(userId);

    try {
      await store.putBoardSnapshot(makeSnapshot(boardId, 5));
      const queued1 = await store.enqueueOutboxOp(makeOp(boardId, 'op-1', 'Alpha'));
      const queued2 = await store.enqueueOutboxOp(makeOp(boardId, 'op-2', 'Beta'));

      expect(queued1.seq).toBeDefined();
      expect(queued2.seq).toBeDefined();
      expect((queued2.seq ?? 0) > (queued1.seq ?? 0)).toBe(true);

      const updatedSnap = makeSnapshot(boardId, 6, 'Board v6');
      await store.commitSyncedOp(boardId, updatedSnap, 'op-1');

      const snapAfter = await store.getBoardSnapshot(boardId);
      const outboxAfter = await store.listOutboxOps(boardId);

      expect(snapAfter?.lastSeq).toBe(6);
      expect(snapAfter?.name).toBe('Board v6');
      expect(outboxAfter.map((o) => o.opId)).toEqual(['op-2']);
    } finally {
      await deleteUserDatabase(userId, store);
    }
  });

  it('replaces snapshot while preserving pending outbox ops on 410 Gone resync', async () => {
    const userId = `u-resync-${crypto.randomUUID()}`;
    const boardId = 'board-resync';
    const store = new SyncIDB(userId);

    try {
      await store.putBoardSnapshot(makeSnapshot(boardId, 10));
      await store.enqueueOutboxOp(makeOp(boardId, 'op-pending-1'));
      await store.enqueueOutboxOp(makeOp(boardId, 'op-pending-2'));

      const fresh = makeSnapshot(boardId, 250, 'Fresh After 410');
      fresh.minSeq = 200;
      await store.replaceSnapshotKeepOutbox(boardId, fresh);

      const snap = await store.getBoardSnapshot(boardId);
      const outbox = await store.listOutboxOps(boardId);

      expect(snap?.lastSeq).toBe(250);
      expect(snap?.minSeq).toBe(200);
      expect(outbox.map((o) => o.opId)).toEqual(['op-pending-1', 'op-pending-2']);
    } finally {
      await deleteUserDatabase(userId, store);
    }
  });

  it('isolates databases per userId and completely wipes one user on deleteUserDatabase', async () => {
    const userA = `u-a-${crypto.randomUUID()}`;
    const userB = `u-b-${crypto.randomUUID()}`;
    const storeA = new SyncIDB(userA);
    const storeB = new SyncIDB(userB);

    try {
      await storeA.putBoardSnapshot(makeSnapshot('board-shared', 12, 'User A View'));
      await storeA.enqueueOutboxOp(makeOp('board-shared', 'op-a-1'));

      await storeB.putBoardSnapshot(makeSnapshot('board-shared', 12, 'User B View'));
      await storeB.enqueueOutboxOp(makeOp('board-shared', 'op-b-1'));

      // Wipe User A on logout
      await deleteUserDatabase(userA, storeA);

      // Re-open User A: must be completely empty
      const reopenedA = new SyncIDB(userA);
      expect(await reopenedA.getBoardSnapshot('board-shared')).toBeUndefined();
      expect(await reopenedA.listOutboxOps()).toEqual([]);
      reopenedA.close();

      // User B must be untouched
      expect((await storeB.getBoardSnapshot('board-shared'))?.name).toBe('User B View');
      expect((await storeB.listOutboxOps()).map((o) => o.opId)).toEqual(['op-b-1']);
    } finally {
      await deleteUserDatabase(userA);
      await deleteUserDatabase(userB, storeB);
    }
  });

  it('prevents lastSeq regression in putBoardSnapshotIfNewer and commitSyncedOp', async () => {
    const userId = `u-mono-${crypto.randomUUID()}`;
    const boardId = 'board-mono';
    const store = new SyncIDB(userId);

    try {
      await store.putBoardSnapshot(makeSnapshot(boardId, 10, 'Board v10'));
      const staleWritten = await store.putBoardSnapshotIfNewer(makeSnapshot(boardId, 9, 'Stale v9'));
      expect(staleWritten).toBe(false);
      expect((await store.getBoardSnapshot(boardId))?.lastSeq).toBe(10);

      const newerWritten = await store.putBoardSnapshotIfNewer(makeSnapshot(boardId, 11, 'New v11'));
      expect(newerWritten).toBe(true);
      expect((await store.getBoardSnapshot(boardId))?.lastSeq).toBe(11);

      // commitSyncedOp deletes opId without regressing snapshot if IDB is already ahead
      await store.enqueueOutboxOp(makeOp(boardId, 'op-older-seq'));
      await store.commitSyncedOp(boardId, makeSnapshot(boardId, 10, 'Stale Commit'), 'op-older-seq');
      expect((await store.getBoardSnapshot(boardId))?.lastSeq).toBe(11);
      expect(await store.listOutboxOps(boardId)).toEqual([]);
    } finally {
      await deleteUserDatabase(userId, store);
    }
  });
});
