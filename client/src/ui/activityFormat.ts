import type { CardActivityEntity } from '../types/board';

export type ActivitySegment =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'label'; name: string; color: string };

export type ActivityIconKind =
  | 'created'
  | 'moved'
  | 'archived'
  | 'unarchived'
  | 'comment'
  | 'edited'
  | 'date'
  | 'assignee'
  | 'label'
  | 'checklist'
  | 'attachment';

export interface FormattedActivity {
  icon: ActivityIconKind;
  segments: ActivitySegment[];
}

function readString(payload: Record<string, unknown> | undefined, key: string): string {
  const val = payload?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

function readNullableString(payload: Record<string, unknown> | undefined, key: string): string | null {
  const val = payload?.[key];
  if (typeof val !== 'string' || val.trim() === '') return null;
  return val.trim();
}

function formatActivityDate(iso: string | null, includeTime: boolean): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const datePart = d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  if (!includeTime) return datePart;
  const timePart = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${datePart}, ${timePart}`;
}

export function formatCardActivity(activity: CardActivityEntity): FormattedActivity {
  const p = activity.payload ?? {};

  switch (activity.action) {
    case 'CARD_CREATED': {
      const listTitle = readString(p, 'listTitle');
      if (listTitle) {
        return {
          icon: 'created',
          segments: [
            { kind: 'text', text: 'created this card in ' },
            { kind: 'strong', text: listTitle },
          ],
        };
      }
      return {
        icon: 'created',
        segments: [{ kind: 'text', text: 'created this card' }],
      };
    }

    case 'CARD_DUPLICATED': {
      const sourceTitle = readString(p, 'sourceCardTitle');
      const listTitle = readString(p, 'listTitle');
      if (sourceTitle && listTitle) {
        return {
          icon: 'created',
          segments: [
            { kind: 'text', text: 'duplicated this card from ' },
            { kind: 'strong', text: sourceTitle },
            { kind: 'text', text: ' in ' },
            { kind: 'strong', text: listTitle },
          ],
        };
      }
      if (sourceTitle) {
        return {
          icon: 'created',
          segments: [
            { kind: 'text', text: 'duplicated this card from ' },
            { kind: 'strong', text: sourceTitle },
          ],
        };
      }
      if (listTitle) {
        return {
          icon: 'created',
          segments: [
            { kind: 'text', text: 'duplicated this card in ' },
            { kind: 'strong', text: listTitle },
          ],
        };
      }
      return {
        icon: 'created',
        segments: [{ kind: 'text', text: 'duplicated this card' }],
      };
    }

    case 'CARD_MOVED': {
      const fromTitle = readString(p, 'fromListTitle') || 'another list';
      const toTitle = readString(p, 'toListTitle') || 'another list';
      return {
        icon: 'moved',
        segments: [
          { kind: 'text', text: 'moved this card from ' },
          { kind: 'strong', text: fromTitle },
          { kind: 'text', text: ' to ' },
          { kind: 'strong', text: toTitle },
        ],
      };
    }

    case 'CARD_ARCHIVED': {
      const fromTitle = readString(p, 'fromListTitle');
      if (fromTitle) {
        return {
          icon: 'archived',
          segments: [
            { kind: 'text', text: 'archived this card from ' },
            { kind: 'strong', text: fromTitle },
          ],
        };
      }
      return {
        icon: 'archived',
        segments: [{ kind: 'text', text: 'archived this card' }],
      };
    }

    case 'CARD_UNARCHIVED': {
      const toTitle = readString(p, 'toListTitle');
      if (toTitle) {
        return {
          icon: 'unarchived',
          segments: [
            { kind: 'text', text: 'restored this card to ' },
            { kind: 'strong', text: toTitle },
          ],
        };
      }
      return {
        icon: 'unarchived',
        segments: [{ kind: 'text', text: 'restored this card from archive' }],
      };
    }

    case 'TITLE_CHANGED': {
      const from = readString(p, 'from');
      const to = readString(p, 'to');
      if (from && to) {
        return {
          icon: 'edited',
          segments: [
            { kind: 'text', text: 'renamed this card from ' },
            { kind: 'strong', text: from },
            { kind: 'text', text: ' to ' },
            { kind: 'strong', text: to },
          ],
        };
      }
      if (to) {
        return {
          icon: 'edited',
          segments: [
            { kind: 'text', text: 'renamed this card to ' },
            { kind: 'strong', text: to },
          ],
        };
      }
      return {
        icon: 'edited',
        segments: [{ kind: 'text', text: 'updated the card title' }],
      };
    }

    case 'START_DATE_CHANGED': {
      const from = readNullableString(p, 'from');
      const to = readNullableString(p, 'to');
      if (!from && to) {
        return {
          icon: 'date',
          segments: [
            { kind: 'text', text: 'set start date to ' },
            { kind: 'strong', text: formatActivityDate(to, false) },
          ],
        };
      }
      if (from && !to) {
        return {
          icon: 'date',
          segments: [{ kind: 'text', text: 'cleared the start date' }],
        };
      }
      if (from && to) {
        return {
          icon: 'date',
          segments: [
            { kind: 'text', text: 'changed start date from ' },
            { kind: 'strong', text: formatActivityDate(from, false) },
            { kind: 'text', text: ' to ' },
            { kind: 'strong', text: formatActivityDate(to, false) },
          ],
        };
      }
      return {
        icon: 'date',
        segments: [{ kind: 'text', text: 'updated the start date' }],
      };
    }

    case 'DUE_DATE_CHANGED': {
      const from = readNullableString(p, 'from');
      const to = readNullableString(p, 'to');
      if (!from && to) {
        return {
          icon: 'date',
          segments: [
            { kind: 'text', text: 'set due date to ' },
            { kind: 'strong', text: formatActivityDate(to, true) },
          ],
        };
      }
      if (from && !to) {
        return {
          icon: 'date',
          segments: [{ kind: 'text', text: 'cleared the due date' }],
        };
      }
      if (from && to) {
        return {
          icon: 'date',
          segments: [
            { kind: 'text', text: 'changed due date from ' },
            { kind: 'strong', text: formatActivityDate(from, true) },
            { kind: 'text', text: ' to ' },
            { kind: 'strong', text: formatActivityDate(to, true) },
          ],
        };
      }
      return {
        icon: 'date',
        segments: [{ kind: 'text', text: 'updated the due date' }],
      };
    }

    case 'DUE_COMPLETED_CHANGED': {
      const isCompleted = p.isCompleted === true;
      return {
        icon: 'date',
        segments: [
          {
            kind: 'text',
            text: isCompleted ? 'marked the due date as completed' : 'marked the due date as incomplete',
          },
        ],
      };
    }

    case 'ASSIGNEE_ADDED': {
      const name = readString(p, 'assigneeName') || 'a member';
      return {
        icon: 'assignee',
        segments: [
          { kind: 'text', text: 'assigned ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'ASSIGNEE_REMOVED': {
      const name = readString(p, 'assigneeName') || 'a member';
      return {
        icon: 'assignee',
        segments: [
          { kind: 'text', text: 'unassigned ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'LABEL_ATTACHED': {
      const name = readString(p, 'labelName') || 'label';
      const color = readString(p, 'labelColor') || '#64748B';
      return {
        icon: 'label',
        segments: [
          { kind: 'text', text: 'added label ' },
          { kind: 'label', name, color },
        ],
      };
    }

    case 'LABEL_DETACHED': {
      const name = readString(p, 'labelName') || 'label';
      const color = readString(p, 'labelColor') || '#64748B';
      return {
        icon: 'label',
        segments: [
          { kind: 'text', text: 'removed label ' },
          { kind: 'label', name, color },
        ],
      };
    }

    case 'TASK_LIST_ADDED': {
      const name = readString(p, 'name') || 'Checklist';
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'added checklist ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'TASK_LIST_DELETED': {
      const name = readString(p, 'name') || 'Checklist';
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'deleted checklist ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'TASK_ADDED': {
      const name = readString(p, 'name') || 'a task';
      const listName = readString(p, 'taskListName');
      if (listName) {
        return {
          icon: 'checklist',
          segments: [
            { kind: 'text', text: 'added task ' },
            { kind: 'strong', text: name },
            { kind: 'text', text: ' to ' },
            { kind: 'strong', text: listName },
          ],
        };
      }
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'added task ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'TASK_COMPLETED': {
      const name = readString(p, 'name') || 'a task';
      const listName = readString(p, 'taskListName');
      if (listName) {
        return {
          icon: 'checklist',
          segments: [
            { kind: 'text', text: 'completed task ' },
            { kind: 'strong', text: name },
            { kind: 'text', text: ' in ' },
            { kind: 'strong', text: listName },
          ],
        };
      }
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'completed task ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'TASK_UNCOMPLETED': {
      const name = readString(p, 'name') || 'a task';
      const listName = readString(p, 'taskListName');
      if (listName) {
        return {
          icon: 'checklist',
          segments: [
            { kind: 'text', text: 'marked task ' },
            { kind: 'strong', text: name },
            { kind: 'text', text: ' incomplete in ' },
            { kind: 'strong', text: listName },
          ],
        };
      }
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'marked task ' },
          { kind: 'strong', text: name },
          { kind: 'text', text: ' incomplete' },
        ],
      };
    }

    case 'TASK_DELETED': {
      const name = readString(p, 'name') || 'a task';
      const listName = readString(p, 'taskListName');
      if (listName) {
        return {
          icon: 'checklist',
          segments: [
            { kind: 'text', text: 'deleted task ' },
            { kind: 'strong', text: name },
            { kind: 'text', text: ' from ' },
            { kind: 'strong', text: listName },
          ],
        };
      }
      return {
        icon: 'checklist',
        segments: [
          { kind: 'text', text: 'deleted task ' },
          { kind: 'strong', text: name },
        ],
      };
    }

    case 'COMMENT_ADDED':
      return {
        icon: 'comment',
        segments: [{ kind: 'text', text: 'added a comment' }],
      };

    case 'COMMENT_DELETED':
      return {
        icon: 'comment',
        segments: [{ kind: 'text', text: 'deleted a comment' }],
      };

    case 'ATTACHMENT_ADDED': {
      const filename = readString(p, 'filename') || 'a file';
      return {
        icon: 'attachment',
        segments: [
          { kind: 'text', text: 'attached ' },
          { kind: 'strong', text: filename },
        ],
      };
    }

    case 'ATTACHMENT_DELETED': {
      const filename = readString(p, 'filename') || 'a file';
      return {
        icon: 'attachment',
        segments: [
          { kind: 'text', text: 'removed attachment ' },
          { kind: 'strong', text: filename },
        ],
      };
    }

    default:
      return {
        icon: 'edited',
        segments: [{ kind: 'text', text: 'updated this card' }],
      };
  }
}

export function activitySegmentsToText(segments: ActivitySegment[]): string {
  return segments
    .map((s) => (s.kind === 'label' ? `[${s.name}]` : s.text))
    .join('');
}
