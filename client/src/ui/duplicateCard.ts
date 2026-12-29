import type { BoardSnapshot } from '../types/board';
import type { OpPayloadMap } from '../types/sync';
import { DEFAULT_GAP, positionAtBottom, positionBetween, sortByPosition } from '../sync/position';

const MAX_CARD_TITLE_RUNES = 200;
const COPY_SUFFIX = ' (Copy)';

/**
 * Builds a copy title guaranteed to be <= 200 Unicode code points (matching server validateTitle).
 */
export function buildDuplicateCardTitle(sourceTitle: string): string {
  const trimmed = sourceTitle.trim();
  const suffixRunes = [...COPY_SUFFIX];
  const baseRunes = [...trimmed];
  const maxBaseLen = MAX_CARD_TITLE_RUNES - suffixRunes.length;
  if (baseRunes.length <= maxBaseLen) {
    return `${trimmed}${COPY_SUFFIX}`;
  }
  const truncated = baseRunes.slice(0, maxBaseLen).join('').trimEnd();
  return `${truncated}${COPY_SUFFIX}`;
}

/**
 * Constructs a minimal-content, offline-safe `CARD_DUPLICATED` op payload placed directly below
 * `sourceCardId` in the same list.
 *
 * Copied: title (" (Copy)"), description, active labels, checklists + tasks (all reset unchecked,
 * no assignees, no linked cards), and custom field groups + fields (preserving values & showOnFront).
 * Omitted: start/due dates, isDueCompleted, card assignees, comments, activity history, attachments.
 */
export function buildDuplicateCardPayload(
  board: BoardSnapshot,
  sourceCardId: string,
  generateId: () => string = () => crypto.randomUUID(),
): OpPayloadMap['CARD_DUPLICATED'] | null {
  const sourceCard = board.cards.find((c) => c.id === sourceCardId && !c.deletedAt && !c.archivedAt);
  if (!sourceCard) {
    return null;
  }

  const listCards = sortByPosition(
    board.cards.filter((c) => c.listId === sourceCard.listId && !c.deletedAt && !c.archivedAt),
  );
  const sourceIdx = listCards.findIndex((c) => c.id === sourceCard.id);
  const nextCard = sourceIdx >= 0 && sourceIdx + 1 < listCards.length ? listCards[sourceIdx + 1] : undefined;
  const position = nextCard
    ? positionBetween(sourceCard.position, nextCard.position)
    : positionAtBottom(sourceCard.position);

  const activeLabelSet = new Set(board.labels.filter((lb) => !lb.deletedAt).map((lb) => lb.id));
  const labelIds: string[] = [];
  const seenLabelIds = new Set<string>();
  for (const cl of board.cardLabels) {
    if (cl.cardId !== sourceCard.id || cl.deletedAt) continue;
    if (!activeLabelSet.has(cl.labelId) || seenLabelIds.has(cl.labelId)) continue;
    seenLabelIds.add(cl.labelId);
    labelIds.push(cl.labelId);
  }

  const sourceTaskLists = sortByPosition(
    board.taskLists.filter((tl) => tl.cardId === sourceCard.id && !tl.deletedAt),
  );
  const taskLists = sourceTaskLists.map((tl, tlIdx) => {
    const sourceTasks = sortByPosition(
      board.tasks.filter((tk) => tk.taskListId === tl.id && !tk.deletedAt),
    );
    return {
      taskListId: generateId(),
      name: tl.name,
      position: DEFAULT_GAP * (tlIdx + 1),
      tasks: sourceTasks.map((tk, tkIdx) => ({
        taskId: generateId(),
        name: tk.name,
        position: DEFAULT_GAP * (tkIdx + 1),
      })),
    };
  });

  const sourceGroups = sortByPosition(
    (board.customFieldGroups ?? []).filter((g) => g.cardId === sourceCard.id && !g.deletedAt),
  );
  const customFieldGroups = sourceGroups.map((grp, grpIdx) => {
    const sourceFields = sortByPosition(
      (board.customFields ?? []).filter((f) => f.groupId === grp.id && !f.deletedAt),
    );
    return {
      groupId: generateId(),
      name: grp.name,
      position: DEFAULT_GAP * (grpIdx + 1),
      fields: sourceFields.map((f, fIdx) => ({
        fieldId: generateId(),
        name: f.name,
        value: f.value,
        showOnFrontOfCard: f.showOnFrontOfCard,
        position: DEFAULT_GAP * (fIdx + 1),
      })),
    };
  });

  return {
    cardId: generateId(),
    sourceCardId: sourceCard.id,
    sourceCardTitle: sourceCard.title,
    listId: sourceCard.listId,
    title: buildDuplicateCardTitle(sourceCard.title),
    description: sourceCard.description ?? null,
    position,
    labelIds,
    taskLists,
    customFieldGroups,
  };
}
