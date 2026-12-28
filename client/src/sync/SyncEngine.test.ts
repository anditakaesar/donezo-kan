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
        position: 65536,
        placementHlc: '1798372800000:00001',
        placementActorId: 'u:c',
        titleHlc: '1798372800000:00001',
        titleActorId: 'u:c',
        colorHlc: '1798372800000:00001',
        colorActorId: 'u:c',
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
});
