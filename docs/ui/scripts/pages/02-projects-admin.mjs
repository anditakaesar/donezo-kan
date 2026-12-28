// Page 02: Projects & Admin (02.1 Projects View, 02.2 Project Settings Modal, 02.3 Admin Console)

import { COLORS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text } from '../figcraft-dsl.mjs';
import {
  drawTopBar,
  drawButton,
  drawInput,
  drawBadge,
  drawAvatar,
  drawAvatarStack,
  drawModalShell,
} from '../components.mjs';

function drawProjectTile(x, y, {
  title,
  description,
  boardsCount,
  roleLabel,
  roleVariant,
  members,
  overflow = 0,
  hasSettings = true,
  accentColor = COLORS.brand.primary,
}) {
  const w = 380;
  const h = 176;
  return groupFrame(`Project Tile / ${title}`, x, y, w, h, [
    rect('Tile BG', 0, 0, w, h, {
      fill: COLORS.bg.tile,
      stroke: COLORS.bg.tileBorder,
      strokeWeight: 1,
      cornerRadius: 10,
      clip: true,
    }),
    rect('Top Accent Strip', 0, 0, w, 4, { fill: accentColor }),
    text('Project Name', 20, 22, title, { ...TYPOGRAPHY.h1, fontSize: 17, lineHeight: 24 }, {
      fill: COLORS.text.inverse,
    }),
    ...(hasSettings
      ? [
          rect('Settings Hit', w - 42, 18, 26, 26, { fill: '#FFFFFF0F', cornerRadius: 6 }),
          text('Settings Icon', w - 35, 22, '⚙', TYPOGRAPHY.control, { fill: COLORS.text.inverseMuted }),
        ]
      : []),
    text('Description', 20, 52, description, TYPOGRAPHY.body, {
      width: w - 40,
      textAutoResize: 'height',
      fill: COLORS.text.inverseMuted,
    }),
    line('Footer Divider', 20, 122, w - 40, { stroke: '#FFFFFF12', strokeWeight: 1 }),
    rect('Boards Pill', 20, 136, 76, 24, {
      fill: '#163A36',
      stroke: '#255B54',
      strokeWeight: 1,
      cornerRadius: 999,
    }),
    text('Boards Text', 20, 141, `${boardsCount} boards`, TYPOGRAPHY.micro, {
      width: 76,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.brand.accentTeal,
    }),
    drawBadge(104, 137, roleLabel, roleVariant),
    drawAvatarStack(w - 20 - (members.length * 19 + (overflow > 0 ? 19 : 0) + 6), 136, members, {
      size: 24,
      overflow,
      ringColor: COLORS.bg.tile,
    }),
  ]);
}

