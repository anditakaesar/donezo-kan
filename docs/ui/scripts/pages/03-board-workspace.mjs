// Page 03: Board Workspace (03.1 Default, 03.2 Add Board, 03.3 Add List, 03.4 Add Card, 03.5 DnD, 03.6 Viewer)

import { COLORS, LIST_PRESETS, LABEL_PRESETS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text, SHADOWS } from '../figcraft-dsl.mjs';
import {
  drawBrandLogo,
  drawAvatar,
  drawAvatarStack,
  drawSyncPill,
  drawBadge,
  drawButton,
  drawBoardTabs,
  drawKanbanCard,
  drawKanbanList,
  approxTextWidth,
} from '../components.mjs';

const LIST_TRIAGE = LIST_PRESETS[0];
const LIST_PROGRESS = LIST_PRESETS[1];
const LIST_BLOCKED = LIST_PRESETS[2];
const LIST_DONE = LIST_PRESETS[3];

const LBL_LEARN = LABEL_PRESETS[1];
const LBL_BOOK = LABEL_PRESETS[4];
const LBL_DESIGN = LABEL_PRESETS[6];
const LBL_URGENT = LABEL_PRESETS[7];

const MEMBER_MAYA = { name: 'Maya Pratama', initials: 'MP', color: '#2563EB' };
const MEMBER_BUDI = { name: 'Budi Santoso', initials: 'BS', color: '#8B5CF6' };

function drawBoardTopBar(width, syncState = 'synced') {
  const h = GEOMETRY.topBarHeight;
  return groupFrame('Board TopBar', 0, 0, width, h, [
    rect('Header BG', 0, 0, width, h, { fill: COLORS.bg.topbarBoard }),
    line('Bottom Divider', 0, h - 1, width, { stroke: '#FFFFFF18', strokeWeight: 1 }),
    drawBrandLogo(20, 12, { darkBg: true, scale: 0.88 }),
    rect('Back Pill', 148, 11, 186, 30, { fill: '#FFFFFF10', cornerRadius: 6 }),
    text('Back Link', 160, 17, '←  Personal Workspace', { ...TYPOGRAPHY.control, fontWeight: 600 }, {
      fill: COLORS.text.inverse,
    }),
    drawSyncPill(width - 332, 13, syncState),
    rect('Bell BG', width - 196, 10, 32, 32, { fill: '#FFFFFF12', cornerRadius: 6 }),
    text('Bell Icon', width - 187, 17, '🔔', { ...TYPOGRAPHY.control, fontSize: 13 }, { fill: COLORS.text.inverse }),
    ellipse('Unread Dot', width - 176, 10, 14, 14, { fill: COLORS.status.danger }),
    text('Unread Count', width - 176, 11, '3', { ...TYPOGRAPHY.micro, fontSize: 9, lineHeight: 12 }, {
      width: 14,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: '#FFFFFF',
    }),
    rect('User Pill', width - 152, 10, 134, 32, { fill: '#FFFFFF12', cornerRadius: 6 }),
    drawAvatar(width - 147, 13, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 26 }),
    text('User Name', width - 115, 17, FIXTURES.user.name, { ...TYPOGRAPHY.control, fontSize: 12.5 }, {
      fill: COLORS.text.inverse,
    }),
  ]);
}

function drawBoardTabsRow(width, { hideAddTab = false } = {}) {
  const tabs = ['Get To Work', 'Portfolio Site', 'Job Apply', 'Music Ingest'];
  const row = drawBoardTabs({ width, tabs, activeIndex: 0 });
  if (hideAddTab) {
    // Remove the last '+' button & text (last 2 children)
    row.children = row.children.slice(0, -2);
  }
  return row;
}

