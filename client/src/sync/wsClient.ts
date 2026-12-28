import type { ClientWSFrame, ServerWSFrame, WSConnectionState } from '../types/ws';

export const WS_CLOSE_SESSION_REVOKED = 4001;

export interface WSClientOptions {
  url?: string;
  webSocketFactory?: (url: string) => WebSocket;
  initialReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  onStatusChange: (status: WSConnectionState) => void;
  onFrame: (frame: ServerWSFrame) => void;
  onSessionRevoked: () => void;
}

function defaultWebSocketUrl(): string {
  if (typeof window === 'undefined' || !window.location) {
    return 'ws://127.0.0.1:8080/ws';
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

/**
 * Leader-only multiplexed WebSocket client for `GET /ws`.
 * Maintains the union of active boards across all open tabs with exponential backoff
 * reconnection and immediate session-revocation handling on close code 4001.
 */
export class WSClient {
  private readonly url: string;
  private readonly webSocketFactory: (url: string) => WebSocket;
  private readonly initialReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly onStatusChange: (status: WSConnectionState) => void;
  private readonly onFrame: (frame: ServerWSFrame) => void;
  private readonly onSessionRevoked: () => void;

  private ws: WebSocket | null = null;
  private active = false;
  private authExpired = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private status: WSConnectionState = 'disconnected';

  private desiredBoards = new Map<string, number | undefined>();
  private subscribedBoards = new Set<string>();

  constructor(options: WSClientOptions) {
    this.url = options.url ?? defaultWebSocketUrl();
    this.webSocketFactory = options.webSocketFactory ?? ((u) => new WebSocket(u));
    this.initialReconnectDelayMs = options.initialReconnectDelayMs ?? 500;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 15_000;
    this.onStatusChange = options.onStatusChange;
    this.onFrame = options.onFrame;
    this.onSessionRevoked = options.onSessionRevoked;
  }

  getStatus(): WSConnectionState {
    return this.status;
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.authExpired = false;
    this.reconnectAttempt = 0;

    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('online', this.handleOnline);
      globalThis.addEventListener('offline', this.handleOffline);
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('offline');
      return;
    }
    this.connect();
  }

  stop(): void {
    this.active = false;
    this.clearReconnectTimer();

    if (typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('online', this.handleOnline);
      globalThis.removeEventListener('offline', this.handleOffline);
    }

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, 'client_stop');
      } catch {
        // Ignore close errors.
      }
    }
    this.subscribedBoards.clear();
    this.setStatus('disconnected');
  }

  /**
   * Synchronizes subscribed boards to match the union of active boards across tabs.
   */
  setDesiredBoards(boards: Map<string, number | undefined>): void {
    this.desiredBoards = new Map(boards);
    if (!this.ws || this.ws.readyState !== 1 /* OPEN */) {
      return;
    }

    for (const existing of Array.from(this.subscribedBoards)) {
      if (!this.desiredBoards.has(existing)) {
        this.send({ type: 'UNSUBSCRIBE_BOARD', boardId: existing });
        this.subscribedBoards.delete(existing);
      }
    }

    for (const [boardId, sinceSeq] of this.desiredBoards.entries()) {
      if (!this.subscribedBoards.has(boardId)) {
        this.send({
          type: 'SUBSCRIBE_BOARD',
          boardId,
          ...(sinceSeq !== undefined ? { sinceSeq } : {}),
        });
        this.subscribedBoards.add(boardId);
      }
    }
  }

  private setStatus(next: WSConnectionState): void {
    if (this.status !== next) {
      this.status = next;
      this.onStatusChange(next);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private handleOnline = (): void => {
    if (!this.active || this.authExpired) {
      return;
    }
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    if (!this.ws || this.ws.readyState > 1) {
      this.connect();
    }
  };

  private handleOffline = (): void => {
    this.clearReconnectTimer();
    this.setStatus('offline');
    if (this.ws) {
      try {
        this.ws.close(1000, 'offline');
      } catch {
        // Ignore.
      }
    }
  };

  private connect(): void {
    if (!this.active || this.authExpired) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('offline');
      return;
    }
    if (typeof WebSocket === 'undefined' && this.webSocketFactory === undefined) {
      return;
    }

    this.clearReconnectTimer();
    this.setStatus('connecting');
    this.subscribedBoards.clear();

    let sock: WebSocket;
    try {
      sock = this.webSocketFactory(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws = sock;

    sock.onopen = () => {
      if (this.ws !== sock || !this.active) {
        return;
      }
      this.reconnectAttempt = 0;
      this.setStatus('connected');
      for (const [boardId, sinceSeq] of this.desiredBoards.entries()) {
        this.send({
          type: 'SUBSCRIBE_BOARD',
          boardId,
          ...(sinceSeq !== undefined ? { sinceSeq } : {}),
        });
        this.subscribedBoards.add(boardId);
      }
    };

    sock.onmessage = (ev: MessageEvent) => {
      if (this.ws !== sock || typeof ev.data !== 'string') {
        return;
      }
      try {
        const frame = JSON.parse(ev.data) as ServerWSFrame;
        if (frame && typeof frame.type === 'string') {
          this.onFrame(frame);
        }
      } catch {
        // Ignore malformed frames.
      }
    };

    sock.onerror = () => {
      // Close event handles reconnect scheduling.
    };

    sock.onclose = (ev: CloseEvent) => {
      if (this.ws === sock) {
        this.ws = null;
      }
      this.subscribedBoards.clear();

      if (!this.active) {
        return;
      }

      if (ev.code === WS_CLOSE_SESSION_REVOKED) {
        this.authExpired = true;
        this.setStatus('auth_expired');
        this.onSessionRevoked();
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.setStatus('offline');
        return;
      }

      this.setStatus('disconnected');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (!this.active || this.authExpired) {
      return;
    }
    this.clearReconnectTimer();
    const expDelay = Math.min(
      this.initialReconnectDelayMs * Math.pow(2, this.reconnectAttempt),
      this.maxReconnectDelayMs,
    );
    const jitter = Math.floor(Math.random() * Math.min(250, expDelay * 0.2));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, expDelay + jitter);
  }

  private send(frame: ClientWSFrame): void {
    if (!this.ws || this.ws.readyState !== 1) {
      return;
    }
    try {
      this.ws.send(JSON.stringify(frame));
    } catch {
      // Ignore send races during socket teardown.
    }
  }
}
