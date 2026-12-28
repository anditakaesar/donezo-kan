// Page 06: Mobile Responsive (06.1 Login, 06.2 Projects, 06.3 Board, 06.4 Card Detail Sheet)

import { COLORS, LIST_PRESETS, LABEL_PRESETS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text, SHADOWS } from '../figcraft-dsl.mjs';
import {
  drawAvatar,
  drawAvatarStack,
  drawBadge,
  drawLabelPill,
  drawDueChip,
  drawButton,
  drawKanbanCard,
} from '../components.mjs';

const MEMBER_MAYA = { name: 'Maya Pratama', initials: 'MP', color: '#2563EB' };

function drawMobileTopBar(width, title, { variant = 'app', back = false } = {}) {
  const h = GEOMETRY.topBarHeight;
  const bg = variant === 'board' ? COLORS.bg.topbarBoard : COLORS.bg.topbarApp;
  return groupFrame('Mobile TopBar', 0, 0, width, h, [
    rect('BG', 0, 0, width, h, { fill: bg }),
    line('Div', 0, h - 1, width, { stroke: '#FFFFFF18', strokeWeight: 1 }),
    ...(back
      ? [text('Back Title', 16, 16, `←  ${title}`, { ...TYPOGRAPHY.control, fontSize: 15, fontWeight: 600 }, { fill: COLORS.text.inverse })]
      : [
          rect('Logo Tile', 16, 12, 28, 28, { fill: COLORS.brand.primary, cornerRadius: 7 }),
          rect('L1', 22, 18, 4, 16, { fill: '#FFFFFF', cornerRadius: 1.5 }),
          rect('L2', 28, 18, 4, 11, { fill: COLORS.brand.accentTeal, cornerRadius: 1.5 }),
          rect('L3', 34, 18, 4, 14, { fill: '#FFFFFF', cornerRadius: 1.5 }),
          text('Title', 54, 15, title, { ...TYPOGRAPHY.h2, fontSize: 16 }, { fill: COLORS.text.inverse }),
        ]),
    // Compact Sync Dot
    rect('Sync Dot Pill', width - 116, 13, 26, 26, { fill: '#163B35', stroke: '#255B54', strokeWeight: 1, cornerRadius: 999 }),
    ellipse('Sync Dot', width - 107, 22, 8, 8, { fill: COLORS.status.synced }),
    // Bell
    rect('Bell BG', width - 82, 11, 30, 30, { fill: '#FFFFFF12', cornerRadius: 6 }),
    text('Bell', width - 73, 17, '🔔', { ...TYPOGRAPHY.control, fontSize: 12 }, { fill: COLORS.text.inverse }),
    ellipse('Unread', width - 62, 11, 12, 12, { fill: COLORS.status.danger }),
    text('Unread N', width - 62, 11, '3', { ...TYPOGRAPHY.micro, fontSize: 8.5, lineHeight: 11 }, { width: 12, textAutoResize: 'none', textAlign: 'center', fill: '#FFFFFF' }),
    // Avatar
    drawAvatar(width - 44, 11, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 30 }),
  ]);
}