function drawFilterToolbar(width, { viewerReadOnly = false } = {}) {
  const y = GEOMETRY.topBarHeight + GEOMETRY.tabBarHeight;
  const h = GEOMETRY.toolbarHeight;
  const children = [
    rect('Toolbar BG', 0, 0, width, h, { fill: '#0E292655' }),
    drawAvatarStack(20, 11, [FIXTURES.user, MEMBER_MAYA, MEMBER_BUDI], {
      size: 26,
      ringColor: COLORS.bg.board,
    }),
    ...(viewerReadOnly
      ? []
      : [
          ellipse('Add Member Circle', 98, 11, 26, 26, {
            fill: '#FFFFFF18',
            stroke: '#FFFFFF33',
            strokeWeight: 1,
          }),
          text('Add Member Plus', 98, 14, '+', TYPOGRAPHY.control, {
            width: 26,
            textAutoResize: 'none',
            textAlign: 'center',
            fill: COLORS.text.inverse,
          }),
        ]),
    rect('Filter Members', viewerReadOnly ? 104 : 138, 9, 118, 30, {
      fill: '#FFFFFF12',
      stroke: '#FFFFFF1E',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Filter Members Text', viewerReadOnly ? 116 : 150, 15, 'Members: All ▾', { ...TYPOGRAPHY.micro, fontSize: 11.5 }, {
      fill: COLORS.text.inverse,
    }),
    rect('Filter Labels', viewerReadOnly ? 230 : 264, 9, 106, 30, {
      fill: '#FFFFFF12',
      stroke: '#FFFFFF1E',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Filter Labels Text', viewerReadOnly ? 242 : 276, 15, 'Labels: All ▾', { ...TYPOGRAPHY.micro, fontSize: 11.5 }, {
      fill: COLORS.text.inverse,
    }),
    rect('Filter Due', viewerReadOnly ? 344 : 378, 9, 96, 30, {
      fill: '#FFFFFF12',
      stroke: '#FFFFFF1E',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Filter Due Text', viewerReadOnly ? 356 : 390, 15, 'Due: All ▾', { ...TYPOGRAPHY.micro, fontSize: 11.5 }, {
      fill: COLORS.text.inverse,
    }),
    rect('Search Cards Box', viewerReadOnly ? 448 : 482, 9, 210, 30, {
      fill: '#0E2623',
      stroke: '#255B54',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Search Cards Placeholder', viewerReadOnly ? 460 : 494, 15, 'Search cards...', {
      ...TYPOGRAPHY.body,
      fontSize: 12.5,
    }, { fill: COLORS.text.inverseMuted }),
  ];

  if (viewerReadOnly) {
    children.push(
      drawBadge(width - 318, 13, 'Read-Only · Viewer (Comments enabled)', 'readonly'),
    );
  }
  children.push(
    rect('Board Menu Btn', width - 52, 9, 32, 30, { fill: '#FFFFFF14', cornerRadius: 6 }),
    text('Board Menu Dots', width - 45, 14, '···', TYPOGRAPHY.h2, { fill: COLORS.text.inverse }),
  );

  return groupFrame('Filter Toolbar', 0, y, width, h, children);
}

