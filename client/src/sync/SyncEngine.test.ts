import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, HistoryExpiredApiError } from '../api/client';
import type { BoardSnapshot } from '../types/board';
import type { BoardEvent, EventsPage, OpRequest, OpResponse } from '../types/sync';
import { SyncIDB, deleteUserDatabase } from './idb';
import { SyncEngine } from './SyncEngine';

const BOARD_ID = '00000000-0000-4000-8000-000000000101';
const ISO = '2026-12-27T12:00:00.000Z';

function makeSnapshot(lastSeq: number, minSeq = 0): BoardSnapshot {
  return {
    boardId: BOARD_ID,
    name: 'Eng Board',
    lastSeq,
    minSeq,
    serverTimeMs: 1798372800000,
    effectiveRole: 'owner',
    canComment: true,
    lists: [
      {
        id: 'list-1',
        boardId: BOARD_ID,
        title: 'Todo',
        isDone: false,
        position: 65536,
        placementHlc: '1798372800000:00001',
        placementActorId: 'u:c',
        titleHlc: '1798372800000:00001',
        titleActorId: 'u:c',
        colorHlc: '1798372800000:00001',
        colorActorId: 'u:c',
        isDoneHlc: '1798372800000:00001',
        isDoneActorId: 'u:c',
        createdAt: ISO,
        updatedAt: ISO,
      },
    ],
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

describe('SyncEngine', () => {
  it('catches up gap events BEFORE deleting outbox op (flicker-free commit invariant)', async () => {
    const userId = `u-gap-${crypto.randomUUID()}`;
    const observedCardCounts: number[] = [];

    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));
    vi.spyOn(api, 'applyBoardOp').mockImplementation(async (_boardId, op: OpRequest) => {
      // Simulate server having seq=2 from another user, so our op commits at seq=3 (gap!)
      const cardEv: BoardEvent = {
        boardId: BOARD_ID,
        seq: 3,
        type: 'CARD_CREATED',
        payload: {
          card: {
            id: (op.payload as { cardId: string }).cardId,
            boardId: BOARD_ID,
            listId: 'list-1',
            title: 'My Offline Card',
            isDueCompleted: false,
            position: 65536,
            placementHlc: op.hlc,
            placementActorId: `${userId}:${op.clientId}`,
            titleHlc: op.hlc,
            titleActorId: `${userId}:${op.clientId}`,
            descriptionHlc: op.hlc,
            descriptionActorId: `${userId}:${op.clientId}`,
            dueDateHlc: op.hlc,
            dueDateActorId: `${userId}:${op.clientId}`,
            createdAt: ISO,
            updatedAt: ISO,
          },
        },
        actorUserId: userId,
        clientId: op.clientId,
        createdAt: ISO,
      };
      return {
        won: true,
        events: [cardEv],
        serverTimeMs: 1798372805000,
      } satisfies OpResponse;
    });
    vi.spyOn(api, 'getBoardEvents').mockImplementation(async (_boardId, sinceSeq) => {
      if (sinceSeq === 1) {
        return {
          events: [
            {
              boardId: BOARD_ID,
              seq: 2,
              type: 'LIST_UPDATED',
              payload: {
                list: { ...makeSnapshot(1).lists[0], title: 'Todo (Remote)' },
              },
              clientId: 'other-client',
              createdAt: ISO,
            },
          ],
          hasMore: false,
          lastSeq: 3,
          serverTimeMs: 1798372805000,
        } satisfies EventsPage;
      }
      return { events: [], hasMore: false, lastSeq: 3, serverTimeMs: 1798372805000 };
    });

    const engine = new SyncEngine({
      userId,
      api,
      enableWebSocket: false,
    });

    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);

      engine.subscribeBoard(BOARD_ID, () => {
        const visible = engine.getBoardStateSnapshot(BOARD_ID).visibleBoard;
        if (visible) {
          observedCardCounts.push(visible.cards.length);
        }
      });

      await engine.enqueueOp(BOARD_ID, 'CARD_CREATED', {
        cardId: 'card-no-flicker',
        listId: 'list-1',
        title: 'My Offline Card',
        position: 65536,
      });
      await engine.flushOutbox(BOARD_ID);

      const finalState = engine.getBoardStateSnapshot(BOARD_ID);
      expect(finalState.snapshot?.lastSeq).toBe(3);
      expect(finalState.snapshot?.lists[0].title).toBe('Todo (Remote)');
      expect(finalState.visibleBoard?.cards.map((c) => c.id)).toEqual(['card-no-flicker']);
      expect(finalState.pendingOps).toHaveLength(0);
      // Card must NEVER vanish (count must stay >= 1 throughout gap catchup + atomic commit)
      expect(observedCardCounts.length).toBeGreaterThan(0);
      expect(observedCardCounts.every((count) => count === 1)).toBe(true);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('recovers from 410 Gone by replacing snapshot while preserving and replaying outbox', async () => {
    const userId = `u-410-${crypto.randomUUID()}`;
    const api = new ApiClient();

    // Seed old cached snapshot at lastSeq=5 and 1 queued offline op in IDB before starting engine
    const preStore = new SyncIDB(userId);
    await preStore.putBoardSnapshot(makeSnapshot(5, 0));
    await preStore.enqueueOutboxOp({
      opId: 'op-offline-replay',
      boardId: BOARD_ID,
      clientId: 'client-old',
      actorUserId: userId,
      type: 'CARD_CREATED',
      hlc: '1798372801000:00001',
      payload: { cardId: 'card-after-410', listId: 'list-1', title: 'Survived 410', position: 65536 },
      createdAtMs: 1798372801000,
      attempts: 0,
    });
    preStore.close();

    vi.spyOn(api, 'getBoardEvents').mockRejectedValue(
      new HistoryExpiredApiError(100, 120, 'History expired'),
    );
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(120, 100));
    const applySpy = vi.spyOn(api, 'applyBoardOp').mockResolvedValue({
      won: true,
      serverTimeMs: 1798372810000,
      events: [
        {
          boardId: BOARD_ID,
          seq: 121,
          type: 'CARD_CREATED',
          payload: {
            card: {
              id: 'card-after-410',
              boardId: BOARD_ID,
              listId: 'list-1',
              title: 'Survived 410',
              isDueCompleted: false,
              position: 65536,
              placementHlc: '1798372801000:00001',
              placementActorId: `${userId}:client-old`,
              titleHlc: '1798372801000:00001',
              titleActorId: `${userId}:client-old`,
              descriptionHlc: '1798372801000:00001',
              descriptionActorId: `${userId}:client-old`,
              dueDateHlc: '1798372801000:00001',
              dueDateActorId: `${userId}:client-old`,
              createdAt: ISO,
              updatedAt: ISO,
            },
          },
          actorUserId: userId,
          clientId: 'client-old',
          createdAt: ISO,
        },
      ],
    });

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.catchUpEvents(BOARD_ID);
      await engine.flushOutbox(BOARD_ID);

      expect(applySpy).toHaveBeenCalledTimes(1);
      const st = engine.getBoardStateSnapshot(BOARD_ID);
      expect(st.snapshot?.lastSeq).toBe(121);
      expect(st.snapshot?.cards.map((c) => c.id)).toEqual(['card-after-410']);
      expect(st.pendingOps).toHaveLength(0);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('drops non-retryable 403 op and emits a user-visible notice', async () => {
    const userId = `u-403-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));
    vi.spyOn(api, 'applyBoardOp').mockRejectedValue(
      new ApiError(403, 'FORBIDDEN_BOARD_WRITE', 'Write revoked'),
    );

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', { listId: 'list-1', title: 'Denied' });
      await engine.flushOutbox(BOARD_ID);

      expect(engine.getBoardStateSnapshot(BOARD_ID).pendingOps).toHaveLength(0);
      expect(engine.getStatusSnapshot().notices[0]?.code).toBe('FORBIDDEN_BOARD_WRITE');
      expect(engine.getStatusSnapshot().notices[0]?.message).toContain('write access was revoked');
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('pauses with reauth_required on 401 when outbox is non-empty, preserving data for same-user re-login and wiping on different user', async () => {
    const userId = `u-401-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));

    let reject401 = true;
    vi.spyOn(api, 'applyBoardOp').mockImplementation(async (_boardId, op: OpRequest) => {
      if (reject401) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Session expired');
      }
      return {
        won: true,
        serverTimeMs: 1798372820000,
        events: [
          {
            boardId: BOARD_ID,
            seq: 2,
            type: 'LIST_UPDATED',
            payload: {
              list: { ...makeSnapshot(1).lists[0], title: 'Saved After Reauth' },
            },
            actorUserId: userId,
            clientId: op.clientId,
            createdAt: ISO,
          },
        ],
      };
    });

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', {
        listId: 'list-1',
        title: 'Saved After Reauth',
      });
      await engine.flushOutbox(BOARD_ID);

      // Must pause in reauth_required and KEEP the pending op intact!
      expect(engine.getStatusSnapshot().authState).toBe('reauth_required');
      expect(engine.getBoardStateSnapshot(BOARD_ID).pendingOps).toHaveLength(1);

      // Same user re-authenticates -> resumes and flushes without data loss
      reject401 = false;
      const outcome = await engine.handleReauthSuccess(userId);
      expect(outcome).toBe('resumed');
      expect(engine.getStatusSnapshot().authState).toBe('authenticated');
      expect(engine.getBoardStateSnapshot(BOARD_ID).pendingOps).toHaveLength(0);
      expect(engine.getBoardStateSnapshot(BOARD_ID).snapshot?.lists[0].title).toBe(
        'Saved After Reauth',
      );

      // Different user re-authenticates -> wipes previous user's IndexedDB completely
      const outcomeOther = await engine.handleReauthSuccess('different-user-id');
      expect(outcomeOther).toBe('wiped_different_user');

      const verifyStore = new SyncIDB(userId);
      expect(await verifyStore.getBoardSnapshot(BOARD_ID)).toBeUndefined();
      expect(await verifyStore.listOutboxOps()).toEqual([]);
      verifyStore.close();
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('refreshes board members via refreshBoardSnapshot while preserving pending outbox ops', async () => {
    const userId = `u-members-${crypto.randomUUID()}`;
    const api = new ApiClient();
    const initial = makeSnapshot(5);
    const updated = {
      ...makeSnapshot(5),
      members: [
        { userId: 'm-1', name: 'New Member', email: 'new@example.com', role: 'editor' as const },
      ],
    };

    const getSnapSpy = vi
      .spyOn(api, 'getBoardSnapshot')
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(updated);
    vi.spyOn(api, 'applyBoardOp').mockRejectedValue(new TypeError('offline'));

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', { listId: 'list-1', title: 'Offline Edit' });

      await engine.refreshBoardSnapshot(BOARD_ID);

      expect(getSnapSpy).toHaveBeenCalledTimes(2);
      const st = engine.getBoardStateSnapshot(BOARD_ID);
      expect(st.snapshot?.members.map((m) => m.userId)).toEqual(['m-1']);
      expect(st.visibleBoard?.lists[0].title).toBe('Offline Edit');
      expect(st.pendingOps).toHaveLength(1);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('clears revoked flag when re-opening a board after regaining access', async () => {
    const userId = `u-reopen-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot')
      .mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN_BOARD_READ', 'Revoked'))
      .mockResolvedValueOnce(makeSnapshot(2));

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      expect(engine.getBoardStateSnapshot(BOARD_ID).revoked).toBe(true);

      await engine.openBoard(BOARD_ID);
      expect(engine.getBoardStateSnapshot(BOARD_ID).revoked).toBe(false);
      expect(engine.getBoardStateSnapshot(BOARD_ID).visibleBoard?.lastSeq).toBe(2);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('does NOT skip missed remote events when gap catch-up fails transiently during flushOutbox (B1)', async () => {
    const userId = `u-b1-gap-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));
    vi.spyOn(api, 'applyBoardOp').mockResolvedValue({
      won: true,
      serverTimeMs: 1798372805000,
      events: [
        {
          boardId: BOARD_ID,
          seq: 4, // Gap: missing seq 2..3
          type: 'LIST_UPDATED',
          payload: {
            list: { ...makeSnapshot(1).lists[0], title: 'Local Edit' },
          },
          actorUserId: userId,
          clientId: 'c1',
          createdAt: ISO,
        },
      ],
    });
    vi.spyOn(api, 'getBoardEvents').mockRejectedValue(new TypeError('network down'));

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', { listId: 'list-1', title: 'Local Edit' });
      await engine.flushOutbox(BOARD_ID);

      // Snapshot must remain at lastSeq=1 (never jump over missing 2..3) and op must remain queued!
      const st = engine.getBoardStateSnapshot(BOARD_ID);
      expect(st.snapshot?.lastSeq).toBe(1);
      expect(st.pendingOps).toHaveLength(1);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('does NOT resurrect a revoked board in IndexedDB if gap catch-up hits 403 (B1)', async () => {
    const userId = `u-b1-revoke-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));
    vi.spyOn(api, 'applyBoardOp').mockResolvedValue({
      won: true,
      serverTimeMs: 1798372805000,
      events: [
        {
          boardId: BOARD_ID,
          seq: 3,
          type: 'LIST_UPDATED',
          payload: { list: { ...makeSnapshot(1).lists[0], title: 'Race Edit' } },
          actorUserId: userId,
          clientId: 'c1',
          createdAt: ISO,
        },
      ],
    });
    vi.spyOn(api, 'getBoardEvents').mockRejectedValue(
      new ApiError(403, 'FORBIDDEN_BOARD_READ', 'Revoked'),
    );

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', { listId: 'list-1', title: 'Race Edit' });
      await engine.flushOutbox(BOARD_ID);

      expect(engine.getBoardStateSnapshot(BOARD_ID).revoked).toBe(true);
      const verifyStore = new SyncIDB(userId);
      expect(await verifyStore.getBoardSnapshot(BOARD_ID)).toBeUndefined();
      expect(await verifyStore.listOutboxOps(BOARD_ID)).toEqual([]);
      verifyStore.close();
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('resumes paused leader tab when a peer broadcasts AUTH_RESUMED after follower re-auth (B2)', async () => {
    const userId = `u-b2-reauth-${crypto.randomUUID()}`;
    const api = new ApiClient();
    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(makeSnapshot(1));

    let reject401 = true;
    vi.spyOn(api, 'applyBoardOp').mockImplementation(async (_boardId, op: OpRequest) => {
      if (reject401) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Expired');
      }
      return {
        won: true,
        serverTimeMs: 1798372820000,
        events: [
          {
            boardId: BOARD_ID,
            seq: 2,
            type: 'LIST_UPDATED',
            payload: { list: { ...makeSnapshot(1).lists[0], title: 'Flushed Via Peer Reauth' } },
            actorUserId: userId,
            clientId: op.clientId,
            createdAt: ISO,
          },
        ],
      };
    });

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', {
        listId: 'list-1',
        title: 'Flushed Via Peer Reauth',
      });
      await engine.flushOutbox(BOARD_ID);
      expect(engine.getStatusSnapshot().authState).toBe('reauth_required');
      expect(engine.getBoardStateSnapshot(BOARD_ID).pendingOps).toHaveLength(1);

      // Simulate follower tab broadcasting AUTH_RESUMED after re-authenticating the same user.
      reject401 = false;
      await (
        engine as unknown as { handlePeerMessage: (msg: unknown) => Promise<void> }
      ).handlePeerMessage({
        type: 'AUTH_RESUMED',
        tabId: 'follower-tab',
        userId,
      });

      expect(engine.getStatusSnapshot().authState).toBe('authenticated');
      expect(engine.getBoardStateSnapshot(BOARD_ID).pendingOps).toHaveLength(0);
      expect(engine.getBoardStateSnapshot(BOARD_ID).snapshot?.lists[0].title).toBe(
        'Flushed Via Peer Reauth',
      );
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('observes remote HLCs from snapshots so subsequent local writes are causally greater (B4)', async () => {
    const userId = `u-b4-hlc-${crypto.randomUUID()}`;
    const api = new ApiClient();
    const baseMs = 1798372800000;
    const aheadSnap = makeSnapshot(2);
    aheadSnap.serverTimeMs = baseMs;
    // Simulate a remote peer +4000ms ahead within server skew tolerance.
    aheadSnap.lists[0].titleHlc = `${baseMs + 4000}:00005`;

    vi.spyOn(api, 'getBoardSnapshot').mockResolvedValue(aheadSnap);
    vi.spyOn(api, 'applyBoardOp').mockRejectedValue(new TypeError('offline'));

    const engine = new SyncEngine({
      userId,
      api,
      enableWebSocket: false,
      nowFn: () => baseMs,
    });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);

      const queued = await engine.enqueueOp(BOARD_ID, 'LIST_UPDATED', {
        listId: 'list-1',
        title: 'Causal Update',
      });
      expect(queued.hlc).toBe(`${baseMs + 4000}:00006`);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });

  it('does NOT roll back newer lastSeq when a stale refreshBoardSnapshot completes (B5)', async () => {
    const userId = `u-b5-snap-${crypto.randomUUID()}`;
    const api = new ApiClient();
    const snap6 = makeSnapshot(6);
    snap6.lists[0].title = 'Committed At Seq 6';
    const staleSnap5 = makeSnapshot(5);
    staleSnap5.lists[0].title = 'Old At Seq 5';
    staleSnap5.members = [
      { userId: 'm-new', name: 'Fresh Member', email: 'fresh@example.com', role: 'editor' },
    ];

    vi.spyOn(api, 'getBoardSnapshot')
      .mockResolvedValueOnce(snap6)
      .mockResolvedValueOnce(staleSnap5);

    const engine = new SyncEngine({ userId, api, enableWebSocket: false });
    try {
      await engine.start();
      await engine.openBoard(BOARD_ID);
      expect(engine.getBoardStateSnapshot(BOARD_ID).snapshot?.lastSeq).toBe(6);

      await engine.refreshBoardSnapshot(BOARD_ID);

      const st = engine.getBoardStateSnapshot(BOARD_ID);
      expect(st.snapshot?.lastSeq).toBe(6);
      expect(st.snapshot?.lists[0].title).toBe('Committed At Seq 6');
      expect(st.snapshot?.members.map((m) => m.userId)).toEqual(['m-new']);
    } finally {
      engine.stop();
      await deleteUserDatabase(userId);
    }
  });
});
