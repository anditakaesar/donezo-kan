import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { MutableOpType, OpPayloadMap, OutboxOp } from '../types/sync';
import type { BoardViewState, SyncEngine, SyncEngineStatus } from './SyncEngine';

const EMPTY_BOARD_STATE: BoardViewState = {
  boardId: '',
  loading: false,
  revoked: false,
  error: null,
  snapshot: null,
  visibleBoard: null,
  pendingOps: [],
};

const NOOP_SUBSCRIBE = () => () => {};

/**
 * Subscribes to global SyncEngine status (leader role, WS connection, authState,
 * pending outbox count, notices, and live notifications).
 */
export function useSyncEngineStatus(engine: SyncEngine | null): SyncEngineStatus | null {
  return useSyncExternalStore(
    engine ? engine.subscribeStatus : NOOP_SUBSCRIBE,
    engine ? engine.getStatusSnapshot : () => null,
    engine ? engine.getStatusSnapshot : () => null,
  );
}

/**
 * Opens and subscribes to an offline-first Kanban board backed by SyncEngine + IndexedDB.
 * Returns the derived optimistic `visibleBoard`, pending outbox ops, and a typed `enqueueOp` helper.
 */
export function useBoardSync(engine: SyncEngine | null, boardId: string | null) {
  useEffect(() => {
    if (!engine || !boardId) {
      return;
    }
    void engine.openBoard(boardId);
    return () => {
      engine.closeBoard(boardId);
    };
  }, [engine, boardId]);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!engine || !boardId) {
        return () => {};
      }
      return engine.subscribeBoard(boardId, onStoreChange);
    },
    [engine, boardId],
  );

  const getSnapshot = useCallback((): BoardViewState => {
    if (!engine || !boardId) {
      return EMPTY_BOARD_STATE;
    }
    return engine.getBoardStateSnapshot(boardId);
  }, [engine, boardId]);

  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const enqueueOp = useCallback(
    async <T extends MutableOpType>(
      type: T,
      payload: OpPayloadMap[T],
    ): Promise<OutboxOp<T>> => {
      if (!engine || !boardId) {
        throw new Error('Cannot enqueue op without an active SyncEngine and boardId');
      }
      return engine.enqueueOp(boardId, type, payload);
    },
    [engine, boardId],
  );

  const refresh = useCallback(async () => {
    if (!engine || !boardId) {
      return;
    }
    await engine.catchUpEvents(boardId);
  }, [engine, boardId]);

  return {
    ...state,
    enqueueOp,
    refresh,
  };
}
