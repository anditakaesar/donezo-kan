export interface HLC {
  wallMs: number;
  counter: number;
}

export const HLC_COUNTER_BITS = 16n;
export const HLC_COUNTER_MASK = 0xffffn;
export const HLC_MAX_COUNTER = 0xffff;
export const HLC_MAX_WALL_MS = Number((1n << 47n) - 1n);

const HLC_PATTERN = /^(\d+):(\d+)$/;

/**
 * Formats an HLC into its canonical wire string "<wallMs>:<05d-counter>".
 * Matches server/internal/hlc.HLC.String().
 */
export function formatHLC(h: HLC): string {
  if (!Number.isInteger(h.wallMs) || h.wallMs < 0 || h.wallMs > HLC_MAX_WALL_MS) {
    throw new RangeError(`Invalid HLC wallMs: ${h.wallMs}`);
  }
  if (!Number.isInteger(h.counter) || h.counter < 0 || h.counter > HLC_MAX_COUNTER) {
    throw new RangeError(`Invalid HLC counter: ${h.counter}`);
  }
  return `${h.wallMs}:${String(h.counter).padStart(5, '0')}`;
}

/**
 * Parses a canonical "<wallMs>:<counter>" wire string into an HLC struct.
 */
export function parseHLC(raw: string): HLC {
  const match = HLC_PATTERN.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid HLC string: "${raw}"`);
  }
  const wallBig = BigInt(match[1]);
  const counterBig = BigInt(match[2]);
  if (wallBig < 0n || wallBig > BigInt(HLC_MAX_WALL_MS)) {
    throw new RangeError(`HLC wallMs out of range: ${match[1]}`);
  }
  if (counterBig < 0n || counterBig > HLC_COUNTER_MASK) {
    throw new RangeError(`HLC counter out of range: ${match[2]}`);
  }
  return {
    wallMs: Number(wallBig),
    counter: Number(counterBig),
  };
}

/**
 * Packs an HLC into a signed 64-bit integer represented as BigInt:
 * (BigInt(wallMs) << 16n) | BigInt(counter).
 * Avoids IEEE-754 53-bit float precision loss in JavaScript.
 */
export function packHLC(h: HLC | string): bigint {
  const parsed = typeof h === 'string' ? parseHLC(h) : h;
  if (!Number.isInteger(parsed.wallMs) || parsed.wallMs < 0 || parsed.wallMs > HLC_MAX_WALL_MS) {
    throw new RangeError(`Invalid HLC wallMs: ${parsed.wallMs}`);
  }
  if (!Number.isInteger(parsed.counter) || parsed.counter < 0 || parsed.counter > HLC_MAX_COUNTER) {
    throw new RangeError(`Invalid HLC counter: ${parsed.counter}`);
  }
  return (BigInt(parsed.wallMs) << HLC_COUNTER_BITS) | BigInt(parsed.counter);
}

/**
 * Unpacks a BigInt packed 64-bit HLC back into { wallMs, counter }.
 */
export function unpackHLC(packed: bigint): HLC {
  if (packed < 0n) {
    throw new RangeError(`Packed HLC cannot be negative: ${packed}`);
  }
  const wallBig = packed >> HLC_COUNTER_BITS;
  const counterBig = packed & HLC_COUNTER_MASK;
  if (wallBig > BigInt(HLC_MAX_WALL_MS)) {
    throw new RangeError(`Packed HLC wallMs exceeds 47-bit signed limit: ${wallBig}`);
  }
  return {
    wallMs: Number(wallBig),
    counter: Number(counterBig),
  };
}

/**
 * Compares two HLCs using exact 64-bit BigInt ordering.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
export function compareHLC(a: HLC | string, b: HLC | string): -1 | 0 | 1 {
  const pa = packHLC(a);
  const pb = packHLC(b);
  if (pa < pb) return -1;
  if (pa > pb) return 1;
  return 0;
}

/**
 * Deterministic LWW tie-breaker matching server/internal/hlc.Wins:
 * incoming wins iff incomingHLC > storedHLC, or equal HLC and incomingActorId > storedActorId
 * (lexicographical ASCII codepoint comparison).
 */
export function winsLWW(
  incomingHlc: HLC | string,
  incomingActorId: string,
  storedHlc: HLC | string,
  storedActorId: string,
): boolean {
  const cmp = compareHLC(incomingHlc, storedHlc);
  if (cmp !== 0) {
    return cmp > 0;
  }
  return incomingActorId > storedActorId;
}

/**
 * Monotonic client Hybrid Logical Clock with server-offset tracking.
 */
export class HLCClock {
  private last: HLC;
  private serverOffsetMs: number;
  private readonly nowFn: () => number;

  constructor(options?: {
    initialHlc?: HLC | string | null;
    serverOffsetMs?: number;
    nowFn?: () => number;
  }) {
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.serverOffsetMs = options?.serverOffsetMs ?? 0;
    if (options?.initialHlc) {
      this.last =
        typeof options.initialHlc === 'string'
          ? parseHLC(options.initialHlc)
          : { ...options.initialHlc };
    } else {
      this.last = { wallMs: 0, counter: 0 };
    }
  }

  getLast(): HLC {
    return { ...this.last };
  }

  getLastString(): string {
    return formatHLC(this.last);
  }

  getServerOffsetMs(): number {
    return this.serverOffsetMs;
  }

  /**
   * Adjusts the estimated clock offset from an authoritative server timestamp.
   */
  syncServerTime(serverTimeMs: number, localNowMs: number = this.nowFn()): void {
    if (Number.isFinite(serverTimeMs) && serverTimeMs > 0) {
      this.serverOffsetMs = Math.round(serverTimeMs - localNowMs);
    }
  }

  /**
   * Generates the next strictly monotonic HLC for a local client operation.
   */
  tick(localNowMs: number = this.nowFn()): HLC {
    const adjustedNow = Math.max(0, Math.floor(localNowMs + this.serverOffsetMs));
    if (adjustedNow > this.last.wallMs) {
      this.last = { wallMs: adjustedNow, counter: 0 };
    } else if (this.last.counter < HLC_MAX_COUNTER) {
      this.last = { wallMs: this.last.wallMs, counter: this.last.counter + 1 };
    } else {
      this.last = { wallMs: this.last.wallMs + 1, counter: 0 };
    }
    return { ...this.last };
  }

  tickString(localNowMs?: number): string {
    return formatHLC(this.tick(localNowMs));
  }

  /**
   * Advances local clock state after observing a remote/server HLC (and optional serverTimeMs),
   * ensuring subsequent ticks are strictly greater than observed remote timestamps.
   */
  observe(remoteHlc: HLC | string, serverTimeMs?: number, localNowMs: number = this.nowFn()): void {
    if (serverTimeMs !== undefined) {
      this.syncServerTime(serverTimeMs, localNowMs);
    }
    const remote = typeof remoteHlc === 'string' ? parseHLC(remoteHlc) : remoteHlc;
    if (compareHLC(remote, this.last) > 0) {
      this.last = { ...remote };
    }
  }
}