function buildMobileLoginFrame(x) {
  const { width, height } = GEOMETRY.mobile;
  const cardW = 350;
  const pad = 24;
  const innerW = cardW - pad * 2;
  const cardH = 446;
  const cardY = Math.round((height - cardH) / 2) - 10;

  return frame('06.1 Mobile Login', x, 0, width, height, { fill: '#102A27' }, [
    rect('Gradient BG', 0, 0, width, height, {
      fills: [{ type: 'linearGradient', stops: ['#0D2421', '#163A36'] }],
    }),
    rect('Sil 1', -40, 80, 160, 420, { fill: '#FFFFFF08', cornerRadius: 12 }),
    rect('Sil 2', 270, 280, 160, 420, { fill: '#4FD1C50A', cornerRadius: 12 }),

    groupFrame('Mobile Auth Card', 20, cardY, cardW, cardH, [
      rect('Surface', 0, 0, cardW, cardH, { fill: '#FFFFFF', cornerRadius: 12, effects: SHADOWS.modal }),
      rect('Logo Tile', Math.round((cardW - 44) / 2), 28, 44, 44, { fill: COLORS.bg.topbarBoard, cornerRadius: 10 }),
      rect('B1', Math.round((cardW - 44) / 2) + 10, 38, 6, 24, { fill: '#FFFFFF', cornerRadius: 2 }),
      rect('B2', Math.round((cardW - 44) / 2) + 19, 38, 6, 16, { fill: COLORS.brand.accentTeal, cornerRadius: 2 }),
      rect('B3', Math.round((cardW - 44) / 2) + 28, 38, 6, 21, { fill: '#FFFFFF', cornerRadius: 2 }),

      text('Heading', pad, 86, 'Sign in to Donezo', { ...TYPOGRAPHY.h1, fontSize: 21 }, {
        width: innerW,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.primary,
      }),
      text('Sub', pad, 118, 'Enter your email and password to continue.', TYPOGRAPHY.body, {
        width: innerW,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),

      // Touch-friendly 44px Email input
      text('Email Label', pad, 158, 'Email', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      rect('Email Box', pad, 178, innerW, 44, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
      text('Email Val', pad + 12, 190, 'andita@example.com', TYPOGRAPHY.body, { fill: COLORS.text.primary }),

      // Touch-friendly 44px Password input
      text('Pass Label', pad, 238, 'Password', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      rect('Pass Box', pad, 258, innerW, 44, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
      text('Pass Val', pad + 12, 270, '••••••••••••', TYPOGRAPHY.body, { fill: COLORS.text.primary }),
      rect('Show BG', pad + innerW - 54, 269, 44, 22, { fill: COLORS.surface.subtle, cornerRadius: 4 }),
      text('Show', pad + innerW - 54, 273, 'Show', { ...TYPOGRAPHY.micro, fontSize: 10.5 }, {
        width: 44,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),

      drawButton(pad, 324, 'Sign in →', { variant: 'primary', width: innerW, height: 44 }),
      text('Hint', pad, 384, 'Need an account? Contact your workspace admin.', { ...TYPOGRAPHY.micro, fontWeight: 400, lineHeight: 17 }, {
        width: innerW,
        textAutoResize: 'height',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),
    ]),
  ]);
}

function buildMobileProjectsFrame(x) {
  const { width, height } = GEOMETRY.mobile;
  const tiles = [
    {
      title: 'Personal Workspace',
      desc: 'Learning roadmap, side projects, and weekly reading lists.',
      boards: 4,
      role: 'Owner',
      roleVar: 'owner',
      accent: COLORS.brand.primary,
    },
    {
      title: 'Product Engineering',
      desc: 'Donezo v1 release tracking, sync engine QA, and deployment tasks.',
      boards: 3,
      role: 'Admin',
      roleVar: 'admin',
      accent: '#3B82F6',
    },
    {
      title: 'Client Delivery',
      desc: 'Freelance milestones, design handoffs, and client feedback boards.',
      boards: 2,
      role: 'Member',
      roleVar: 'editor',
      accent: '#8B5CF6',
    },
  ];

  const children = [
    drawMobileTopBar(width, 'Projects', { variant: 'app' }),
    // Search + + New
    rect('Search BG', 16, 68, 270, 44, { fill: COLORS.bg.topbarApp, stroke: COLORS.border.dark, strokeWeight: 1, cornerRadius: 8 }),
    text('Search PH', 30, 80, 'Search projects...', TYPOGRAPHY.body, { fill: COLORS.text.inverseMuted }),
    drawButton(296, 68, '+ New', { variant: 'primary', width: 78, height: 44 }),
  ];

  let ty = 128;
  tiles.forEach((t, idx) => {
    const th = 148;
    children.push(
      groupFrame(`Mobile Tile ${idx}`, 16, ty, 358, th, [
        rect('BG', 0, 0, 358, th, { fill: COLORS.bg.tile, stroke: COLORS.bg.tileBorder, strokeWeight: 1, cornerRadius: 10, clip: true }),
        rect('Accent', 0, 0, 358, 4, { fill: t.accent }),
        text('Name', 16, 16, t.title, TYPOGRAPHY.h2, { fill: COLORS.text.inverse }),
        text('Desc', 16, 42, t.desc, TYPOGRAPHY.body, { width: 326, textAutoResize: 'height', fill: COLORS.text.inverseMuted }),
        line('Div', 16, 98, 326, { stroke: '#FFFFFF12', strokeWeight: 1 }),
        rect('Boards Pill', 16, 110, 74, 22, { fill: '#163A36', stroke: '#255B54', strokeWeight: 1, cornerRadius: 999 }),
        text('Boards Text', 16, 114, `${t.boards} boards`, TYPOGRAPHY.micro, { width: 74, textAutoResize: 'none', textAlign: 'center', fill: COLORS.brand.accentTeal }),
        drawBadge(98, 110, t.role, t.roleVar),
      ]),
    );
    ty += th + 14;
  });

  children.push(
    rect('Create Project Dashed', 16, ty, 358, 56, {
      fill: '#22282F66',
      stroke: '#3A4450',
      strokeWeight: 1.5,
      dashes: [6, 4],
      cornerRadius: 10,
    }),
    text('Create Label', 16, ty + 18, '+ Create project', TYPOGRAPHY.control, {
      width: 358,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.inverseMuted,
    }),
  );

  return frame('06.2 Mobile Projects', x, 0, width, height, { fill: COLORS.bg.projects }, children);
}

function buildMobileBoardFrame(x) {
  const { width, height } = GEOMETRY.mobile;
  const tabY = GEOMETRY.topBarHeight;
  const filterY = tabY + 42;
  const colY = filterY + 54;
  const listPreset = LIST_PRESETS[1]; // Warm Stone (In Progress)

  return frame('06.3 Mobile Board', x, 0, width, height, { fill: COLORS.bg.board }, [
    drawMobileTopBar(width, 'Personal Workspace', { variant: 'board', back: true }),
    // Mobile Board Tabs
    rect('Tabs BG', 0, tabY, width, 42, { fill: COLORS.bg.tabbar }),
    line('Tabs Div', 0, tabY + 41, width, { stroke: '#FFFFFF16', strokeWeight: 1 }),
    rect('Tab Active', 12, tabY + 6, 110, 36, { fill: COLORS.bg.tabActive, cornerRadius: [6, 6, 0, 0] }),
    text('Tab 1', 26, tabY + 14, 'Get To Work', TYPOGRAPHY.control, { fill: '#FFFFFF' }),
    rect('Tab Line', 12, tabY + 39, 110, 3, { fill: COLORS.brand.accentTeal }),
    text('Tab 2', 138, tabY + 14, 'Portfolio Site', TYPOGRAPHY.control, { fill: COLORS.text.inverseMuted }),
    text('Tab 3', 248, tabY + 14, 'Job Apply', TYPOGRAPHY.control, { fill: COLORS.text.inverseMuted }),

    // Mobile Filter & List Switcher Row
    rect('Filter Icon Btn', 16, filterY + 8, 36, 36, { fill: '#FFFFFF14', cornerRadius: 8 }),
    text('Filter Icon', 16, filterY + 17, 'Filter', { ...TYPOGRAPHY.micro, fontSize: 10 }, { width: 36, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.inverse }),
    rect('Search Icon Btn', 58, filterY + 8, 36, 36, { fill: '#FFFFFF14', cornerRadius: 8 }),
    text('Search Icon', 58, filterY + 17, 'Find', { ...TYPOGRAPHY.micro, fontSize: 10 }, { width: 36, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.inverse }),

    // List Switcher Pills
    rect('Pill Triage', 104, filterY + 10, 72, 32, { fill: '#FFFFFF12', cornerRadius: 999 }),
    text('Pill Triage T', 104, filterY + 19, 'Triage (4)', { ...TYPOGRAPHY.micro, fontSize: 11 }, { width: 72, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.inverseMuted }),
    rect('Pill Progress', 184, filterY + 10, 102, 32, { fill: '#FFFFFF', cornerRadius: 999 }),
    text('Pill Progress T', 184, filterY + 19, 'In Progress (2)', { ...TYPOGRAPHY.micro, fontSize: 11 }, { width: 102, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.primary }),
    rect('Pill Blocked', 294, filterY + 10, 82, 32, { fill: '#FFFFFF12', cornerRadius: 999 }),
    text('Pill Blocked T', 294, filterY + 19, 'Blocked (1)', { ...TYPOGRAPHY.micro, fontSize: 11 }, { width: 82, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.inverseMuted }),

    // Single Focused Kanban Column (358px wide)
    groupFrame('Focused Mobile List', 16, colY, 358, 410, [
      rect('Column BG', 0, 0, 358, 410, { fill: listPreset.fill, cornerRadius: 12 }),
      ellipse('Dot', 16, 19, 10, 10, { fill: listPreset.dot }),
      text('List Title', 32, 14, 'In Progress · 2', TYPOGRAPHY.listHeader, { fill: COLORS.text.primary }),
      text('Dots', 326, 13, '···', TYPOGRAPHY.h2, { fill: COLORS.text.secondary }),

      drawKanbanCard(12, 48, {
        title: 'Learn basics of User Interface',
        labels: [LABEL_PRESETS[1], LABEL_PRESETS[4]],
        checklist: { done: 3, total: 11 },
        due: { label: '✓ Dec 27', variant: 'completed' },
        hasDescription: true,
        commentsCount: 3,
        assignees: [FIXTURES.user, MEMBER_MAYA],
        width: 334,
      }),
      drawKanbanCard(12, 194, {
        title: 'Document responsive mobile breakpoints for Donezo v1',
        labels: [LABEL_PRESETS[6]],
        due: { label: 'Tomorrow', variant: 'soon' },
        assignees: [FIXTURES.user],
        width: 334,
      }),

      drawButton(12, 348, '+ Add card', { variant: 'primary', width: 334, height: 44 }),
    ]),
  ]);
}

function buildMobileCardDetailFrame(x) {
  const { width, height } = GEOMETRY.mobile;
  const sheetY = 48;
  const sheetH = height - sheetY;
  const pad = 20;
  const innerW = width - pad * 2;

  const quickChips = ['+ Label', '+ Member', 'Due', '+ Task', 'Delete'];
  const chipNodes = [];
  let cx = pad;
  quickChips.forEach((c) => {
    const cw = c.length * 6.5 + 22;
    const isDanger = c === 'Delete';
    chipNodes.push(
      rect(`Chip ${c}`, cx, 126, cw, 32, {
        fill: isDanger ? '#FEF2F2' : COLORS.surface.subtle,
        stroke: isDanger ? '#FECACA' : COLORS.border.light,
        strokeWeight: 1,
        cornerRadius: 8,
      }),
      text(`Chip T ${c}`, cx, 134, c, TYPOGRAPHY.micro, {
        width: cw,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: isDanger ? COLORS.status.danger : COLORS.text.primary,
      }),
    );
    cx += cw + 8;
  });

  const tasks = [
    { done: true, label: 'Chapter 3: Getting Around', y: 374, h: 40 },
    { done: false, label: 'Chapter 4: Organizing the Page', linked: true, y: 418, h: 68 },
    { done: false, label: 'Chapter 5: Lists of Things', y: 494, h: 40 },
  ];
  const taskNodes = [];
  tasks.forEach((t, i) => {
    const ty = t.y;
    taskNodes.push(
      rect(`Row ${i}`, pad, ty, innerW, t.h, { fill: i === 1 ? '#F8FAFC' : '#FFFFFF', cornerRadius: 6 }),
      rect(`Chk ${i}`, pad + 6, ty + 11, 18, 18, {
        fill: t.done ? COLORS.brand.primary : '#FFFFFF',
        stroke: t.done ? COLORS.brand.primary : '#CBD5E1',
        strokeWeight: 1.5,
        cornerRadius: 4,
      }),
      ...(t.done ? [text(`Tck ${i}`, pad + 10, ty + 12, '✓', { ...TYPOGRAPHY.micro, fontSize: 11 }, { fill: '#FFFFFF' })] : []),
      text(`Txt ${i}`, pad + 32, ty + 10, t.label, TYPOGRAPHY.body, {
        fill: t.done ? COLORS.text.muted : COLORS.text.primary,
        ...(t.done ? { textDecoration: 'strikethrough' } : {}),
      }),
    );
  });

  return frame('06.4 Mobile Card Detail Sheet', x, 0, width, height, { fill: COLORS.bg.topbarBoard }, [
    drawMobileTopBar(width, 'Personal Workspace', { variant: 'board', back: true }),
    rect('Scrim', 0, 0, width, height, { fill: COLORS.bg.scrim }),
    groupFrame('Bottom Sheet', 0, sheetY, width, sheetH, [
      rect('Sheet BG', 0, 0, width, sheetH, {
        fill: '#FFFFFF',
        cornerRadius: [16, 16, 0, 0],
        effects: SHADOWS.modal,
      }),
      rect('Drag Handle', Math.round((width - 44) / 2), 10, 44, 4, { fill: '#CBD5E1', cornerRadius: 999 }),

      // Header Row
      rect('List Pill', pad, 26, 114, 30, { fill: COLORS.surface.subtle, stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 6 }),
      text('List Text', pad + 12, 33, 'In Progress ▾', TYPOGRAPHY.micro, { fill: COLORS.text.primary }),
      rect('Close Btn', width - pad - 32, 24, 32, 32, { fill: COLORS.surface.subtle, cornerRadius: 6 }),
      text('Close X', width - pad - 22, 29, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),

      // Title
      text('Title', pad, 68, 'LEARN BASICS OF USER INTERFACE', { ...TYPOGRAPHY.h1, fontSize: 18, lineHeight: 24 }, {
        width: innerW,
        textAutoResize: 'height',
        fill: COLORS.text.primary,
      }),

      ...chipNodes,

      // Metadata row
      drawLabelPill(pad, 174, 'LEARN', LABEL_PRESETS[1].color, { textColor: LABEL_PRESETS[1].textColor, compact: true }),
      drawLabelPill(pad + 58, 174, 'BOOK', LABEL_PRESETS[4].color, { textColor: LABEL_PRESETS[4].textColor, compact: true }),
      drawDueChip(pad + 112, 172, '☑ Dec 27', 'completed'),
      drawAvatarStack(width - pad - 48, 171, [FIXTURES.user, MEMBER_MAYA], { size: 24 }),

      // Description
      text('Desc Header', pad, 214, 'Description', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
      text('Desc Edit', width - pad - 30, 216, 'Edit', TYPOGRAPHY.micro, { fill: COLORS.brand.primary }),
      rect('Desc Box', pad, 242, innerW, 58, { fill: COLORS.surface.subtle, cornerRadius: 8 }),
      text('Desc Text', pad + 12, 250, 'Reading Designing Interfaces and documenting reusable layout patterns.', TYPOGRAPHY.body, {
        width: innerW - 24,
        textAutoResize: 'height',
        fill: COLORS.text.primary,
      }),

      // Checklist
      text('Checklist Title', pad, 318, 'Chapters (3/11)', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
      rect('Track', pad, 348, innerW, 6, { fill: '#E2E8F0', cornerRadius: 99 }),
      rect('Fill', pad, 348, 96, 6, { fill: COLORS.brand.action, cornerRadius: 99 }),
      ...taskNodes,

      // Linked Card Chip inside row 2
      rect('Linked Chip', pad + 32, 456, 170, 22, { fill: '#E6F4F1', stroke: '#99D5C9', strokeWeight: 1, cornerRadius: 999 }),
      text('Linked Text', pad + 32, 460, '↗ Card: Layout Grid Spec', { ...TYPOGRAPHY.micro, fontSize: 10.5 }, {
        width: 170,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: '#115E59',
      }),

      // Sticky bottom Comments bar
      rect('Sticky Footer', 0, sheetH - 108, width, 108, { fill: '#FFFFFF' }),
      line('Sticky Div', 0, sheetH - 108, width, { stroke: COLORS.border.light, strokeWeight: 1 }),
      text('Tab Comments', pad, sheetH - 96, 'Comments (3)', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
      rect('Tab Bar', pad, sheetH - 72, 92, 2.5, { fill: COLORS.brand.primary }),
      text('Tab Actions', pad + 114, sheetH - 96, 'Actions', TYPOGRAPHY.control, { fill: COLORS.text.secondary }),
      rect('Comment Input', pad, sheetH - 58, innerW - 68, 44, { fill: '#FFFFFF', stroke: COLORS.border.light, strokeWeight: 1, cornerRadius: 8 }),
      text('Comment PH', pad + 12, sheetH - 46, 'Write a comment...', TYPOGRAPHY.body, { fill: COLORS.text.muted }),
      drawButton(width - pad - 60, sheetH - 58, 'Post', { variant: 'primary', width: 60, height: 44 }),
    ]),
  ]);
}

export function buildMobileResponsivePage() {
  const step = GEOMETRY.mobile.width + GEOMETRY.mobile.gap;
  return {
    name: '06 Mobile Responsive',
    background: '#102A27',
    frames: [
      buildMobileLoginFrame(0),
      buildMobileProjectsFrame(step),
      buildMobileBoardFrame(step * 2),
      buildMobileCardDetailFrame(step * 3),
    ],
  };
}