function getBaseListsData() {
  return {
    triage: {
      title: 'Triage',
      preset: LIST_TRIAGE,
      cards: [
        {
          title: 'Rust Project 1: Modify to implement packaging',
          hasDescription: true,
        },
        {
          title: 'Learn Rust through quizzes',
          labels: [LBL_LEARN],
          due: { label: 'Dec 30', variant: 'neutral' },
          hasDescription: true,
          assignees: [FIXTURES.user],
        },
        {
          title: 'Learn Rust through projects',
          labels: [LBL_LEARN],
          hasDescription: true,
          commentsCount: 1,
        },
        {
          title: 'Refresh Go with Project 2: Expense Tracker',
          assignees: [MEMBER_BUDI],
        },
      ],
    },
    inProgress: {
      title: 'In Progress',
      preset: LIST_PROGRESS,
      cards: [
        {
          title: 'Learn basics of User Interface',
          labels: [LBL_LEARN, LBL_BOOK],
          checklist: { done: 3, total: 11 },
          due: { label: '✓ Dec 27', variant: 'completed' },
          hasDescription: true,
          commentsCount: 3,
          assignees: [FIXTURES.user, MEMBER_MAYA],
        },
      ],
    },
    blocked: {
      title: 'Blocked',
      preset: LIST_BLOCKED,
      cards: [
        {
          title: 'Fix WebSocket reconnect jitter behind proxy',
          labels: [LBL_URGENT],
          due: { label: 'Dec 24 · Overdue', variant: 'overdue' },
          commentsCount: 2,
          assignees: [MEMBER_MAYA],
        },
      ],
    },
    done: {
      title: 'Done',
      preset: LIST_DONE,
      cards: [
        {
          title: 'Finalize PostgreSQL 18 schema & composite FKs',
          labels: [LBL_DESIGN],
          checklist: { done: 5, total: 5 },
          assignees: [FIXTURES.user],
        },
      ],
    },
  };
}

function drawGhostAddList(x, y) {
  return groupFrame('Ghost / Add Another List', x, y, 260, 48, [
    rect('Ghost BG', 0, 0, 260, 48, {
      fill: '#FFFFFF14',
      stroke: '#FFFFFF24',
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Ghost Label', 16, 14, '+ Add another list', TYPOGRAPHY.control, { fill: COLORS.text.inverse }),
  ]);
}

export function buildBoardBase(width, {
  viewerReadOnly = false,
  offsetX = 0,
  hideGhostList = false,
} = {}) {
  const lists = getBaseListsData();
  const listY = GEOMETRY.topBarHeight + GEOMETRY.tabBarHeight + GEOMETRY.toolbarHeight + 16;
  const colStep = GEOMETRY.columnWidth + GEOMETRY.columnGap; // 308
  const startX = 16 + offsetX;

  const stripListEditAffordances = (listNode) => {
    // Hide '···' menu dots and '+ Add a card' footer
    listNode.children = listNode.children.filter(
      (c) => c.name !== 'Menu Dots' && c.name !== 'Add Card Hit' && c.name !== 'Add Card Text',
    );
    const bg = listNode.children.find((c) => c.name === 'Column BG');
    if (bg) bg.height -= 38;
    listNode.height -= 38;
    return listNode;
  };

  const l1 = drawKanbanList(startX, listY, lists.triage);
  const l2 = drawKanbanList(startX + colStep, listY, lists.inProgress);
  const l3 = drawKanbanList(startX + colStep * 2, listY, lists.blocked);
  const l4 = drawKanbanList(startX + colStep * 3, listY, lists.done);

  if (viewerReadOnly) {
    [l1, l2, l3, l4].forEach(stripListEditAffordances);
  }

  return [
    drawBoardTopBar(width),
    drawBoardTabsRow(width, { hideAddTab: viewerReadOnly }),
    drawFilterToolbar(width, { viewerReadOnly }),
    l1,
    l2,
    l3,
    l4,
    ...(hideGhostList || viewerReadOnly ? [] : [drawGhostAddList(startX + colStep * 4, listY)]),
  ];
}

function buildDefaultFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  return frame('03.1 Board Default View', x, 0, width, height, { fill: COLORS.bg.board }, buildBoardBase(width));
}

function buildAddingBoardFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  // Popover anchored below '+' board tab (~x: 430, y: 98)
  const popX = 432;
  const popY = 98;
  const popW = 340;
  const popH = 186;
  const popover = groupFrame('Popover / Create Board', popX, popY, popW, popH, [
    rect('Popover Surface', 0, 0, popW, popH, {
      fill: '#FFFFFF',
      cornerRadius: 10,
      effects: SHADOWS.popover,
    }),
    text('Title', 20, 16, 'Create Board', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Close X', popW - 30, 14, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
    line('Divider', 0, 48, popW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Field Label', 20, 62, 'Board name', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    rect('Focused Input', 20, 82, popW - 40, 36, {
      fill: '#FFFFFF',
      stroke: COLORS.brand.action,
      strokeWeight: 1.5,
      cornerRadius: 6,
    }),
    text('Placeholder', 32, 91, 'e.g. Q1 Roadmap', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
    drawButton(20, 134, 'Create board', { variant: 'primary', width: 118, height: 34 }),
    drawButton(148, 134, 'Cancel', { variant: 'ghost', width: 76, height: 34 }),
  ]);

  return frame('03.2 Adding New Board', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    popover,
  ]);
}

function buildAddingListFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  // Scroll board left by 140px so the 5th column (Add list composer) fits cleanly inside 1440px
  const offsetX = -140;
  const base = buildBoardBase(width, { offsetX, hideGhostList: true });
  const listY = GEOMETRY.topBarHeight + GEOMETRY.tabBarHeight + GEOMETRY.toolbarHeight + 16;
  const compX = 16 + offsetX + (GEOMETRY.columnWidth + GEOMETRY.columnGap) * 4; // 1108

  const composer = groupFrame('Composer / Add List', compX, listY, 292, 162, [
    rect('Composer BG', 0, 0, 292, 162, {
      fill: '#FFFFFF',
      cornerRadius: 10,
      effects: SHADOWS.popover,
    }),
    rect('Title Input', 12, 12, 268, 36, {
      fill: '#FFFFFF',
      stroke: COLORS.brand.action,
      strokeWeight: 1.5,
      cornerRadius: 6,
    }),
    text('Placeholder', 22, 21, 'Enter list title...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
    text('Color Label', 12, 60, 'LIST COLOR (lists.color)', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
  ]);

  // 6 circular color swatches, active ring on Soft Sky (index 4)
  LIST_PRESETS.forEach((p, idx) => {
    const sx = 14 + idx * 34;
    const sy = 80;
    if (idx === 4) {
      composer.children.push(
        ellipse('Active Ring', sx - 3, sy - 3, 28, 28, {
          fill: 'none',
          stroke: COLORS.brand.action,
          strokeWeight: 2,
        }),
      );
    }
    composer.children.push(
      ellipse(`Swatch ${p.name}`, sx, sy, 22, 22, {
        fill: p.fill,
        stroke: p.dot,
        strokeWeight: 1.5,
      }),
    );
  });

  composer.children.push(
    drawButton(12, 118, 'Add list', { variant: 'primary', width: 96, height: 32 }),
    text('Cancel X', 120, 122, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
  );

  return frame('03.3 Adding New List', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...base,
    composer,
  ]);
}

function buildAddingCardFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const lists = getBaseListsData();
  const listY = GEOMETRY.topBarHeight + GEOMETRY.tabBarHeight + GEOMETRY.toolbarHeight + 16;
  const colStep = GEOMETRY.columnWidth + GEOMETRY.columnGap;
  const startX = 16;

  // Build Triage manually with expanded composer at bottom
  const triage = drawKanbanList(startX, listY, lists.triage);
  // Remove footer Add Card Hit & Text
  triage.children = triage.children.filter((c) => c.name !== 'Add Card Hit' && c.name !== 'Add Card Text');
  const bg = triage.children.find((c) => c.name === 'Column BG');
  const compY = triage.height - 38;
  bg.height = compY + 132;
  triage.height = bg.height;

  triage.children.push(
    rect('Card Composer Box', 12, compY, 268, 76, {
      fill: '#FFFFFF',
      stroke: COLORS.brand.action,
      strokeWeight: 1.5,
      cornerRadius: 8,
    }),
    text('Card Composer Placeholder', 22, compY + 12, 'Enter card title...', TYPOGRAPHY.body, {
      fill: COLORS.text.muted,
    }),
    drawButton(12, compY + 86, 'Add card', { variant: 'primary', width: 96, height: 32 }),
    text('Cancel X', 120, compY + 90, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
  );

  return frame('03.4 Adding New Card', x, 0, width, height, { fill: COLORS.bg.board }, [
    drawBoardTopBar(width),
    drawBoardTabsRow(width),
    drawFilterToolbar(width),
    triage,
    drawKanbanList(startX + colStep, listY, lists.inProgress),
    drawKanbanList(startX + colStep * 2, listY, lists.blocked),
    drawKanbanList(startX + colStep * 3, listY, lists.done),
    drawGhostAddList(startX + colStep * 4, listY),
  ]);
}

function buildDragDropFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const lists = getBaseListsData();
  const listY = GEOMETRY.topBarHeight + GEOMETRY.tabBarHeight + GEOMETRY.toolbarHeight + 16;
  const colStep = GEOMETRY.columnWidth + GEOMETRY.columnGap;
  const startX = 16;

  // Triage with card 2 replaced by dashed placeholder
  const triage = drawKanbanList(startX, listY, lists.triage);
  const card2Idx = triage.children.findIndex((c) => c.name === 'Card / Learn Rust through quizzes');
  if (card2Idx !== -1) {
    const c2 = triage.children[card2Idx];
    triage.children[card2Idx] = rect('Drag Origin Placeholder', c2.x, c2.y, c2.width, c2.height, {
      fill: '#0000000D',
      stroke: '#64748B',
      strokeWeight: 1.5,
      dashes: [5, 4],
      cornerRadius: 8,
    });
  }

  // In Progress with blue horizontal insertion indicator bar below Card 1
  const inProgress = drawKanbanList(startX + colStep, listY, {
    ...lists.inProgress,
    dropIndicatorAfterIndex: 0,
  });

  // Add 8px circular end-caps to the DnD Drop Bar
  const dropBar = inProgress.children.find((c) => c.name === 'DnD Drop Bar');
  if (dropBar) {
    inProgress.children.push(
      ellipse('Drop Cap Left', dropBar.x - 4, dropBar.y - 2, 8, 8, { fill: COLORS.brand.action }),
      ellipse('Drop Cap Right', dropBar.x + dropBar.width - 4, dropBar.y - 2, 8, 8, { fill: COLORS.brand.action }),
    );
  }

  // Floating dragged card hovering slightly offset over In Progress target gap
  const draggedCard = drawKanbanCard(startX + colStep + 26, listY + 196, {
    title: 'Learn Rust through quizzes',
    labels: [LBL_LEARN],
    due: { label: 'Dec 30', variant: 'neutral' },
    hasDescription: true,
    assignees: [FIXTURES.user],
    dragging: true,
    width: 268,
  });

  return frame('03.5 Drag-and-Drop Insertion State', x, 0, width, height, { fill: COLORS.bg.board }, [
    drawBoardTopBar(width),
    drawBoardTabsRow(width),
    drawFilterToolbar(width),
    triage,
    inProgress,
    drawKanbanList(startX + colStep * 2, listY, lists.blocked),
    drawKanbanList(startX + colStep * 3, listY, lists.done),
    drawGhostAddList(startX + colStep * 4, listY),
    draggedCard,
  ]);
}

function buildViewerReadOnlyFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  return frame(
    '03.6 Viewer Read-Only State',
    x,
    0,
    width,
    height,
    { fill: COLORS.bg.board },
    buildBoardBase(width, { viewerReadOnly: true }),
  );
}

export function buildBoardWorkspacePage() {
  const step = GEOMETRY.desktop.width + GEOMETRY.desktop.gap;
  return {
    name: '03 Board Workspace',
    background: '#102A27',
    frames: [
      buildDefaultFrame(0),
      buildAddingBoardFrame(step),
      buildAddingListFrame(step * 2),
      buildAddingCardFrame(step * 3),
      buildDragDropFrame(step * 4),
      buildViewerReadOnlyFrame(step * 5),
    ],
  };
}
