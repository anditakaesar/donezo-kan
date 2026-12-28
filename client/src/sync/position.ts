export const DEFAULT_GAP = 65536;
export const REBALANCE_EPSILON = 0.0001;

export interface PositionedEntity {
  id: string;
  position: number;
}

/**
 * Deterministic ordering matching PostgreSQL ORDER BY position ASC, id ASC.
 * Uses ASCII codepoint comparison for UUID tie-breaking.
 */
export function comparePositioned(a: PositionedEntity, b: PositionedEntity): number {
  if (a.position !== b.position) {
    return a.position - b.position;
  }
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function sortByPosition<T extends PositionedEntity>(items: readonly T[]): T[] {
  return [...items].sort(comparePositioned);
}

/**
 * Returns a positive position strictly before `firstPos` (or DEFAULT_GAP if container is empty).
 */
export function positionAtTop(firstPos?: number): number {
  if (firstPos === undefined) {
    return DEFAULT_GAP;
  }
  if (firstPos <= 0) {
    return DEFAULT_GAP;
  }
  return firstPos / 2;
}

/**
 * Returns a position strictly after `lastPos` (or DEFAULT_GAP if container is empty).
 */
export function positionAtBottom(lastPos?: number): number {
  if (lastPos === undefined) {
    return DEFAULT_GAP;
  }
  return lastPos + DEFAULT_GAP;
}

/**
 * Computes a midpoint between two adjacent positive positions.
 */
export function positionBetween(prevPos: number, nextPos: number): number {
  if (!Number.isFinite(prevPos) || !Number.isFinite(nextPos) || prevPos <= 0 || nextPos <= 0) {
    throw new RangeError(`Invalid positions for midpoint: (${prevPos}, ${nextPos})`);
  }
  if (prevPos === nextPos) {
    return prevPos;
  }
  return (prevPos + nextPos) / 2;
}

/**
 * Computes the fractional position for inserting an item at `targetIndex`
 * into an already-sorted list (excluding the moving item itself if reordering).
 */
export function computeInsertPosition(
  sortedSiblings: readonly PositionedEntity[],
  targetIndex: number,
): number {
  if (sortedSiblings.length === 0) {
    return DEFAULT_GAP;
  }
  const clampedIndex = Math.max(0, Math.min(targetIndex, sortedSiblings.length));
  if (clampedIndex === 0) {
    return positionAtTop(sortedSiblings[0].position);
  }
  if (clampedIndex === sortedSiblings.length) {
    return positionAtBottom(sortedSiblings[sortedSiblings.length - 1].position);
  }
  return positionBetween(
    sortedSiblings[clampedIndex - 1].position,
    sortedSiblings[clampedIndex].position,
  );
}

/**
 * Checks whether any adjacent pair (or leading item) has shrunk below REBALANCE_EPSILON.
 */
export function needsRebalance(sortedItems: readonly PositionedEntity[]): boolean {
  if (sortedItems.length === 0) {
    return false;
  }
  if (sortedItems[0].position < REBALANCE_EPSILON) {
    return true;
  }
  for (let i = 1; i < sortedItems.length; i++) {
    if (sortedItems[i].position - sortedItems[i - 1].position < REBALANCE_EPSILON) {
      return true;
    }
  }
  return false;
}
