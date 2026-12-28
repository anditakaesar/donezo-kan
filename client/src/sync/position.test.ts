import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GAP,
  computeInsertPosition,
  needsRebalance,
  positionAtBottom,
  positionAtTop,
  positionBetween,
  sortByPosition,
} from './position';

describe('position', () => {
  it('computes top, bottom, and midpoint fractional positions', () => {
    expect(positionAtTop(undefined)).toBe(DEFAULT_GAP);
    expect(positionAtTop(DEFAULT_GAP)).toBe(DEFAULT_GAP / 2);
    expect(positionAtBottom(undefined)).toBe(DEFAULT_GAP);
    expect(positionAtBottom(DEFAULT_GAP * 2)).toBe(DEFAULT_GAP * 3);
    expect(positionBetween(DEFAULT_GAP, DEFAULT_GAP * 2)).toBe(DEFAULT_GAP * 1.5);
  });

  it('computes insert positions across empty, start, middle, and end indices', () => {
    expect(computeInsertPosition([], 0)).toBe(DEFAULT_GAP);

    const siblings = [
      { id: 'a', position: DEFAULT_GAP },
      { id: 'b', position: DEFAULT_GAP * 2 },
      { id: 'c', position: DEFAULT_GAP * 3 },
    ];

    expect(computeInsertPosition(siblings, 0)).toBe(DEFAULT_GAP / 2);
    expect(computeInsertPosition(siblings, 1)).toBe(DEFAULT_GAP * 1.5);
    expect(computeInsertPosition(siblings, 2)).toBe(DEFAULT_GAP * 2.5);
    expect(computeInsertPosition(siblings, 3)).toBe(DEFAULT_GAP * 4);
  });

  it('sorts deterministically by position ASC, then id ASC on tie', () => {
    const items = [
      { id: 'c-uuid', position: 65536 },
      { id: 'a-uuid', position: 65536 },
      { id: 'b-uuid', position: 32768 },
    ];
    expect(sortByPosition(items).map((x) => x.id)).toEqual(['b-uuid', 'a-uuid', 'c-uuid']);
  });

  it('detects when adjacent gaps shrink below rebalance threshold', () => {
    expect(
      needsRebalance([
        { id: '1', position: 65536 },
        { id: '2', position: 131072 },
      ]),
    ).toBe(false);

    expect(
      needsRebalance([
        { id: '1', position: 65536 },
        { id: '2', position: 65536.00005 },
      ]),
    ).toBe(true);

    expect(needsRebalance([{ id: '1', position: 0.00005 }])).toBe(true);
  });
});
