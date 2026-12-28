import { describe, expect, it } from 'vitest';
import {
  HLCClock,
  HLC_MAX_COUNTER,
  compareHLC,
  formatHLC,
  packHLC,
  parseHLC,
  unpackHLC,
  winsLWW,
} from './hlc';

describe('hlc', () => {
  it('packs and unpacks 64-bit HLC values accurately past Number.MAX_SAFE_INTEGER', () => {
    // 2026-12-27 timestamp in ms -> shifted left 16 bits exceeds 2^53 - 1 (~9e15)
    const wallMs = 1798385325123;
    const counter = 42193;
    const packed = packHLC({ wallMs, counter });

    expect(packed > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    // Verify JS Number would actually lose precision on the exact same packed value
    expect(BigInt(Number(packed)) === packed).toBe(false);

    const unpacked = unpackHLC(packed);
    expect(unpacked).toEqual({ wallMs, counter });
  });

  it('round-trips canonical string encoding with 5-digit padded counter', () => {
    const formatted = formatHLC({ wallMs: 1700000000000, counter: 7 });
    expect(formatted).toBe('1700000000000:00007');
    expect(parseHLC(formatted)).toEqual({ wallMs: 1700000000000, counter: 7 });
    expect(parseHLC('1700000000000:7')).toEqual({ wallMs: 1700000000000, counter: 7 });
  });

  it('rejects malformed or out-of-range HLC strings', () => {
    expect(() => parseHLC('')).toThrow();
    expect(() => parseHLC('1700000000000')).toThrow();
    expect(() => parseHLC('-5:0')).toThrow();
    expect(() => parseHLC('1700000000000:65536')).toThrow();
  });

  it('generates strictly monotonic ticks even when wall clock freezes or steps backward', () => {
    let now = 1_750_000_000_000;
    const clock = new HLCClock({ nowFn: () => now });

    const t1 = clock.tick();
    const t2 = clock.tick();
    now -= 5_000; // simulate NTP clock step backward
    const t3 = clock.tick();

    expect(t1).toEqual({ wallMs: 1_750_000_000_000, counter: 0 });
    expect(t2).toEqual({ wallMs: 1_750_000_000_000, counter: 1 });
    expect(t3).toEqual({ wallMs: 1_750_000_000_000, counter: 2 });
    expect(compareHLC(t1, t2)).toBe(-1);
    expect(compareHLC(t2, t3)).toBe(-1);

    now += 10_000;
    const t4 = clock.tick();
    expect(t4).toEqual({ wallMs: 1_750_000_005_000, counter: 0 });
  });

  it('rolls over wallMs when counter reaches 65535', () => {
    const clock = new HLCClock({
      initialHlc: { wallMs: 1_750_000_000_000, counter: HLC_MAX_COUNTER },
      nowFn: () => 1_750_000_000_000,
    });
    const next = clock.tick();
    expect(next).toEqual({ wallMs: 1_750_000_000_001, counter: 0 });
  });

  it('tracks server offset and advances past observed remote HLCs', () => {
    const clock = new HLCClock({ nowFn: () => 1_700_000_000_000 });
    // Server is 3 seconds ahead of client local clock
    clock.observe('1700000005000:00003', 1_700_000_003_000, 1_700_000_000_000);
    expect(clock.getServerOffsetMs()).toBe(3000);

    const next = clock.tick(1_700_000_000_000);
    expect(next).toEqual({ wallMs: 1_700_000_005_000, counter: 4 });
  });

  it('resolves LWW deterministically by (hlc, actorId)', () => {
    const h1 = '1750000000000:00001';
    const h2 = '1750000000000:00002';

    expect(winsLWW(h2, 'actor-a', h1, 'actor-z')).toBe(true);
    expect(winsLWW(h1, 'actor-z', h2, 'actor-a')).toBe(false);
    // Exact tie: higher lexicographical actorId wins; identical actorId loses (strict >)
    expect(winsLWW(h1, 'user-b:client-1', h1, 'user-a:client-9')).toBe(true);
    expect(winsLWW(h1, 'user-a:client-9', h1, 'user-b:client-1')).toBe(false);
    expect(winsLWW(h1, 'user-a:client-1', h1, 'user-a:client-1')).toBe(false);
  });
});