function buildProjectsCanvasChildren() {
  const { width } = GEOMETRY.desktop;
  const contentX = 130;
  const contentW = 1180;

  return [
    drawTopBar({
      width,
      variant: 'app',
      activeNav: 'projects',
      syncState: 'synced',
      unreadCount: 3,
      isAdmin: true,
    }),
    // Page header & toolbar
    text('Page Title', contentX, 84, 'Projects', TYPOGRAPHY.display, { fill: COLORS.text.inverse }),
    text('Page Sub', contentX + 108, 92, '3 active workspaces', TYPOGRAPHY.body, {
      fill: COLORS.text.inverseMuted,
    }),

    // Toolbar row
    drawInput(contentX, 132, {
      placeholder: 'Search projects...',
      width: 340,
      dark: true,
    }),
    // Sort dropdown + New Project CTA
    rect('Sort Dropdown', contentX + contentW - 310, 132, 168, 36, {
      fill: COLORS.bg.topbarApp,
      stroke: COLORS.border.dark,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Sort Label', contentX + contentW - 296, 141, 'Recently updated ▾', TYPOGRAPHY.control, {
      fill: COLORS.text.inverse,
    }),
    drawButton(contentX + contentW - 130, 133, '+ New project', {
      variant: 'primary',
      width: 130,
      height: 35,
    }),

    // 3-column Projects Grid
    drawProjectTile(contentX, 194, {
      title: 'Personal Workspace',
      description: 'Learning roadmap, side projects, and weekly reading lists.',
      boardsCount: 4,
      roleLabel: 'Owner',
      roleVariant: 'owner',
      members: [FIXTURES.user],
      accentColor: COLORS.brand.primary,
    }),
    drawProjectTile(contentX + 400, 194, {
      title: 'Product Engineering',
      description: 'Donezo v1 release tracking, sync engine QA, and deployment tasks.',
      boardsCount: 3,
      roleLabel: 'Admin',
      roleVariant: 'admin',
      members: [FIXTURES.user, ...FIXTURES.teammates.slice(0, 2)],
      overflow: 1,
      accentColor: '#3B82F6',
    }),
    drawProjectTile(contentX + 800, 194, {
      title: 'Client Delivery',
      description: 'Freelance milestones, design handoffs, and client feedback boards.',
      boardsCount: 2,
      roleLabel: 'Member',
      roleVariant: 'editor',
      members: FIXTURES.teammates,
      hasSettings: false,
      accentColor: '#8B5CF6',
    }),

    // Dashed Create Project Tile
    groupFrame('Tile / Create Project', contentX, 390, 380, 176, [
      rect('Dashed BG', 0, 0, 380, 176, {
        fill: '#22282F66',
        stroke: '#3A4450',
        strokeWeight: 1.5,
        dashes: [6, 5],
        cornerRadius: 10,
      }),
      ellipse('Plus Circle', 170, 52, 40, 40, {
        fill: '#FFFFFF0D',
        stroke: '#475569',
        strokeWeight: 1.5,
      }),
      text('Plus Sign', 170, 58, '+', { ...TYPOGRAPHY.display, fontWeight: 400 }, {
        width: 40,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.inverseMuted,
      }),
      text('Create Label', 0, 104, 'Create project', TYPOGRAPHY.control, {
        width: 380,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.text.inverseMuted,
      }),
    ]),
  ];
}

function buildProjectsViewFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  return frame('02.1 Projects View (_)', x, 0, width, height, { fill: COLORS.bg.projects }, buildProjectsCanvasChildren());
}

function buildProjectSettingsModalFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const modalW = 520;
  const modalH = 496;
  const pad = 24;
  const innerW = modalW - pad * 2;

  const modalBody = [
    // Project name + char counter
    text('Char Count', modalW - pad - 56, 80, '19 / 120', TYPOGRAPHY.micro, { fill: COLORS.text.muted }),
    drawInput(pad, 80, {
      label: 'Project name',
      value: 'Product Engineering',
      width: innerW,
    }),

    // Multiline Description
    text('Desc Label', pad, 152, 'Description', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    rect('Desc Textarea', pad, 172, innerW, 78, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: GEOMETRY.radii.input,
    }),
    text('Desc Text', pad + 12, 182, 'Donezo v1 release tracking, sync engine QA, and deployment tasks.', TYPOGRAPHY.body, {
      width: innerW - 24,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),

    // Team Access Row
    rect('Team Access Box', pad, 268, innerW, 56, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Team Access Title', pad + 14, 278, 'Team Access', TYPOGRAPHY.control, { fill: COLORS.text.primary }),
    text('Team Access Sub', pad + 14, 298, '4 project members · 1 owner, 1 admin, 2 members', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
      fontWeight: 400,
    }),
    drawButton(modalW - pad - 154, 280, 'Manage members →', {
      variant: 'outline',
      width: 140,
      height: 32,
    }),

    // Danger Zone
    rect('Danger Box', pad, 340, innerW, 76, {
      fill: '#FEF2F2',
      stroke: '#FECACA',
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Danger Title', pad + 14, 352, 'Delete project', { ...TYPOGRAPHY.control, fontWeight: 600 }, {
      fill: '#991B1B',
    }),
    text('Danger Sub', pad + 14, 374, 'Soft-deletes this project and hides all boards inside it.', {
      ...TYPOGRAPHY.micro,
      fontWeight: 400,
    }, {
      width: innerW - 120,
      textAutoResize: 'height',
      fill: '#B91C1C',
    }),
    rect('Delete Outline', modalW - pad - 92, 361, 78, 34, {
      fill: '#FFFFFF',
      stroke: '#FCA5A5',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Delete Text', modalW - pad - 92, 369, 'Delete', TYPOGRAPHY.control, {
      width: 78,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.status.danger,
    }),

    // Footer
    line('Footer Divider', 0, modalH - 64, modalW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    drawButton(modalW - pad - 216, modalH - 49, 'Cancel', { variant: 'ghost', width: 84, height: 34 }),
    drawButton(modalW - pad - 124, modalH - 49, 'Save changes', { variant: 'primary', width: 124, height: 34 }),
  ];

  return frame('02.2 Create _ Edit Project Modal', x, 0, width, height, { fill: COLORS.bg.projects }, [
    ...buildProjectsCanvasChildren(),
    drawModalShell(width, height, {
      width: modalW,
      height: modalH,
      title: 'Project Settings — Product Engineering',
    }, modalBody),
  ]);
}

function buildAdminConsoleFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const cx = 120;
  const cw = 1200;

  // Users rows data
  const rows = [
    {
      name: 'Andita Fahmi',
      initials: 'AF',
      color: '#1E7F74',
      email: 'andita@donezo.local',
      role: 'Instance Admin',
      roleVariant: 'admin',
      status: 'Active',
      statusVariant: 'active',
      updated: '2 days ago',
      actions: 'you',
    },
    {
      name: 'Maya Pratama',
      initials: 'MP',
      color: '#2563EB',
      email: 'maya@donezo.local',
      role: 'User',
      roleVariant: 'neutral',
      status: 'Active',
      statusVariant: 'active',
      updated: '14 days ago',
      actions: 'standard',
    },
    {
      name: 'Budi Santoso',
      initials: 'BS',
      color: '#8B5CF6',
      email: 'budi@donezo.local',
      role: 'User',
      roleVariant: 'neutral',
      status: 'Active',
      statusVariant: 'active',
      updated: '1 month ago',
      actions: 'copied',
    },
    {
      name: 'Rina Kusuma',
      initials: 'RK',
      color: '#64748B',
      email: 'rina@donezo.local',
      role: 'User',
      roleVariant: 'neutral',
      status: 'Deactivated',
      statusVariant: 'deactivated',
      updated: '3 months ago',
      actions: 'reactivate',
    },
  ];

  const userRowsNodes = [];
  rows.forEach((r, idx) => {
    const ry = 104 + idx * 62;
    userRowsNodes.push(
      line(`Row Div ${idx}`, 0, ry, cw, { stroke: COLORS.border.light, strokeWeight: 1 }),
      drawAvatar(24, ry + 15, { initials: r.initials, color: r.color, size: 32 }),
      text(`Name ${idx}`, 68, ry + 12, r.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
      text(`Email ${idx}`, 68, ry + 32, r.email, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
      drawBadge(390, ry + 20, r.role, r.roleVariant),
      drawBadge(560, ry + 20, r.status, r.statusVariant),
      text(`Updated ${idx}`, 710, ry + 22, r.updated, TYPOGRAPHY.body, { fill: COLORS.text.secondary }),
    );

    if (r.actions === 'you') {
      userRowsNodes.push(drawBadge(900, ry + 20, 'You (Current Session)', 'owner'));
    } else if (r.actions === 'standard') {
      userRowsNodes.push(
        drawButton(900, ry + 16, 'Copy reset link', { variant: 'outline', width: 124, height: 30 }),
        drawButton(1036, ry + 16, 'Deactivate', { variant: 'secondary', width: 100, height: 30 }),
      );
    } else if (r.actions === 'copied') {
      userRowsNodes.push(
        rect('Copied Pill', 880, ry + 16, 162, 30, {
          fill: '#DCFCE7',
          stroke: '#86EFAC',
          strokeWeight: 1,
          cornerRadius: 6,
        }),
        text('Copied Text', 880, ry + 23, '✓ Reset link copied (1h)', { ...TYPOGRAPHY.micro, fontSize: 11 }, {
          width: 162,
          textAutoResize: 'none',
          textAlign: 'center',
          fill: '#166534',
        }),
        drawButton(1052, ry + 16, 'Deactivate', { variant: 'secondary', width: 96, height: 30 }),
      );
    } else {
      userRowsNodes.push(
        drawButton(900, ry + 16, 'Reactivate', { variant: 'primary', width: 110, height: 30 }),
      );
    }
  });

  return frame('02.3 Admin Console (_admin)', x, 0, width, height, { fill: COLORS.bg.projects }, [
    drawTopBar({
      width,
      variant: 'app',
      activeNav: 'admin',
      syncState: 'synced',
      unreadCount: 3,
      isAdmin: true,
    }),

    // Header Banner
    text('Admin Title', cx, 82, 'Instance Administration', TYPOGRAPHY.display, { fill: COLORS.text.inverse }),
    text('Admin Subtitle', cx, 120, 'Provision invite-only accounts, issue single-use password reset links, and manage user status. Instance admins do not bypass private board RBAC.', TYPOGRAPHY.body, {
      width: cw,
      textAutoResize: 'height',
      fill: COLORS.text.inverseMuted,
    }),

    // Card 1: Invite New User
    groupFrame('Card / Invite New User', cx, 164, cw, 184, [
      rect('BG', 0, 0, cw, 184, { fill: '#FFFFFF', cornerRadius: 10 }),
      text('Card Title', 24, 20, 'Invite New User', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
      text('Card Sub', 164, 22, 'POST /api/admin/invites · Single-use registration token', {
        ...TYPOGRAPHY.mono,
        fontSize: 11.5,
      }, { fill: COLORS.text.muted }),
      drawInput(24, 52, {
        value: 'new.teammate@company.com',
        width: 440,
      }),
      drawButton(478, 53, 'Generate invite link', { variant: 'primary', width: 168, height: 35 }),

      // Generated Result Box
      rect('Result Box', 24, 108, cw - 48, 54, {
        fill: '#F0FDF9',
        stroke: '#99F6E4',
        strokeWeight: 1,
        cornerRadius: 8,
      }),
      text('Invite URL', 40, 126, 'https://donezo.example.com/register?token=dk_inv_9f8a7c12...4c21', TYPOGRAPHY.mono, {
        fill: '#115E59',
      }),
      drawBadge(cw - 344, 124, 'Single-use · Expires in 7 days', 'owner'),
      drawButton(cw - 134, 119, 'Copy link', { variant: 'outline', width: 94, height: 32 }),
    ]),

    // Card 2: Users Directory
    groupFrame('Card / Users Directory', cx, 372, cw, 456, [
      rect('BG', 0, 0, cw, 456, { fill: '#FFFFFF', cornerRadius: 10 }),
      text('Dir Title', 24, 22, 'Users Directory', TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
      drawBadge(152, 22, '5 users · 4 active', 'neutral'),
      drawInput(cw - 364, 16, {
        placeholder: 'Filter users by name or email...',
        width: 340,
      }),
      // Table Header
      rect('Table Header BG', 0, 68, cw, 36, { fill: COLORS.surface.subtle }),
      text('Col User', 24, 79, 'USER', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      text('Col Role', 390, 79, 'ROLE', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      text('Col Status', 560, 79, 'STATUS', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      text('Col Updated', 710, 79, 'PASSWORD UPDATED', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      text('Col Actions', 900, 79, 'ACTIONS', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      ...userRowsNodes,
    ]),
  ]);
}

export function buildProjectsAdminPage() {
  const step = GEOMETRY.desktop.width + GEOMETRY.desktop.gap;
  return {
    name: '02 Projects & Admin',
    background: '#14181C',
    frames: [
      buildProjectsViewFrame(0),
      buildProjectSettingsModalFrame(step),
      buildAdminConsoleFrame(step * 2),
    ],
  };
}
