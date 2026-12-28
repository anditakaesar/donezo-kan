// Page 04: Card Detail & Popovers (04.1 Overview, 04.2 Markdown Editor, 04.3 Labels, 04.4 Assignees & Due, 04.5 Comments, 04.6 Actions)

import { COLORS, LABEL_PRESETS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text, SHADOWS } from '../figcraft-dsl.mjs';
import {
  drawAvatar,
  drawAvatarStack,
  drawLabelPill,
  drawDueChip,
  drawButton,
  drawBadge,
} from '../components.mjs';
import { buildBoardBase } from './03-board-workspace.mjs';

const MEMBER_MAYA = { name: 'Maya Pratama', initials: 'MP', color: '#2563EB' };
const MEMBER_BUDI = { name: 'Budi Santoso', initials: 'BS', color: '#8B5CF6' };
const MEMBER_SITI = { name: 'Siti Rahma', initials: 'SR', color: '#EB8921' };

function drawSidebarButton(x, y, label, { danger = false, active = false } = {}) {
  const w = 204;
  const h = 34;
  return groupFrame(`Sidebar Btn / ${label}`, x, y, w, h, [
    rect('BG', 0, 0, w, h, {
      fill: danger ? '#FEF2F2' : (active ? '#E6F4F1' : COLORS.surface.subtle),
      stroke: danger ? '#FECACA' : (active ? '#99D5C9' : COLORS.border.light),
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Label', 12, 8, label, TYPOGRAPHY.control, {
      fill: danger ? COLORS.status.danger : (active ? '#115E59' : COLORS.text.primary),
    }),
  ]);
}

