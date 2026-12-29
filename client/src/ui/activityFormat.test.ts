import { describe, expect, it } from 'vitest';
import type { CardActivityAction, CardActivityEntity } from '../types/board';
import { activitySegmentsToText, formatCardActivity } from './activityFormat';

function makeActivity(
  action: CardActivityAction,
  payload: Record<string, unknown> = {},
): CardActivityEntity {
  return {
    id: 1,
    boardId: 'board-1',
    cardId: 'card-1',
    actorUserId: 'user-1',
    actorName: 'Alice',
    actorEmail: 'alice@example.com',
    action,
    payload,
    createdAt: '2026-12-28T10:00:00Z',
  };
}

describe('formatCardActivity', () => {
  it('formats card creation, cross-list movement, archive, and restore', () => {
    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('CARD_CREATED', { listTitle: 'To Do' })).segments,
      ),
    ).toBe('created this card in To Do');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('CARD_MOVED', { fromListTitle: 'To Do', toListTitle: 'In Progress' }),
        ).segments,
      ),
    ).toBe('moved this card from To Do to In Progress');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('CARD_ARCHIVED', { fromListTitle: 'Done' })).segments,
      ),
    ).toBe('archived this card from Done');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('CARD_UNARCHIVED', { toListTitle: 'Backlog' })).segments,
      ),
    ).toBe('restored this card to Backlog');
  });

  it('formats title, start date, due date, and due completion transitions', () => {
    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('TITLE_CHANGED', { from: 'Old', to: 'New' })).segments,
      ),
    ).toBe('renamed this card from Old to New');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('START_DATE_CHANGED', { from: null, to: '2026-12-28T00:00:00Z' }),
        ).segments,
      ),
    ).toMatch(/^set start date to /);

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('START_DATE_CHANGED', { from: '2026-12-28T00:00:00Z', to: null }),
        ).segments,
      ),
    ).toBe('cleared the start date');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('DUE_DATE_CHANGED', {
            from: '2026-12-28T10:00:00Z',
            to: '2026-12-30T17:00:00Z',
          }),
        ).segments,
      ),
    ).toMatch(/^changed due date from .+ to .+$/);

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('DUE_DATE_CHANGED', { from: '2026-12-28T10:00:00Z', to: null }))
          .segments,
      ),
    ).toBe('cleared the due date');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('DUE_COMPLETED_CHANGED', { isCompleted: true })).segments,
      ),
    ).toBe('marked the due date as completed');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('DUE_COMPLETED_CHANGED', { isCompleted: false })).segments,
      ),
    ).toBe('marked the due date as incomplete');
  });

  it('formats assignees, labels (with swatch metadata), checklists, tasks, and comments without previews', () => {
    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('ASSIGNEE_ADDED', { assigneeName: 'Bob' })).segments,
      ),
    ).toBe('assigned Bob');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('ASSIGNEE_REMOVED', { assigneeName: 'Bob' })).segments,
      ),
    ).toBe('unassigned Bob');

    const attached = formatCardActivity(
      makeActivity('LABEL_ATTACHED', { labelName: 'Bug', labelColor: '#EF4444' }),
    );
    expect(attached.icon).toBe('label');
    expect(attached.segments[1]).toEqual({ kind: 'label', name: 'Bug', color: '#EF4444' });

    const detached = formatCardActivity(
      makeActivity('LABEL_DETACHED', { labelName: 'Bug', labelColor: '#EF4444' }),
    );
    expect(activitySegmentsToText(detached.segments)).toBe('removed label [Bug]');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('TASK_LIST_ADDED', { name: 'QA' })).segments,
      ),
    ).toBe('added checklist QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('TASK_LIST_DELETED', { name: 'QA' })).segments,
      ),
    ).toBe('deleted checklist QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('TASK_ADDED', { name: 'Run tests', taskListName: 'QA' }),
        ).segments,
      ),
    ).toBe('added task Run tests to QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('TASK_COMPLETED', { name: 'Run tests', taskListName: 'QA' }),
        ).segments,
      ),
    ).toBe('completed task Run tests in QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('TASK_UNCOMPLETED', { name: 'Run tests', taskListName: 'QA' }),
        ).segments,
      ),
    ).toBe('marked task Run tests incomplete in QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('TASK_DELETED', { name: 'Run tests', taskListName: 'QA' }),
        ).segments,
      ),
    ).toBe('deleted task Run tests from QA');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('COMMENT_ADDED', { commentId: 'c1' })).segments,
      ),
    ).toBe('added a comment');

    expect(
      activitySegmentsToText(
        formatCardActivity(makeActivity('COMMENT_DELETED', { commentId: 'c1' })).segments,
      ),
    ).toBe('deleted a comment');

    const attAdded = formatCardActivity(
      makeActivity('ATTACHMENT_ADDED', { filename: 'spec.pdf', sizeBytes: 1024 }),
    );
    expect(attAdded.icon).toBe('attachment');
    expect(activitySegmentsToText(attAdded.segments)).toBe('attached spec.pdf');

    const attDeleted = formatCardActivity(
      makeActivity('ATTACHMENT_DELETED', { filename: 'spec.pdf' }),
    );
    expect(attDeleted.icon).toBe('attachment');
    expect(activitySegmentsToText(attDeleted.segments)).toBe('removed attachment spec.pdf');
  });

  it('handles missing or malformed payloads gracefully', () => {
    expect(
      activitySegmentsToText(formatCardActivity(makeActivity('CARD_CREATED', {})).segments),
    ).toBe('created this card');

    expect(
      activitySegmentsToText(
        formatCardActivity(
          makeActivity('CARD_DUPLICATED', { sourceCardTitle: 'Sprint Plan', listTitle: 'In Progress' }),
        ).segments,
      ),
    ).toBe('duplicated this card from Sprint Plan in In Progress');

    expect(
      activitySegmentsToText(formatCardActivity(makeActivity('CARD_DUPLICATED', {})).segments),
    ).toBe('duplicated this card');

    expect(
      activitySegmentsToText(formatCardActivity(makeActivity('CARD_MOVED', {})).segments),
    ).toBe('moved this card from another list to another list');

    expect(
      activitySegmentsToText(formatCardActivity(makeActivity('ASSIGNEE_ADDED', {})).segments),
    ).toBe('assigned a member');
  });
});
