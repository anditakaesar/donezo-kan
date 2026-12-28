// Page 00: Design System (00.1 Foundations + 00.2 Core Components Library)

import { COLORS, LIST_PRESETS, LABEL_PRESETS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text, SHADOWS } from '../figcraft-dsl.mjs';
import {
  drawBrandLogo,
  drawAvatar,
  drawAvatarStack,
  drawSyncPill,
  drawBadge,
  drawLabelPill,
  drawDueChip,
  drawButton,
  drawInput,
  drawTopBar,
  drawBoardTabs,
  drawKanbanCard,
} from '../components.mjs';

function sectionHeader(x, y, title) {
  return text(`Section / ${title}`, x, y, title, {
    ...TYPOGRAPHY.micro,
    fontSize: 11,
    letterSpacing: 0.6,
  }, { fill: COLORS.text.secondary });
}

function drawSwatchCard(x, y, width, height, { name, hex, fill, lightText = false, border = null }) {
  return groupFrame(`Swatch / ${name}`, x, y, width, height, [
    rect('Card BG', 0, 0, width, height, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    rect('Color Block', 6, 6, width - 12, height - 44, {
      fill,
      ...(border ? { stroke: border, strokeWeight: 1 } : {}),
      cornerRadius: 6,
    }),
    text('Token', 10, height - 33, name, { ...TYPOGRAPHY.micro, fontSize: 11 }, { fill: COLORS.text.primary }),
    text('Hex', 10, height - 18, hex, { ...TYPOGRAPHY.mono, fontSize: 10.5 }, { fill: COLORS.text.secondary }),
  ]);
}

function buildFoundationsArtboard() {
  const { width, height } = GEOMETRY.designSystem;
  const children = [
    // Banner
    rect('Header Banner', 0, 0, width, 112, { fill: COLORS.bg.topbarBoard }),
    drawBrandLogo(48, 40, { darkBg: true, scale: 1.15 }),
    text('Title', 228, 24, 'Donezo Kanban — Design System v1', TYPOGRAPHY.display, { fill: '#FFFFFF' }),
    text('Subtitle', 228, 62, 'Donezo Design System · Strictly Aligned to schema.dbml', TYPOGRAPHY.body, {
      fill: COLORS.text.inverseMuted,
    }),
    rect('Version Pill', width - 184, 40, 136, 30, {
      fill: '#1D4A45',
      stroke: '#4FD1C566',
      strokeWeight: 1,
      cornerRadius: 999,
    }),
    text('Version Text', width - 184, 47, 'v1.0 · FigCraft', TYPOGRAPHY.micro, {
      width: 136,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.brand.accentTeal,
    }),
  ];

  // 1. Dark Workspace Surfaces
  children.push(sectionHeader(48, 136, '1. DARK WORKSPACE SURFACES'));
  const darkSwatches = [
    { name: 'bg.projects', hex: COLORS.bg.projects, fill: COLORS.bg.projects },
    { name: 'bg.board', hex: COLORS.bg.board, fill: COLORS.bg.board },
    { name: 'bg.topbar.board', hex: COLORS.bg.topbarBoard, fill: COLORS.bg.topbarBoard },
    { name: 'bg.tabbar', hex: COLORS.bg.tabbar, fill: COLORS.bg.tabbar },
    { name: 'bg.tile', hex: COLORS.bg.tile, fill: COLORS.bg.tile },
  ];
  darkSwatches.forEach((s, i) => {
    children.push(drawSwatchCard(48 + i * 184, 158, 172, 92, s));
  });

  // 2. Light Surfaces, Borders & Text
  children.push(sectionHeader(48, 272, '2. LIGHT SURFACES, BORDERS & TEXT'));
  const lightSwatches = [
    { name: 'surface.modal', hex: COLORS.surface.modal, fill: COLORS.surface.modal, border: COLORS.border.light },
    { name: 'surface.subtle', hex: COLORS.surface.subtle, fill: COLORS.surface.subtle, border: COLORS.border.light },
    { name: 'border.light', hex: COLORS.border.light, fill: COLORS.border.light },
    { name: 'text.primary', hex: COLORS.text.primary, fill: COLORS.text.primary },
    { name: 'text.secondary', hex: COLORS.text.secondary, fill: COLORS.text.secondary },
    { name: 'text.muted', hex: COLORS.text.muted, fill: COLORS.text.muted },
  ];
  lightSwatches.forEach((s, i) => {
    children.push(drawSwatchCard(48 + i * 154, 294, 142, 92, s));
  });

  // 3. Brand & Semantic Status
  children.push(sectionHeader(48, 408, '3. BRAND & SEMANTIC STATUS'));
  const brandSwatches = [
    { name: 'brand.primary', hex: COLORS.brand.primary, fill: COLORS.brand.primary },
    { name: 'brand.action', hex: COLORS.brand.action, fill: COLORS.brand.action },
    { name: 'status.synced', hex: COLORS.status.synced, fill: COLORS.status.synced },
    { name: 'status.syncing', hex: COLORS.status.syncing, fill: COLORS.status.syncing },
    { name: 'status.offline', hex: COLORS.status.offline, fill: COLORS.status.offline },
    { name: 'status.danger', hex: COLORS.status.danger, fill: COLORS.status.danger },
  ];
  brandSwatches.forEach((s, i) => {
    children.push(drawSwatchCard(48 + i * 154, 430, 142, 92, s));
  });

  // 4. List Column Presets
  children.push(sectionHeader(48, 544, '4. LIST COLUMN PRESETS (lists.color)'));
  LIST_PRESETS.forEach((p, i) => {
    const px = 48 + i * 154;
    children.push(
      groupFrame(`List Preset / ${p.name}`, px, 566, 142, 108, [
        rect('Card BG', 0, 0, 142, 108, {
          fill: '#FFFFFF',
          stroke: COLORS.border.light,
          strokeWeight: 1,
          cornerRadius: 8,
        }),
        rect('Column Tint', 6, 6, 130, 58, {
          fill: p.fill,
          cornerRadius: 6,
        }),
        ellipse('Dot', 16, 18, 9, 9, { fill: p.dot }),
        text('Sample List', 30, 14, p.sampleList, { ...TYPOGRAPHY.micro, fontSize: 11.5 }, {
          fill: COLORS.text.primary,
        }),
        rect('Mini Card', 14, 36, 114, 20, { fill: '#FFFFFF', cornerRadius: 4 }),
        text('Preset Name', 10, 72, p.name, { ...TYPOGRAPHY.micro, fontSize: 11 }, { fill: COLORS.text.primary }),
        text('Preset Hex', 10, 88, `${p.fill} · ${p.dot}`, { ...TYPOGRAPHY.mono, fontSize: 9.5 }, {
          fill: COLORS.text.secondary,
        }),
      ]),
    );
  });

  // 5. Label Swatch Presets
  children.push(sectionHeader(48, 698, '5. LABEL SWATCH PRESETS (labels.color)'));
  const labelContainer = groupFrame('Label Presets Box', 48, 720, 912, 98, [
    rect('BG', 0, 0, 912, 98, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
  ]);
  LABEL_PRESETS.forEach((l, i) => {
    const lx = 20 + i * 110;
    labelContainer.children.push(
      drawLabelPill(lx, 20, l.name, l.color, { textColor: l.textColor }),
      text(`Color Name / ${l.name}`, lx, 52, l.colorName, TYPOGRAPHY.micro, { fill: COLORS.text.primary }),
      text(`Hex / ${l.name}`, lx, 68, l.color, { ...TYPOGRAPHY.mono, fontSize: 10.5 }, { fill: COLORS.text.secondary }),
    );
  });
  children.push(labelContainer);

  // 6. Geometry, Radii & Layout Metrics
  children.push(sectionHeader(48, 842, '6. GEOMETRY, RADII & LAYOUT METRICS'));
  const geoBox = groupFrame('Geometry Box', 48, 864, 912, 288, [
    rect('BG', 0, 0, 912, 288, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Radii Label', 24, 20, 'Border Radii', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
  ]);
  const radiiItems = [
    { label: 'Button / Input', val: '6px', r: 6 },
    { label: 'Kanban Card', val: '8px', r: 8 },
    { label: 'Kanban List', val: '10px', r: 10 },
    { label: 'Modal / Drawer', val: '12px', r: 12 },
    { label: 'Status Pill', val: '999px', r: 28 },
  ];
  radiiItems.forEach((item, i) => {
    const rx = 24 + i * 176;
    geoBox.children.push(
      rect(`Radius Box / ${item.label}`, rx, 56, 152, 64, {
        fill: COLORS.surface.subtle,
        stroke: COLORS.brand.primary,
        strokeWeight: 1.5,
        cornerRadius: item.r,
      }),
      text(`Radius Value / ${item.label}`, rx, 72, item.val, TYPOGRAPHY.h2, {
        width: 152,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.primary,
      }),
      text(`Radius Name / ${item.label}`, rx, 94, item.label, TYPOGRAPHY.micro, {
        width: 152,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),
    );
  });

  geoBox.children.push(
    line('Geo Divider', 24, 144, 864, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Metrics Label', 24, 162, 'Standard Frame & Chrome Metrics', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
  );
  const metrics = [
    { k: 'Desktop Artboard', v: '1440 × 900 px' },
    { k: 'Mobile Artboard', v: '390 × 844 px' },
    { k: 'Top Header', v: '52 px' },
    { k: 'Board Tab Strip', v: '42 px' },
    { k: 'Board Toolbar', v: '48 px' },
    { k: 'Kanban Column', v: '292 px (gap 16)' },
  ];
  metrics.forEach((m, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const mx = 24 + col * 292;
    const my = 196 + row * 40;
    geoBox.children.push(
      rect(`Metric Pill / ${m.k}`, mx, my, 272, 30, {
        fill: COLORS.surface.subtle,
        cornerRadius: 6,
      }),
      text(`Metric K / ${m.k}`, mx + 12, my + 8, m.k, TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      text(`Metric V / ${m.k}`, mx + 150, my + 7, m.v, { ...TYPOGRAPHY.mono, fontSize: 11.5 }, {
        fill: COLORS.text.primary,
      }),
    );
  });
  children.push(geoBox);

  // 7. Right Column: Typography Scale
  children.push(sectionHeader(996, 136, '7. TYPOGRAPHY SCALE (INTER + JETBRAINS MONO)'));
  const typeBox = groupFrame('Typography Box', 996, 158, 556, 994, [
    rect('BG', 0, 0, 556, 994, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
  ]);
  const typeSpecimens = [
    { key: 'display', style: TYPOGRAPHY.display, spec: '24 / 32 · 700 Bold', sample: 'Sign in to Donezo' },
    { key: 'h1', style: TYPOGRAPHY.h1, spec: '20 / 28 · 600 SemiBold', sample: 'Personal Workspace' },
    { key: 'h2', style: TYPOGRAPHY.h2, spec: '15 / 22 · 600 SemiBold', sample: 'Board Members & Roles' },
    { key: 'listHeader', style: TYPOGRAPHY.listHeader, spec: '14 / 20 · 600 SemiBold', sample: 'In Progress · 4' },
    { key: 'cardTitle', style: TYPOGRAPHY.cardTitle, spec: '14 / 20 · 600 SemiBold', sample: 'Implement HLC LWW sync' },
    { key: 'body', style: TYPOGRAPHY.body, spec: '13 / 20 · 400 Regular', sample: 'Real-time updates stream over WebSocket with delta catch-up.' },
    { key: 'control', style: TYPOGRAPHY.control, spec: '13 / 18 · 500 Medium', sample: 'Save Changes · + Add a card' },
    { key: 'micro', style: TYPOGRAPHY.micro, spec: '11 / 14 · 600 SemiBold', sample: 'ADD TO CARD · READ-ONLY · URGENT' },
    { key: 'mono', style: TYPOGRAPHY.mono, spec: '12 / 18 · JetBrains Mono', sample: 'https://donezo.app/register?token=inv_9f4a' },
  ];
  let ty = 22;
  typeSpecimens.forEach((item, idx) => {
    typeBox.children.push(
      text(`Token / ${item.key}`, 24, ty, item.key, { ...TYPOGRAPHY.mono, fontWeight: 600 }, {
        fill: COLORS.brand.primary,
      }),
      text(`Spec / ${item.key}`, 160, ty, item.spec, { ...TYPOGRAPHY.mono, fontSize: 11 }, {
        fill: COLORS.text.secondary,
      }),
      text(`Sample / ${item.key}`, 24, ty + 24, item.sample, item.style, {
        width: 508,
        textAutoResize: 'height',
        fill: COLORS.text.primary,
      }),
    );
    ty += item.key === 'body' ? 112 : 98;
    if (idx < typeSpecimens.length - 1) {
      typeBox.children.push(line(`Div / ${item.key}`, 24, ty - 14, 508, { stroke: COLORS.border.light, strokeWeight: 1 }));
    }
  });
  children.push(typeBox);

  return frame('00.1 Foundations — Colors, Typography & Grid', 0, 0, width, height, {
    fill: COLORS.surface.page,
  }, children);
}

function buildComponentsArtboard() {
  const { width, height, gap } = GEOMETRY.designSystem;
  const children = [
    rect('Header Banner', 0, 0, width, 96, { fill: COLORS.bg.topbarBoard }),
    drawBrandLogo(48, 34, { darkBg: true, scale: 1.05 }),
    text('Title', 216, 20, '00.2 Core Components Library', TYPOGRAPHY.h1, { fill: '#FFFFFF' }),
    text('Subtitle', 216, 52, 'Buttons, Inputs, Sync Chrome, Role Badges, Due Chips, Avatars & Kanban Cards', TYPOGRAPHY.body, {
      fill: COLORS.text.inverseMuted,
    }),
  ];

  // Card A: Buttons Matrix
  const btnCard = groupFrame('Section / Buttons Matrix', 48, 124, 740, 300, [
    rect('BG', 0, 0, 740, 300, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Heading', 24, 20, '1. Buttons Matrix', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Row 1 Label', 24, 62, 'DEFAULT VARIANTS', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawButton(24, 86, 'Primary CTA', { variant: 'primary', width: 112 }),
    drawButton(148, 86, 'Secondary', { variant: 'secondary', width: 104 }),
    drawButton(264, 86, 'Outline', { variant: 'outline', width: 92 }),
    drawButton(368, 86, 'Ghost', { variant: 'ghost', width: 78 }),
    drawButton(458, 86, 'Delete', { variant: 'danger', width: 90 }),
    drawButton(560, 86, 'Disabled', { variant: 'primary', width: 96, disabled: true }),

    text('Row 2 Label', 24, 152, 'ICON-LEADING & COMPACT', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawButton(24, 176, '+ New Project', { variant: 'primary', width: 126 }),
    drawButton(162, 176, '✓ Mark Complete', { variant: 'secondary', width: 138 }),
    drawButton(312, 176, '⚙ Preferences', { variant: 'outline', width: 122 }),
    drawButton(446, 176, '× Revoke Invite', { variant: 'danger', width: 134 }),
    drawButton(592, 176, 'Cancel', { variant: 'ghost', width: 84 }),

    rect('Dark Strip', 24, 234, 692, 46, { fill: COLORS.bg.topbarApp, cornerRadius: 8 }),
    drawButton(36, 240, '+ Invite Member', { variant: 'primary', width: 132 }),
    drawButton(180, 240, 'Board Settings', { variant: 'darkGhost', width: 124 }),
  ]);
  children.push(btnCard);

  // Card B: Form Inputs
  const inputCard = groupFrame('Section / Form Inputs', 812, 124, 740, 300, [
    rect('BG', 0, 0, 740, 300, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Heading', 24, 20, '2. Form Inputs (Light & Dark)', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    drawInput(24, 58, {
      label: 'EMAIL ADDRESS (DEFAULT)',
      value: 'andita@donezo.app',
      width: 332,
    }),
    drawInput(384, 58, {
      label: 'BOARD NAME (FOCUSED)',
      value: 'Get To Work',
      state: 'focused',
      width: 332,
    }),
    drawInput(24, 140, {
      label: 'PASSWORD (ERROR)',
      value: '••••••••',
      state: 'error',
      helper: 'Must be at least 12 characters.',
      width: 332,
    }),
    drawInput(384, 140, {
      label: 'INVITED EMAIL (LOCKED)',
      value: 'sarah.chen@company.com',
      state: 'disabled',
      locked: true,
      width: 332,
    }),
    rect('Dark Input Bar', 24, 230, 692, 52, { fill: COLORS.bg.topbarApp, cornerRadius: 8 }),
    drawInput(36, 238, {
      placeholder: '🔍 Search projects, boards, or cards...',
      width: 330,
      dark: true,
    }),
    drawInput(384, 238, {
      placeholder: 'Filter by title or label...',
      width: 316,
      dark: true,
    }),
  ]);
  children.push(inputCard);

  // Card C: Sync Pills, Role Badges, Due Chips
  const statusCard = groupFrame('Section / Sync & Badges', 48, 448, 740, 320, [
    rect('BG', 0, 0, 740, 320, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Heading', 24, 20, '3. Sync Status Pills, Role Badges & Due Date Chips', TYPOGRAPHY.h2, {
      fill: COLORS.text.primary,
    }),
    rect('Dark Topbar Sample', 24, 54, 692, 50, { fill: COLORS.bg.topbarBoard, cornerRadius: 8 }),
    drawSyncPill(38, 66, 'synced'),
    drawSyncPill(134, 66, 'syncing'),
    drawSyncPill(254, 66, 'offline'),
    drawSyncPill(422, 66, 'reconnect'),

    text('Roles Eyebrow', 24, 126, 'RBAC & ACCOUNT STATUS BADGES', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawBadge(24, 148, 'Owner', 'owner'),
    drawBadge(92, 148, 'Admin', 'admin'),
    drawBadge(162, 148, 'Editor', 'editor'),
    drawBadge(232, 148, 'Viewer', 'viewer'),
    drawBadge(306, 148, 'Can Comment', 'canComment'),
    drawBadge(418, 148, 'Active', 'active'),
    drawBadge(488, 148, 'Deactivated', 'deactivated'),

    rect('Viewer Dark Strip', 24, 186, 200, 34, { fill: COLORS.bg.board, cornerRadius: 6 }),
    drawBadge(36, 192, 'Read-Only (Viewer)', 'readonly'),

    text('Due Eyebrow', 24, 240, 'DUE DATE CHIPS (cards.due_date + is_due_completed)', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),
    drawDueChip(24, 264, 'Dec 30', 'neutral'),
    drawDueChip(102, 264, 'Tomorrow', 'soon'),
    drawDueChip(196, 264, 'Dec 24 · Overdue', 'overdue'),
    drawDueChip(334, 264, '✓ Dec 27', 'completed'),
  ]);
  children.push(statusCard);

  // Card D: Avatars & Label Pills
  const avatarCard = groupFrame('Section / Avatars & Labels', 812, 448, 740, 320, [
    rect('BG', 0, 0, 740, 320, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 10,
    }),
    text('Heading', 24, 20, '4. Avatars, Stacks & Label Pills', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Avatar Eyebrow', 24, 58, 'USER AVATARS & OVERFLOW STACK', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawAvatar(24, 84, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 36 }),
    drawAvatar(74, 88, { initials: 'SC', color: '#2563EB', size: 28 }),
    drawAvatar(114, 90, { initials: 'MV', color: '#8B5CF6', size: 24 }),
    drawAvatarStack(176, 86, [FIXTURES.user, ...FIXTURES.teammates], { size: 28, overflow: 2 }),

    text('Labels Eyebrow', 24, 152, 'BOARD LABEL PILLS (STANDARD & COMPACT)', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),
  ]);
  let lx = 24;
  let ly = 178;
  LABEL_PRESETS.forEach((l, i) => {
    const pill = drawLabelPill(lx, ly, l.name, l.color, { textColor: l.textColor });
    avatarCard.children.push(pill);
    lx += pill.width + 10;
    if (i === 3) {
      lx = 24;
      ly += 34;
    }
  });
  let clx = 24;
  LABEL_PRESETS.forEach((l) => {
    const cpill = drawLabelPill(clx, 260, l.name, l.color, { textColor: l.textColor, compact: true });
    avatarCard.children.push(cpill);
    clx += cpill.width + 8;
  });
  children.push(avatarCard);

  // Bottom Row: Kanban Card Variants & Top Chrome
  const boardPreview = groupFrame('Section / Kanban Card Variants & Chrome', 48, 792, 1504, 372, [
    rect('Board Surface', 0, 0, 1504, 372, {
      fill: COLORS.bg.board,
      cornerRadius: 12,
    }),
    text('Section Title', 28, 20, '5. Kanban Card Variants, Drag Insertion & Workspace Chrome', TYPOGRAPHY.h2, {
      fill: '#FFFFFF',
    }),
    text('Col 1 Label', 28, 56, 'MINIMAL & RICH CARD', TYPOGRAPHY.micro, { fill: COLORS.text.inverseMuted }),
    drawKanbanCard(28, 80, {
      title: 'Audit Postgres connection pool limits',
      width: 268,
    }),
    drawKanbanCard(28, 154, {
      title: 'Build HLC delta sync engine & conflict toast',
      labels: [LABEL_PRESETS[0], LABEL_PRESETS[6]],
      checklist: { done: 3, total: 11 },
      due: { label: 'Tomorrow', variant: 'soon' },
      hasDescription: true,
      commentsCount: 4,
      assignees: [FIXTURES.user, FIXTURES.teammates[0]],
      width: 268,
    }),

    text('Col 2 Label', 332, 56, 'DRAGGING + DROP INSERTION BAR', TYPOGRAPHY.micro, { fill: COLORS.text.inverseMuted }),
    drawKanbanCard(332, 82, {
      title: 'Ship WebSocket reconnect backoff',
      labels: [LABEL_PRESETS[7]],
      due: { label: '✓ Dec 27', variant: 'completed' },
      assignees: [FIXTURES.teammates[1]],
      dragging: true,
      width: 268,
    }),
    rect('Drop Insertion Bar', 332, 198, 268, 4, { fill: COLORS.brand.action, cornerRadius: 2 }),
    drawKanbanCard(332, 214, {
      title: 'Verify board_events 30-day retention cron',
      labels: [LABEL_PRESETS[1]],
      hasDescription: true,
      commentsCount: 1,
      width: 268,
    }),

    text('Col 3 Label', 640, 56, 'WORKSPACE HEADER & BOARD TABS CHROME', TYPOGRAPHY.micro, {
      fill: COLORS.text.inverseMuted,
    }),
    groupFrame('Chrome Preview', 640, 80, 832, 120, [
      rect('Frame', 0, 0, 832, 94, {
        fill: COLORS.bg.board,
        stroke: COLORS.border.teal,
        strokeWeight: 1,
        cornerRadius: 8,
        clip: true,
      }),
      drawTopBar({ width: 832, variant: 'board', activeNav: 'boards', syncState: 'synced', unreadCount: 3, isAdmin: true }),
      drawBoardTabs({ width: 832, tabs: ['Get To Work', 'Sprint Q1', 'Architecture'], activeIndex: 0 }),
    ]),
    text('Chrome Note', 640, 196, '• TopBar (52px) houses Projects, Boards, Admin Console (when is_admin), Sync Pill, Notifications Bell & User Menu.\n• BoardTabs (42px) keeps horizontal board switching fast with zero vertical sidebar bloat.', TYPOGRAPHY.body, {
      width: 820,
      textAutoResize: 'height',
      fill: COLORS.text.inverseMuted,
    }),
  ]);
  children.push(boardPreview);

  return frame('00.2 Core Components Library', width + gap, 0, width, height, {
    fill: COLORS.surface.page,
  }, children);
}

export function buildDesignSystemPage() {
  return {
    name: '00 Design System',
    background: '#E2E8F0',
    frames: [buildFoundationsArtboard(), buildComponentsArtboard()],
  };
}