function drawCardModalShell(frameW, frameH, leftChildren, {
  activeSidebarBtn = null,
  joined = false,
  overlayPopovers = [],
} = {}) {
  const modalW = 900;
  const modalH = 790;
  const mx = Math.round((frameW - modalW) / 2);
  const my = Math.round((frameH - modalH) / 2);
  const sidebarX = 668;

  const sidebar = [
    rect('Close Btn', modalW - 46, 18, 28, 28, { fill: COLORS.surface.subtle, cornerRadius: 6 }),
    text('Close X', modalW - 37, 22, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),

    text('LIST Eyebrow', sidebarX, 74, 'LIST', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    rect('List Dropdown', sidebarX, 94, 204, 34, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('List Value', sidebarX + 12, 102, 'In Progress ▾', TYPOGRAPHY.control, { fill: COLORS.text.primary }),

    text('ADD Eyebrow', sidebarX, 152, 'ADD TO CARD', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawSidebarButton(sidebarX, 172, 'Members', { active: activeSidebarBtn === 'members' }),
    drawSidebarButton(sidebarX, 214, 'Labels', { active: activeSidebarBtn === 'labels' }),
    drawSidebarButton(sidebarX, 256, 'Due Date', { active: activeSidebarBtn === 'due' }),
    drawSidebarButton(sidebarX, 298, 'Task List', { active: activeSidebarBtn === 'tasks' }),

    text('ACTIONS Eyebrow', sidebarX, 356, 'ACTIONS', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawSidebarButton(sidebarX, 376, joined ? 'Leave' : 'Join'),
    drawSidebarButton(sidebarX, 418, 'Delete', { danger: true }),
  ];

  return groupFrame('Card Detail Layer', 0, 0, frameW, frameH, [
    rect('Scrim', 0, 0, frameW, frameH, { fill: COLORS.bg.scrim }),
    groupFrame('Card Detail Modal', mx, my, modalW, modalH, [
      rect('Modal Surface', 0, 0, modalW, modalH, {
        fill: '#FFFFFF',
        cornerRadius: 12,
        effects: SHADOWS.modal,
      }),
      // Title header
      rect('Card Icon', 28, 25, 20, 20, { fill: COLORS.brand.primary, cornerRadius: 4 }),
      text('Card Title', 58, 21, 'LEARN BASICS OF USER INTERFACE', TYPOGRAPHY.h1, { fill: COLORS.text.primary }),
      ...leftChildren,
      ...sidebar,
    ]),
    ...overlayPopovers,
  ]);
}

function drawMetadataStrip(x, y) {
  return groupFrame('Metadata Strip', x, y, 612, 52, [
    // Labels
    text('Labels Eyebrow', 0, 0, 'LABELS', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawLabelPill(0, 20, 'LEARN', LABEL_PRESETS[1].color, { textColor: LABEL_PRESETS[1].textColor }),
    drawLabelPill(64, 20, 'BOOK', LABEL_PRESETS[4].color, { textColor: LABEL_PRESETS[4].textColor }),
    rect('Add Label Btn', 124, 20, 24, 22, { fill: COLORS.surface.subtle, stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 4 }),
    text('Add Label Plus', 124, 22, '+', TYPOGRAPHY.control, { width: 24, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.secondary }),

    // Assignees
    text('Assignees Eyebrow', 180, 0, 'ASSIGNEES', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawAvatarStack(180, 18, [FIXTURES.user, MEMBER_MAYA], { size: 26 }),
    ellipse('Add Assignee Btn', 232, 18, 26, 26, { fill: COLORS.surface.subtle, stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Add Assignee Plus', 232, 21, '+', TYPOGRAPHY.control, { width: 26, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.secondary }),

    // Due Date
    text('Due Eyebrow', 292, 0, 'DUE DATE', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawDueChip(292, 20, '☑ Dec 27, 2026 · Completed', 'completed'),
  ]);
}

function drawCardTabs(x, y, activeTab = 'comments', commentsCount = 3) {
  return groupFrame('Card Tabs', x, y, 612, 36, [
    line('Bottom Line', 0, 35, 612, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Tab Comments', 0, 8, `Comments (${commentsCount})`, {
      ...TYPOGRAPHY.control,
      fontWeight: activeTab === 'comments' ? 600 : 500,
    }, { fill: activeTab === 'comments' ? COLORS.text.primary : COLORS.text.secondary }),
    ...(activeTab === 'comments'
      ? [rect('Comments Underline', 0, 33, 94, 3, { fill: COLORS.brand.primary })]
      : []),
    text('Tab Actions', 120, 8, 'Actions', {
      ...TYPOGRAPHY.control,
      fontWeight: activeTab === 'actions' ? 600 : 500,
    }, { fill: activeTab === 'actions' ? COLORS.text.primary : COLORS.text.secondary }),
    ...(activeTab === 'actions'
      ? [rect('Actions Underline', 120, 33, 52, 3, { fill: COLORS.brand.primary })]
      : []),
  ]);
}

function drawChecklistSection(x, y) {
  const rows = [
    { done: true, label: 'Chapter 1: What Users Do' },
    { done: true, label: 'Chapter 2: Organizing the Content' },
    { done: true, label: 'Chapter 3: Getting Around', hovered: true, assignee: FIXTURES.user },
    { done: false, label: 'Chapter 4: Organizing the Page', linkedCard: 'Layout Grid Spec', assignee: MEMBER_MAYA },
    { done: false, label: 'Chapter 5: Lists of Things' },
    { done: false, label: 'Chapter 6: Doing Things' },
  ];

  const children = [
    text('Checklist Title', 0, 0, '☑  Chapters', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Delete List', 570, 2, 'Delete', TYPOGRAPHY.micro, { fill: COLORS.text.muted }),
    rect('Progress Track', 0, 32, 562, 6, { fill: '#E2E8F0', cornerRadius: 99 }),
    rect('Progress Fill', 0, 32, 152, 6, { fill: COLORS.brand.action, cornerRadius: 99 }),
    text('Progress Count', 574, 27, '3/11', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
  ];

  rows.forEach((r, i) => {
    const ry = 52 + i * 36;
    if (r.hovered) {
      children.push(rect(`Row Hover ${i}`, -8, ry - 4, 620, 32, { fill: COLORS.surface.subtle, cornerRadius: 6 }));
    }
    children.push(
      rect(`Check ${i}`, 0, ry + 3, 16, 16, {
        fill: r.done ? COLORS.brand.primary : '#FFFFFF',
        stroke: r.done ? COLORS.brand.primary : '#CBD5E1',
        strokeWeight: 1.5,
        cornerRadius: 4,
      }),
      ...(r.done ? [text(`Tick ${i}`, 3, ry + 3, '✓', { ...TYPOGRAPHY.micro, fontSize: 11 }, { fill: '#FFFFFF' })] : []),
      text(`Task ${i}`, 26, ry + 2, r.label, TYPOGRAPHY.body, {
        fill: r.done ? COLORS.text.muted : COLORS.text.primary,
        ...(r.done ? { textDecoration: 'strikethrough' } : {}),
      }),
    );

    if (r.linkedCard) {
      const chipX = 236;
      children.push(
        rect('Linked Card Chip', chipX, ry, 164, 22, {
          fill: '#E6F4F1',
          stroke: '#99D5C9',
          strokeWeight: 1,
          cornerRadius: 999,
        }),
        text('Linked Card Text', chipX, ry + 4, `↗ Card: ${r.linkedCard}`, { ...TYPOGRAPHY.micro, fontSize: 10.5 }, {
          width: 164,
          textAutoResize: 'none',
          textAlign: 'center',
          fill: '#115E59',
        }),
      );
    }

    if (r.assignee) {
      children.push(drawAvatar(584, ry, { initials: r.assignee.initials, color: r.assignee.color, size: 22 }));
    }
  });

  children.push(
    text('Add Task', 26, 52 + rows.length * 36 + 6, '+ Add another task', TYPOGRAPHY.control, {
      fill: COLORS.text.secondary,
    }),
  );

  return groupFrame('Checklist Section', x, y, 612, 300, children);
}

function buildOverviewFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const left = [
    drawMetadataStrip(28, 68),
    text('Desc Header', 28, 138, '≡  Description', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    drawButton(584, 133, 'Edit', { variant: 'secondary', width: 56, height: 28 }),
    rect('Desc Box', 28, 170, 612, 56, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
    text('Desc Body', 42, 180, 'Reading Designing Interfaces and documenting reusable layout patterns for Donezo v1.', TYPOGRAPHY.body, {
      width: 584,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),
    text('Desc Link', 42, 202, 'https://designinginterfaces.com', { ...TYPOGRAPHY.body, textDecoration: 'underline' }, {
      fill: COLORS.brand.action,
    }),
    drawChecklistSection(28, 250),
    drawCardTabs(28, 578, 'comments', 3),
    rect('Comment Peek Input', 28, 630, 612, 42, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Comment Peek Hint', 42, 641, 'Write a comment (Markdown supported)...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
    rect('Comment Peek Card', 28, 686, 612, 76, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
    drawAvatar(40, 698, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 26 }),
    text('C Author', 76, 698, 'Andita Fahmi · 2 hours ago', { ...TYPOGRAPHY.micro, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('C Text', 76, 718, 'Chapter 3 covers Access Control and Navigation menus — let\'s keep the top header flat for Donezo.', TYPOGRAPHY.body, {
      width: 548,
      textAutoResize: 'height',
      fill: COLORS.text.secondary,
    }),
  ];

  return frame('04.1 Card Detail Overview', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left),
  ]);
}

function buildMarkdownEditorFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const toolbarBtns = ['B', 'I', 'H', '• List', '☑ Task', '</>', 'Link'];
  const editorToolbar = [
    rect('Editor Frame', 28, 170, 612, 224, {
      fill: '#FFFFFF',
      stroke: '#CBD5E1',
      strokeWeight: 1,
      cornerRadius: 8,
      clip: true,
    }),
    rect('Toolbar BG', 28, 170, 612, 40, { fill: COLORS.surface.subtle }),
    line('Toolbar Div', 28, 210, 612, { stroke: COLORS.border.light, strokeWeight: 1 }),
    // Write | Preview segmented tabs
    rect('Write Active', 38, 176, 60, 28, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
    text('Write Label', 38, 181, 'Write', TYPOGRAPHY.control, { width: 60, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.primary }),
    text('Preview Label', 108, 181, 'Preview', TYPOGRAPHY.control, { fill: COLORS.text.secondary }),
  ];

  let bx = 310;
  toolbarBtns.forEach((b) => {
    const bw = Math.max(28, b.length * 7 + 14);
    editorToolbar.push(
      rect(`Fmt / ${b}`, bx, 177, bw, 26, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 4 }),
      text(`Fmt Text / ${b}`, bx, 183, b, { ...TYPOGRAPHY.micro, fontSize: 11 }, { width: bw, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.primary }),
    );
    bx += bw + 6;
  });

  const mdSource = [
    'Reading **Designing Interfaces** (2nd Ed) and documenting patterns:',
    '- Navigation & IA hierarchy',
    '- Form validation & feedback',
    '- [Reference notes](https://designinginterfaces.com)',
  ].join('\n');

  const left = [
    drawMetadataStrip(28, 68),
    text('Desc Header', 28, 138, '≡  Description', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    ...editorToolbar,
    text('Markdown Source', 42, 224, mdSource, TYPOGRAPHY.mono, {
      width: 584,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),
    rect('Security Footer', 28, 366, 612, 28, { fill: COLORS.surface.subtle }),
    line('Sec Div', 28, 366, 612, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Sec Note', 42, 373, 'Markdown supported · Raw HTML is disabled for security', { ...TYPOGRAPHY.micro, fontWeight: 400 }, {
      fill: COLORS.text.secondary,
    }),
    drawButton(28, 408, 'Save', { variant: 'primary', width: 84, height: 34 }),
    drawButton(122, 408, 'Cancel', { variant: 'secondary', width: 84, height: 34 }),
    drawChecklistSection(28, 466),
  ];

  return frame('04.2 Markdown Description Editor', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left),
  ]);
}

function buildLabelsPopoverFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const popX = 870;
  const popY = 266;
  const popW = 300;
  const popH = 420;

  const labelRows = LABEL_PRESETS.slice(0, 6).map((l, idx) => ({
    ...l,
    checked: idx === 1 || idx === 4,
  }));

  const popChildren = [
    rect('Popover BG', 0, 0, popW, popH, { fill: '#FFFFFF', cornerRadius: 10, effects: SHADOWS.popover }),
    text('Pop Title', 18, 14, 'Labels', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Pop Close', popW - 28, 12, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
    line('Div', 0, 44, popW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    rect('Search Input', 16, 56, popW - 32, 34, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
    text('Search PH', 28, 64, 'Search labels...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
  ];

  labelRows.forEach((l, i) => {
    const ry = 104 + i * 38;
    popChildren.push(
      rect(`Bar ${l.name}`, 16, ry, popW - 60, 30, { fill: l.color, cornerRadius: 5 }),
      text(`Bar Text ${l.name}`, 28, ry + 7, l.name, { ...TYPOGRAPHY.micro, fontWeight: 700 }, { fill: l.textColor }),
      ...(l.checked ? [text(`Bar Check ${l.name}`, popW - 66, ry + 6, '✓', TYPOGRAPHY.control, { fill: l.textColor })] : []),
      text(`Edit ${l.name}`, popW - 36, ry + 6, '✎', TYPOGRAPHY.control, { fill: COLORS.text.secondary }),
    );
  });

  // + Create new label expanded preview
  popChildren.push(
    line('Create Div', 16, 338, popW - 32, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Create Label Title', 16, 348, '+ Create new label', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.brand.primary }),
  );
  LABEL_PRESETS.forEach((l, idx) => {
    popChildren.push(
      ellipse(`Swatch ${idx}`, 16 + idx * 34, 378, 22, 22, { fill: l.color }),
    );
  });

  const left = [
    drawMetadataStrip(28, 68),
    text('Desc Header', 28, 138, '≡  Description', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    rect('Desc Box', 28, 170, 612, 56, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
    text('Desc Body', 42, 180, 'Reading Designing Interfaces and documenting reusable layout patterns for Donezo v1.', TYPOGRAPHY.body, {
      width: 584,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),
    drawChecklistSection(28, 250),
  ];

  return frame('04.3 Label Selection Popover', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left, {
      activeSidebarBtn: 'labels',
      overlayPopovers: [groupFrame('Popover / Labels', popX, popY, popW, popH, popChildren)],
    }),
  ]);
}

function buildAssigneesDuePopoversFrame(x) {
  const { width, height } = GEOMETRY.desktop;

  // Assignees Popover (anchored top-right beside Members button, no overlap with Due Date)
  const memX = 636;
  const memY = 90;
  const memW = 280;
  const memH = 290;
  const members = [
    { user: FIXTURES.user, role: 'Owner', checked: true },
    { user: MEMBER_MAYA, role: 'Editor', checked: true },
    { user: MEMBER_BUDI, role: 'Editor', checked: false },
    { user: MEMBER_SITI, role: 'Viewer', checked: false },
  ];
  const memChildren = [
    rect('Mem BG', 0, 0, memW, memH, { fill: '#FFFFFF', cornerRadius: 10, effects: SHADOWS.popover }),
    text('Mem Title', 16, 14, 'Assignees', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Mem Sub', 16, 36, 'Board members only', { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
    line('Div', 0, 58, memW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    rect('Search', 16, 68, memW - 32, 32, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
    text('Search PH', 26, 75, 'Search board members...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
  ];
  members.forEach((m, i) => {
    const ry = 112 + i * 42;
    if (m.checked) {
      memChildren.push(rect(`Row ${i}`, 12, ry, memW - 24, 36, { fill: '#F0FDF9', cornerRadius: 6 }));
    }
    memChildren.push(
      drawAvatar(18, ry + 5, { initials: m.user.initials, color: m.user.color, size: 26 }),
      text(`Name ${i}`, 52, ry + 9, `${m.user.name} (${m.role})`, { ...TYPOGRAPHY.body, fontSize: 12.5 }, { fill: COLORS.text.primary }),
      ...(m.checked ? [text(`Tick ${i}`, memW - 30, ry + 9, '✓', TYPOGRAPHY.control, { fill: COLORS.brand.primary })] : []),
    );
  });

  // Due Date Popover (anchored cleanly below Assignees popover, zero overlap!)
  const dueX = 944;
  const dueY = 320;
  const dueW = 280;
  const dueH = 382;
  const dueChildren = [
    rect('Due BG', 0, 0, dueW, dueH, { fill: '#FFFFFF', cornerRadius: 10, effects: SHADOWS.popover }),
    text('Due Title', 16, 14, 'Due Date', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Due Close', dueW - 28, 12, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
    line('Div', 0, 44, dueW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Month', 16, 56, '‹   December 2026   ›', { ...TYPOGRAPHY.control, fontWeight: 600 }, {
      width: dueW - 32,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.primary,
    }),
    // Calendar grid header
    text('Weekdays', 16, 84, 'Su   Mo   Tu   We   Th   Fr   Sa', { ...TYPOGRAPHY.mono, fontSize: 11 }, {
      width: dueW - 32,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.muted,
    }),
  ];

  // Compact calendar 5 rows x 7 cols
  for (let day = 1; day <= 31; day++) {
    const idx = day + 1; // Dec 1 = Tue
    const col = idx % 7;
    const row = Math.floor(idx / 7);
    const dx = 22 + col * 34;
    const dy = 106 + row * 26;
    const selected = day === 27;
    if (selected) {
      dueChildren.push(ellipse('Selected Day', dx - 2, dy - 2, 24, 24, { fill: COLORS.brand.primary }));
    }
    dueChildren.push(
      text(`Day ${day}`, dx, dy + 2, String(day), { ...TYPOGRAPHY.micro, fontSize: 11 }, {
        width: 20,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: selected ? '#FFFFFF' : COLORS.text.primary,
      }),
    );
  }

  dueChildren.push(
    rect('Date Input', 16, 248, 140, 32, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
    text('Date Val', 26, 256, '2026-12-27', TYPOGRAPHY.mono, { fill: COLORS.text.primary }),
    rect('Time Input', 166, 248, 98, 32, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
    text('Time Val', 178, 256, '17:00', TYPOGRAPHY.mono, { fill: COLORS.text.primary }),

    rect('Completed Check', 16, 294, 16, 16, { fill: COLORS.brand.primary, cornerRadius: 4 }),
    text('Completed Tick', 19, 294, '✓', { ...TYPOGRAPHY.micro, fontSize: 11 }, { fill: '#FFFFFF' }),
    text('Completed Label', 40, 293, 'Mark as completed', TYPOGRAPHY.body, { fill: COLORS.text.primary }),

    drawButton(16, 332, 'Save', { variant: 'primary', width: 120, height: 34 }),
    drawButton(146, 332, 'Remove', { variant: 'ghost', width: 118, height: 34 }),
  );

  const left = [
    drawMetadataStrip(28, 68),
    text('Desc Header', 28, 138, '≡  Description', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    rect('Desc Box', 28, 170, 612, 56, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
    text('Desc Body', 42, 180, 'Reading Designing Interfaces and documenting reusable layout patterns for Donezo v1.', TYPOGRAPHY.body, {
      width: 584,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),
    drawChecklistSection(28, 250),
  ];

  return frame('04.4 Assignees & Due Date Popovers', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left, {
      activeSidebarBtn: 'due',
      overlayPopovers: [
        groupFrame('Popover / Assignees', memX, memY, memW, memH, memChildren),
        groupFrame('Popover / Due Date', dueX, dueY, dueW, dueH, dueChildren),
      ],
    }),
  ]);
}

function buildCommentsTabFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const comments = [
    {
      author: FIXTURES.user,
      time: '2 hours ago',
      body: 'Chapter 3 covers Access Control and Navigation menus — let\'s keep the top header flat for Donezo.',
      canEdit: true,
      canDelete: true,
    },
    {
      author: MEMBER_MAYA,
      time: 'Yesterday',
      body: 'Added the **Layout Grid Spec** linked card to Chapter 4 so we can track the responsive breakpoints separately.',
      canEdit: false,
      canDelete: true,
    },
    {
      author: FIXTURES.user,
      time: '3 days ago',
      body: 'Book reference: Designing Interfaces 2nd Ed by Jenifer Tidwell.',
      canEdit: true,
      canDelete: true,
    },
  ];

  const left = [
    drawMetadataStrip(28, 68),
    drawCardTabs(28, 138, 'comments', 3),
    // Composer
    rect('Composer Box', 28, 190, 612, 92, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Composer PH', 42, 202, 'Write a comment (Markdown supported)...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
    line('Composer Div', 28, 240, 612, { stroke: COLORS.border.light, strokeWeight: 1 }),
    drawButton(40, 247, 'Post comment', { variant: 'primary', width: 116, height: 30 }),
    text('Offline Hint', 170, 254, 'Works offline — queued until synced', { ...TYPOGRAPHY.micro, fontWeight: 400 }, {
      fill: COLORS.text.secondary,
    }),
  ];

  let cy = 304;
  comments.forEach((c, idx) => {
    const ch = 104;
    left.push(
      rect(`Comment BG ${idx}`, 28, cy, 612, ch, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
      drawAvatar(42, cy + 14, { initials: c.author.initials, color: c.author.color, size: 28 }),
      text(`C Author ${idx}`, 82, cy + 14, c.author.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
      text(`C Time ${idx}`, 186, cy + 16, c.time, TYPOGRAPHY.micro, { fill: COLORS.text.muted, fontWeight: 400 }),
      text(`C Body ${idx}`, 82, cy + 38, c.body, TYPOGRAPHY.body, {
        width: 540,
        textAutoResize: 'height',
        fill: COLORS.text.primary,
      }),
      ...(c.canEdit ? [text(`C Edit ${idx}`, 552, cy + ch - 24, 'Edit', TYPOGRAPHY.micro, { fill: COLORS.text.secondary })] : []),
      ...(c.canDelete ? [text(`C Del ${idx}`, 588, cy + ch - 24, 'Delete', TYPOGRAPHY.micro, { fill: COLORS.status.danger })] : []),
    );
    cy += ch + 14;
  });

  return frame('04.5 Comments Tab', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left, { joined: true }),
  ]);
}

function buildActionsTabFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const events = [
    { actor: FIXTURES.user, text: 'Andita Fahmi completed task "Chapter 3: Getting Around"', time: '15 minutes ago' },
    { actor: MEMBER_MAYA, text: 'Maya Pratama attached label BOOK', time: '1 hour ago' },
    { actor: FIXTURES.user, text: 'Andita Fahmi moved this card from Triage to In Progress', time: '2 hours ago' },
    { actor: MEMBER_MAYA, text: 'Maya Pratama joined this card', time: '3 hours ago' },
    { actor: FIXTURES.user, text: 'Andita Fahmi set due date to Dec 27, 2026', time: 'Yesterday' },
    { actor: FIXTURES.user, text: 'Andita Fahmi created this card in Triage', time: '3 days ago' },
  ];

  const left = [
    drawMetadataStrip(28, 68),
    drawCardTabs(28, 138, 'actions', 3),
    rect('Retention Banner', 28, 190, 612, 34, {
      fill: '#F0FDF9',
      stroke: '#99F6E4',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Retention Text', 42, 199, 'Showing recent card activity from board_events (30-day retention)', {
      ...TYPOGRAPHY.micro,
      fontWeight: 500,
    }, { fill: '#115E59' }),
  ];

  events.forEach((ev, idx) => {
    const ey = 242 + idx * 66;
    left.push(
      drawAvatar(28, ey + 6, { initials: ev.actor.initials, color: ev.actor.color, size: 28 }),
      text(`Ev Text ${idx}`, 68, ey + 4, ev.text, TYPOGRAPHY.body, { fill: COLORS.text.primary }),
      text(`Ev Time ${idx}`, 68, ey + 26, ev.time, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.muted }),
      ...(idx < events.length - 1 ? [line(`Ev Div ${idx}`, 28, ey + 54, 612, { stroke: '#EDF2F7', strokeWeight: 1 })] : []),
    );
  });

  return frame('04.6 Actions History Tab', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawCardModalShell(width, height, left, { joined: true }),
  ]);
}

export function buildCardDetailPage() {
  const step = GEOMETRY.desktop.width + GEOMETRY.desktop.gap;
  return {
    name: '04 Card Detail',
    background: '#102A27',
    frames: [
      buildOverviewFrame(0),
      buildMarkdownEditorFrame(step),
      buildLabelsPopoverFrame(step * 2),
      buildAssigneesDuePopoversFrame(step * 3),
      buildCommentsTabFrame(step * 4),
      buildActionsTabFrame(step * 5),
    ],
  };
}
