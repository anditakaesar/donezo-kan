// Page 05: Workspace Modals & Sync States (05.1 RBAC Members, 05.2 Notifications, 05.3 Preferences, 05.4 Sync/Offline/401/Revoked)

import { COLORS, TYPOGRAPHY, GEOMETRY, FIXTURES } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, line, text, SHADOWS } from '../figcraft-dsl.mjs';
import {
  drawAvatar,
  drawBadge,
  drawButton,
  drawInput,
  drawModalShell,
  drawSyncPill,
} from '../components.mjs';
import { buildBoardBase } from './03-board-workspace.mjs';

const MEMBER_DINA = { name: 'Dina Wijaya', initials: 'DW', color: '#0F62A5', email: 'dina@donezo.local' };
const MEMBER_MAYA = { name: 'Maya Pratama', initials: 'MP', color: '#2563EB', email: 'maya@donezo.local' };
const MEMBER_SITI = { name: 'Siti Rahma', initials: 'SR', color: '#EB8921', email: 'siti@donezo.local' };
const MEMBER_BUDI = { name: 'Budi Santoso', initials: 'BS', color: '#8B5CF6', email: 'budi@donezo.local' };

function drawToggleSwitch(x, y, on = true) {
  return groupFrame('Toggle', x, y, 36, 20, [
    rect('Track', 0, 0, 36, 20, {
      fill: on ? COLORS.brand.primary : '#CBD5E1',
      cornerRadius: 999,
    }),
    ellipse('Knob', on ? 18 : 2, 2, 16, 16, { fill: '#FFFFFF' }),
  ]);
}

function buildMembersModalFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const modalW = 660;
  const modalH = 568;
  const pad = 24;
  const innerW = modalW - pad * 2;

  const body = [
    // Tabs
    line('Tabs Bottom', 0, 102, modalW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Tab Board', pad, 75, 'Board Members (4)', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    rect('Tab Active Bar', pad, 100, 122, 3, { fill: COLORS.brand.primary }),
    text('Tab Project', pad + 148, 75, 'Project Members (5)', TYPOGRAPHY.control, { fill: COLORS.text.secondary }),

    // Add Member Bar
    rect('Add User Input', pad, 118, 388, 36, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Add User PH', pad + 12, 127, 'Add existing workspace user by name or email...', TYPOGRAPHY.body, {
      fill: COLORS.text.muted,
    }),
    rect('Role Select', pad + 398, 118, 112, 36, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Role Select Val', pad + 412, 127, 'Editor ▾', TYPOGRAPHY.control, { fill: COLORS.text.primary }),
    drawButton(pad + 520, 118, 'Add', { variant: 'primary', width: 92, height: 36 }),

    // Inherited Access Section
    rect('Inherited Box', pad, 170, innerW, 136, {
      fill: '#F8FAFC',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Inherited Eyebrow', pad + 16, 182, 'INHERITED FROM PROJECT (OWNER / ADMIN)', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),

    drawAvatar(pad + 16, 210, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 30 }),
    text('Inh Name 1', pad + 56, 208, FIXTURES.user.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Inh Email 1', pad + 56, 226, FIXTURES.user.email, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
    drawBadge(modalW - pad - 208, 214, 'Project Owner → Board Owner', 'owner'),

    line('Inh Div', pad + 16, 252, innerW - 32, { stroke: COLORS.border.light, strokeWeight: 1 }),

    drawAvatar(pad + 16, 264, { initials: MEMBER_DINA.initials, color: MEMBER_DINA.color, size: 30 }),
    text('Inh Name 2', pad + 56, 262, MEMBER_DINA.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Inh Email 2', pad + 56, 280, MEMBER_DINA.email, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
    drawBadge(modalW - pad - 208, 268, 'Project Admin → Board Owner', 'admin'),

    // Explicit Board Access Section
    text('Explicit Eyebrow', pad, 324, 'EXPLICIT BOARD ACCESS (board_members)', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),

    // Row 3: Maya (Editor)
    drawAvatar(pad, 352, { initials: MEMBER_MAYA.initials, color: MEMBER_MAYA.color, size: 32 }),
    text('Exp Name 1', pad + 42, 350, MEMBER_MAYA.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Exp Email 1', pad + 42, 368, MEMBER_MAYA.email, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
    rect('Role Drop 1', modalW - pad - 186, 352, 98, 32, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Role Drop Text 1', modalW - pad - 172, 359, 'Editor ▾', TYPOGRAPHY.control, { fill: COLORS.text.primary }),
    drawButton(modalW - pad - 78, 352, 'Remove', { variant: 'outline', width: 78, height: 32 }),

    line('Exp Div', pad, 398, innerW, { stroke: COLORS.border.light, strokeWeight: 1 }),

    // Row 4: Siti (Viewer + Can comment toggle)
    drawAvatar(pad, 412, { initials: MEMBER_SITI.initials, color: MEMBER_SITI.color, size: 32 }),
    text('Exp Name 2', pad + 42, 410, MEMBER_SITI.name, { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Exp Email 2', pad + 42, 428, MEMBER_SITI.email, { ...TYPOGRAPHY.micro, fontWeight: 400 }, { fill: COLORS.text.secondary }),
    text('Can Comment Label', modalW - pad - 328, 421, 'Can comment', TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
    drawToggleSwitch(modalW - pad - 240, 418, true),
    rect('Role Drop 2', modalW - pad - 186, 412, 98, 32, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Role Drop Text 2', modalW - pad - 172, 419, 'Viewer ▾', TYPOGRAPHY.control, { fill: COLORS.text.primary }),
    drawButton(modalW - pad - 78, 412, 'Remove', { variant: 'outline', width: 78, height: 32 }),

    // Footer Note
    rect('Footer Strip', 0, modalH - 54, modalW, 54, { fill: COLORS.surface.subtle }),
    line('Footer Div', 0, modalH - 54, modalW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    text('Footer Note', pad, modalH - 35, 'Removing a member or downgrading a role immediately updates active WebSocket sessions.', {
      ...TYPOGRAPHY.micro,
      fontWeight: 400,
    }, { fill: COLORS.text.secondary }),
  ];

  return frame('05.1 Members & RBAC Modal', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawModalShell(width, height, {
      width: modalW,
      height: modalH,
      title: 'Members & Access — Get To Work',
    }, body),
  ]);
}

function buildNotificationsDrawerFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const drawerW = 400;
  const drawerX = width - drawerW;
  const drawerY = GEOMETRY.topBarHeight;
  const drawerH = height - drawerY;

  const notifications = [
    {
      unread: true,
      type: 'card_assigned',
      avatar: MEMBER_MAYA,
      message: 'Maya Pratama assigned you to Learn basics of User Interface',
      meta: 'Get To Work · 4m ago',
    },
    {
      unread: true,
      type: 'card_mentioned',
      avatar: MEMBER_BUDI,
      message: 'Budi Santoso mentioned you in Fix WebSocket reconnect jitter',
      meta: 'Get To Work · 22m ago',
    },
    {
      unread: true,
      type: 'card_commented',
      avatar: MEMBER_MAYA,
      message: 'Maya Pratama commented on Learn basics of User Interface',
      meta: 'Get To Work · 1h ago',
    },
    {
      unread: false,
      type: 'card_due_soon',
      avatar: { initials: '⏰', color: COLORS.status.offline },
      message: 'Learn Rust through quizzes is due in 24 hours',
      meta: 'Get To Work · 3h ago',
    },
    {
      unread: false,
      type: 'board_invited',
      avatar: FIXTURES.user,
      message: 'Andita Fahmi added you as Editor to Release v1',
      meta: 'Product Engineering · Yesterday',
    },
  ];

  const drawerChildren = [
    rect('Drawer BG', 0, 0, drawerW, drawerH, {
      fill: '#FFFFFF',
      effects: SHADOWS.modal,
    }),
    text('Drawer Title', 20, 20, 'Notifications', TYPOGRAPHY.h1, { fill: COLORS.text.primary }),
    drawBadge(152, 23, '3 unread', 'owner'),
    text('Mark Read', 274, 26, 'Mark all read', { ...TYPOGRAPHY.micro, fontWeight: 600 }, { fill: COLORS.brand.primary }),
    text('Close X', drawerW - 32, 20, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),

    // Filter Pills
    rect('Filter All', 20, 62, 54, 28, { fill: COLORS.brand.primary, cornerRadius: 999 }),
    text('Filter All Text', 20, 69, 'All', TYPOGRAPHY.micro, { width: 54, textAutoResize: 'none', textAlign: 'center', fill: '#FFFFFF' }),
    rect('Filter Unread', 82, 62, 74, 28, { fill: COLORS.surface.subtle, cornerRadius: 999 }),
    text('Filter Unread Text', 82, 69, 'Unread', TYPOGRAPHY.micro, { width: 74, textAutoResize: 'none', textAlign: 'center', fill: COLORS.text.secondary }),
    line('Header Div', 0, 102, drawerW, { stroke: COLORS.border.light, strokeWeight: 1 }),
  ];

  let ny = 102;
  notifications.forEach((n, idx) => {
    const rowH = 108;
    drawerChildren.push(
      rect(`Notif BG ${idx}`, 0, ny, drawerW, rowH, {
        fill: n.unread ? '#F0FDF9' : '#FFFFFF',
      }),
      ...(n.unread ? [ellipse(`Unread Dot ${idx}`, 12, ny + 26, 7, 7, { fill: COLORS.brand.primary })] : []),
      drawAvatar(26, ny + 18, { initials: n.avatar.initials, color: n.avatar.color, size: 32 }),
      text(`Notif Msg ${idx}`, 70, ny + 16, n.message, TYPOGRAPHY.body, {
        width: 306,
        textAutoResize: 'height',
        fill: COLORS.text.primary,
      }),
      text(`Notif Meta ${idx}`, 70, ny + 62, n.meta, { ...TYPOGRAPHY.micro, fontWeight: 400 }, {
        fill: COLORS.text.secondary,
      }),
      drawBadge(70, ny + 80, n.type, 'neutral'),
      line(`Notif Div ${idx}`, 0, ny + rowH - 1, drawerW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    );
    ny += rowH;
  });

  drawerChildren.push(
    drawButton(20, drawerH - 54, 'Load older notifications', { variant: 'outline', width: drawerW - 40, height: 36 }),
  );

  return frame('05.2 Notifications Inbox Drawer', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    // Highlight Bell icon active in TopBar
    rect('Active Bell Highlight', width - 196, 10, 32, 32, {
      fill: COLORS.brand.primary,
      stroke: COLORS.brand.accentTeal,
      strokeWeight: 1.5,
      cornerRadius: 6,
    }),
    text('Active Bell Icon', width - 187, 17, '🔔', { ...TYPOGRAPHY.control, fontSize: 13 }, { fill: '#FFFFFF' }),
    groupFrame('Notifications Drawer', drawerX, drawerY, drawerW, drawerH, drawerChildren),
  ]);
}

function buildPreferencesModalFrame(x) {
  const { width, height } = GEOMETRY.desktop;
  const modalW = 520;
  const modalH = 576;
  const pad = 24;
  const innerW = modalW - pad * 2;

  const body = [
    // Profile Strip
    rect('Profile Card', pad, 78, innerW, 74, {
      fill: COLORS.surface.subtle,
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    drawAvatar(pad + 14, 91, { initials: FIXTURES.user.initials, color: FIXTURES.user.color, size: 48 }),
    text('Prof Name', pad + 74, 94, FIXTURES.user.name, TYPOGRAPHY.h2, { fill: COLORS.text.primary }),
    text('Prof Email', pad + 74, 118, FIXTURES.user.email, TYPOGRAPHY.body, { fill: COLORS.text.secondary }),
    drawBadge(modalW - pad - 128, 104, 'Instance Admin', 'admin'),

    // Notification Preferences
    text('Pref Eyebrow', pad, 172, 'NOTIFICATION PREFERENCES (user_preferences)', TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),

    text('Pref 1 Title', pad, 200, 'Subscribe to own cards', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Pref 1 Sub', pad, 220, 'Receive updates when teammates modify cards you created.', { ...TYPOGRAPHY.micro, fontWeight: 400 }, {
      width: 390,
      textAutoResize: 'height',
      fill: COLORS.text.secondary,
    }),
    drawToggleSwitch(modalW - pad - 36, 206, true),
    line('Pref Div 1', pad, 250, innerW, { stroke: COLORS.border.light, strokeWeight: 1 }),

    text('Pref 2 Title', pad, 266, 'Subscribe when commenting', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    text('Pref 2 Sub', pad, 286, 'Automatically follow cards after posting a comment.', { ...TYPOGRAPHY.micro, fontWeight: 400 }, {
      width: 390,
      textAutoResize: 'height',
      fill: COLORS.text.secondary,
    }),
    drawToggleSwitch(modalW - pad - 36, 272, true),
    line('Pref Div 2', pad, 316, innerW, { stroke: COLORS.border.light, strokeWeight: 1 }),

    text('Pref 3 Title', pad, 334, 'Language / Locale', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: COLORS.text.primary }),
    rect('Locale Drop', modalW - pad - 150, 326, 150, 34, {
      fill: '#FFFFFF',
      stroke: COLORS.border.light,
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Locale Val', modalW - pad - 136, 334, 'English (en) ▾', TYPOGRAPHY.control, { fill: COLORS.text.primary }),

    // Session & Local Cache
    rect('Cache Box', pad, 380, innerW, 114, {
      fill: '#FEF2F2',
      stroke: '#FECACA',
      strokeWeight: 1,
      cornerRadius: 8,
    }),
    text('Cache Title', pad + 16, 392, 'Session & Local Cache', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: '#991B1B' }),
    text('Cache Info', pad + 16, 414, 'Offline cache is stored per-user in IndexedDB (kanban_sync_...). Signing out clears local cache from this browser.', {
      ...TYPOGRAPHY.micro,
      fontWeight: 400,
    }, {
      width: innerW - 32,
      textAutoResize: 'height',
      fill: '#7F1D1D',
    }),
    rect('Logout Btn', pad + 16, 448, 224, 34, {
      fill: '#FFFFFF',
      stroke: '#FCA5A5',
      strokeWeight: 1,
      cornerRadius: 6,
    }),
    text('Logout Text', pad + 16, 456, 'Sign out & clear local cache', TYPOGRAPHY.control, {
      width: 224,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.status.danger,
    }),

    // Footer
    line('Footer Div', 0, modalH - 64, modalW, { stroke: COLORS.border.light, strokeWeight: 1 }),
    drawButton(modalW - pad - 230, modalH - 49, 'Cancel', { variant: 'ghost', width: 84, height: 34 }),
    drawButton(modalW - pad - 138, modalH - 49, 'Save preferences', { variant: 'primary', width: 138, height: 34 }),
  ];

  return frame('05.3 User Preferences & Account Modal', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...buildBoardBase(width),
    drawModalShell(width, height, {
      width: modalW,
      height: modalH,
      title: 'Account & Preferences',
    }, body),
  ]);
}

function buildSyncStatesShowcaseFrame(x) {
  const { width, height } = GEOMETRY.desktop;

  // Underlying board with Offline Sync Pill + Offline Banner + Conflict Toast
  const base = buildBoardBase(width);

  // Swap TopBar Sync Pill to Offline · 3 pending
  const offlinePill = drawSyncPill(width - 442, 13, 'offline', 'Offline · 3 pending · Leader Tab');

  // Offline Banner directly below TopBar
  const offlineBanner = groupFrame('Offline Banner', 0, GEOMETRY.topBarHeight, width, 36, [
    rect('Banner BG', 0, 0, width, 36, { fill: '#FEF3C7', stroke: '#F59E0B', strokeWeight: 1 }),
    text('Banner Text', 24, 9, 'You\'re offline — edits are saved locally in IndexedDB and will sync automatically when reconnected.', {
      ...TYPOGRAPHY.control,
      fontSize: 12.5,
    }, { fill: '#92400E' }),
  ]);

  // Scrim over board behind foreground state cards
  const scrim = rect('Showcase Scrim', 0, 88, width, height - 88, { fill: '#0B121588' });

  // 401 Non-Destructive Re-Auth Modal (center-left)
  const reauthW = 440;
  const reauthH = 408;
  const reauthModal = groupFrame('401 Re-Auth Modal', 240, 210, reauthW, reauthH, [
    rect('BG', 0, 0, reauthW, reauthH, { fill: '#FFFFFF', cornerRadius: 12, effects: SHADOWS.modal }),
    rect('Amber Pill', 28, 24, 286, 24, { fill: '#FEF3C7', stroke: '#FCD34D', strokeWeight: 1, cornerRadius: 999 }),
    text('Amber Pill Text', 28, 29, 'Session Expired · 3 Unsynced Changes Protected', TYPOGRAPHY.micro, {
      width: 286,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: '#B45309',
    }),
    text('Title', 28, 62, 'Re-authenticate to sync', TYPOGRAPHY.h1, { fill: COLORS.text.primary }),
    text('Sub', 28, 94, 'Your session expired while offline. Sign in again to flush 3 queued changes without losing your work.', TYPOGRAPHY.body, {
      width: reauthW - 56,
      textAutoResize: 'height',
      fill: COLORS.text.secondary,
    }),
    drawInput(28, 152, { label: 'Email', value: FIXTURES.user.email, state: 'disabled', locked: true, width: reauthW - 56 }),
    drawInput(28, 224, { label: 'Password', value: '••••••••••••', width: reauthW - 56 }),
    drawButton(28, 298, 'Sign in & resume sync', { variant: 'primary', width: reauthW - 56, height: 40 }),
    text('Discard Link', 28, 356, 'Discard 3 unsynced changes & sign out', { ...TYPOGRAPHY.control, fontSize: 12.5 }, {
      width: reauthW - 56,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.status.danger,
    }),
  ]);

  // BOARD_ACCESS_REVOKED Notice Card (right)
  const revW = 380;
  const revH = 264;
  const revokedCard = groupFrame('Board Access Revoked Card', 760, 260, revW, revH, [
    rect('BG', 0, 0, revW, revH, { fill: '#FFFFFF', cornerRadius: 12, effects: SHADOWS.modal }),
    rect('Top Red Strip', 0, 0, revW, 5, { fill: COLORS.status.danger, cornerRadius: [12, 12, 0, 0] }),
    ellipse('Shield BG', 28, 28, 40, 40, { fill: '#FEE2E2' }),
    text('Shield Text', 28, 37, '!', TYPOGRAPHY.h1, { width: 40, textAutoResize: 'none', textAlign: 'center', fill: COLORS.status.danger }),
    text('Title', 80, 34, 'Board access revoked', TYPOGRAPHY.h1, { fill: COLORS.text.primary }),
    text('Sub', 28, 86, 'Your permissions for \'Get To Work\' were removed by a project owner. Any unsynced local edits to this board were discarded.', TYPOGRAPHY.body, {
      width: revW - 56,
      textAutoResize: 'height',
      fill: COLORS.text.secondary,
    }),
    drawButton(28, 198, 'Return to Projects', { variant: 'primary', width: revW - 56, height: 40 }),
  ]);

  // Bottom-left Non-Blocking LWW Conflict Toast
  const toast = groupFrame('LWW Conflict Toast', 24, 796, 480, 74, [
    rect('Toast BG', 0, 0, 480, 74, { fill: '#1E293B', stroke: '#334155', strokeWeight: 1, cornerRadius: 10, effects: SHADOWS.popover }),
    rect('Info Accent', 0, 0, 5, 74, { fill: COLORS.brand.action, cornerRadius: [10, 0, 0, 10] }),
    text('Toast Title', 20, 14, 'Updated from newer change', { ...TYPOGRAPHY.control, fontWeight: 600 }, { fill: '#FFFFFF' }),
    text('Toast Body', 20, 36, '\'Learn basics of User Interface\' title synced from Maya.', TYPOGRAPHY.body, {
      fill: COLORS.text.inverseMuted,
    }),
  ]);

  return frame('05.4 Offline, Sync & Revocation States', x, 0, width, height, { fill: COLORS.bg.board }, [
    ...base,
    offlinePill,
    offlineBanner,
    scrim,
    reauthModal,
    revokedCard,
    toast,
  ]);
}

export function buildModalsSyncStatesPage() {
  const step = GEOMETRY.desktop.width + GEOMETRY.desktop.gap;
  return {
    name: '05 Workspace Modals & Sync States',
    background: '#102A27',
    frames: [
      buildMembersModalFrame(0),
      buildNotificationsDrawerFrame(step),
      buildPreferencesModalFrame(step * 2),
      buildSyncStatesShowcaseFrame(step * 3),
    ],
  };
}
