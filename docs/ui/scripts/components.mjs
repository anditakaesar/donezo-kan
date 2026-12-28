// Reusable Donezo Kanban FigCraft Components (Phases 1–7)

import { COLORS, GEOMETRY, TYPOGRAPHY, FIXTURES } from './tokens.mjs';
import { groupFrame, rect, ellipse, line, text, SHADOWS } from './figcraft-dsl.mjs';

export function approxTextWidth(str, fontSize, weight = 500) {
  const factor = weight >= 600 ? 0.53 : 0.49;
  return Math.ceil(String(str).length * fontSize * factor);
}

export function drawBrandLogo(x, y, { darkBg = true, scale = 1 } = {}) {
  const s = scale;
  const textColor = darkBg ? COLORS.text.inverse : COLORS.text.primary;
  return groupFrame('Brand / Donezo', x, y, Math.round(126 * s), Math.round(28 * s), [
    rect('Logo Mark BG', 0, 0, Math.round(28 * s), Math.round(28 * s), {
      fill: COLORS.brand.primary,
      cornerRadius: Math.round(7 * s),
    }),
    // 3 Kanban columns inside logo mark
    rect('Col 1', Math.round(6 * s), Math.round(6 * s), Math.round(4 * s), Math.round(16 * s), {
      fill: '#FFFFFF',
      cornerRadius: Math.round(1.5 * s),
    }),
    rect('Col 2', Math.round(12 * s), Math.round(6 * s), Math.round(4 * s), Math.round(11 * s), {
      fill: COLORS.brand.accentTeal,
      cornerRadius: Math.round(1.5 * s),
    }),
    rect('Col 3', Math.round(18 * s), Math.round(6 * s), Math.round(4 * s), Math.round(14 * s), {
      fill: '#FFFFFF',
      cornerRadius: Math.round(1.5 * s),
    }),
    text('Wordmark', Math.round(37 * s), Math.round(2 * s), 'Donezo', {
      ...TYPOGRAPHY.h1,
      fontSize: Math.round(18 * s),
      lineHeight: Math.round(24 * s),
      fontWeight: 700,
    }, {
      fill: textColor,
    }),
  ]);
}

export function drawAvatar(x, y, { initials, color = COLORS.brand.primary, size = 28, ringColor = null } = {}) {
  const fontSize = Math.max(10, Math.round(size * 0.39));
  return groupFrame(`Avatar / ${initials}`, x, y, size, size, [
    ellipse('Circle', 0, 0, size, size, {
      fill: color,
      ...(ringColor ? { stroke: ringColor, strokeWeight: 2, strokeAlign: 'outside' } : {}),
    }),
    text('Initials', 0, Math.round((size - fontSize * 1.2) / 2), initials, {
      ...TYPOGRAPHY.micro,
      fontSize,
      lineHeight: Math.round(fontSize * 1.2),
      fontWeight: 600,
    }, {
      width: size,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: '#FFFFFF',
    }),
  ]);
}

export function drawAvatarStack(x, y, users, { size = 24, overflow = 0, ringColor = '#FFFFFF' } = {}) {
  const step = Math.round(size * 0.8);
  const children = [];
  users.forEach((u, i) => {
    children.push(drawAvatar(i * step, 0, { initials: u.initials, color: u.color, size, ringColor }));
  });
  if (overflow > 0) {
    const ox = users.length * step;
    children.push(
      groupFrame('Avatar / Overflow', ox, 0, size, size, [
        ellipse('Circle', 0, 0, size, size, {
          fill: COLORS.surface.hover,
          stroke: ringColor,
          strokeWeight: 2,
          strokeAlign: 'outside',
        }),
        text('Count', 0, Math.round((size - 12) / 2), `+${overflow}`, {
          ...TYPOGRAPHY.micro,
          fontSize: 10,
          lineHeight: 12,
        }, {
          width: size,
          textAutoResize: 'none',
          textAlign: 'center',
          fill: COLORS.text.secondary,
        }),
      ]),
    );
  }
  const totalW = (users.length + (overflow > 0 ? 1 : 0)) * step + (size - step);
  return groupFrame('Avatar Stack', x, y, Math.max(size, totalW), size, children);
}

export function drawSyncPill(x, y, state = 'synced', label = null) {
  const map = {
    synced: {
      text: label || 'Synced',
      dot: COLORS.status.synced,
      bg: '#163B35',
      border: '#255B54',
      textColor: COLORS.text.inverse,
    },
    syncing: {
      text: label || 'Syncing · 2',
      dot: COLORS.status.syncing,
      bg: '#172E4D',
      border: '#2563EB66',
      textColor: '#DBEAFE',
    },
    offline: {
      text: label || 'Offline · 3 pending',
      dot: COLORS.status.offline,
      bg: '#422B0D',
      border: '#F59E0B88',
      textColor: '#FEF3C7',
    },
    reconnect: {
      text: label || '! Reconnect',
      dot: COLORS.status.danger,
      bg: '#4C1419',
      border: '#DC2626AA',
      textColor: '#FEE2E2',
    },
  };
  const cfg = map[state] || map.synced;
  const w = Math.max(82, approxTextWidth(cfg.text, 12, 600) + 34);
  const h = 26;
  return groupFrame(`Sync Pill / ${state}`, x, y, w, h, [
    rect('Pill BG', 0, 0, w, h, {
      fill: cfg.bg,
      stroke: cfg.border,
      strokeWeight: 1,
      cornerRadius: GEOMETRY.radii.pill,
    }),
    ellipse('Dot', 10, 9, 8, 8, { fill: cfg.dot }),
    text('Label', 24, 6, cfg.text, {
      ...TYPOGRAPHY.micro,
      fontSize: 11.5,
      lineHeight: 14,
    }, { fill: cfg.textColor }),
  ]);
}

export function drawBadge(x, y, label, variant = 'neutral') {
  const styles = {
    owner: { bg: '#E6F4F1', border: '#99D5C9', text: '#115E59' },
    admin: { bg: '#EDE9FE', border: '#C4B5FD', text: '#5B21B6' },
    editor: { bg: '#DBEAFE', border: '#93C5FD', text: '#1D4ED8' },
    viewer: { bg: '#F1F5F9', border: '#CBD5E1', text: '#475569' },
    readonly: { bg: '#1D4A45', border: '#4FD1C566', text: '#99F6E4' },
    canComment: { bg: '#ECFDF5', border: '#86EFAC', text: '#15803D' },
    active: { bg: '#DCFCE7', border: '#86EFAC', text: '#166534' },
    deactivated: { bg: '#FEE2E2', border: '#FCA5A5', text: '#B91C1C' },
    neutral: { bg: '#F4F6F8', border: '#DCE2E8', text: '#5E6C84' },
  };
  const s = styles[variant] || styles.neutral;
  const w = Math.max(48, approxTextWidth(label, 11, 600) + 18);
  const h = 22;
  return groupFrame(`Badge / ${label}`, x, y, w, h, [
    rect('BG', 0, 0, w, h, {
      fill: s.bg,
      stroke: s.border,
      strokeWeight: 1,
      cornerRadius: GEOMETRY.radii.pill,
    }),
    text('Text', 0, 4, label, TYPOGRAPHY.micro, {
      width: w,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: s.text,
    }),
  ]);
}

export function drawLabelPill(x, y, label, color, { textColor = '#FFFFFF', compact = false } = {}) {
  const fontSize = compact ? 10 : 11;
  const h = compact ? 18 : 22;
  const padX = compact ? 7 : 10;
  const w = Math.max(36, approxTextWidth(label, fontSize, 700) + padX * 2);
  return groupFrame(`Label / ${label}`, x, y, w, h, [
    rect('Pill', 0, 0, w, h, {
      fill: color,
      cornerRadius: 4,
    }),
    text('Text', 0, compact ? 3 : 4, label, {
      ...TYPOGRAPHY.micro,
      fontSize,
      fontWeight: 700,
    }, {
      width: w,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: textColor,
    }),
  ]);
}

export function drawDueChip(x, y, label, variant = 'neutral') {
  const styles = {
    neutral: { bg: '#F1F5F9', text: '#475569', border: '#CBD5E1' },
    soon: { bg: '#FEF3C7', text: '#B45309', border: '#FCD34D' },
    overdue: { bg: '#FEE2E2', text: '#B91C1C', border: '#FCA5A5' },
    completed: { bg: '#DCFCE7', text: '#15803D', border: '#86EFAC' },
  };
  const s = styles[variant] || styles.neutral;
  const w = Math.max(54, approxTextWidth(label, 11, 600) + 18);
  const h = 22;
  return groupFrame(`Due Chip / ${label}`, x, y, w, h, [
    rect('Chip', 0, 0, w, h, {
      fill: s.bg,
      stroke: s.border,
      strokeWeight: 1,
      cornerRadius: 4,
    }),
    text('Text', 0, 4, label, TYPOGRAPHY.micro, {
      width: w,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: s.text,
    }),
  ]);
}

export function drawButton(x, y, label, { variant = 'primary', width = null, height = 34, disabled = false } = {}) {
  const variants = {
    primary: { fill: COLORS.brand.primary, stroke: 'none', text: '#FFFFFF' },
    secondary: { fill: COLORS.surface.subtle, stroke: COLORS.border.light, text: COLORS.text.primary },
    outline: { fill: '#FFFFFF', stroke: COLORS.border.light, text: COLORS.text.primary },
    ghost: { fill: 'none', stroke: 'none', text: COLORS.text.secondary },
    danger: { fill: COLORS.status.danger, stroke: 'none', text: '#FFFFFF' },
    darkGhost: { fill: '#FFFFFF14', stroke: '#FFFFFF24', text: COLORS.text.inverse },
  };
  const v = variants[variant] || variants.primary;
  const w = width || Math.max(88, approxTextWidth(label, 13, 500) + 28);
  return groupFrame(`Button / ${label}`, x, y, w, height, [
    rect('BG', 0, 0, w, height, {
      fill: v.fill,
      ...(v.stroke !== 'none' ? { stroke: v.stroke, strokeWeight: 1 } : {}),
      cornerRadius: GEOMETRY.radii.button,
      ...(disabled ? { opacity: 0.45 } : {}),
    }),
    text('Label', 0, Math.round((height - 18) / 2), label, TYPOGRAPHY.control, {
      width: w,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: v.text,
      ...(disabled ? { opacity: 0.65 } : {}),
    }),
  ]);
}

export function drawInput(x, y, {
  label = null,
  value = '',
  placeholder = '',
  state = 'default',
  helper = null,
  width = 280,
  dark = false,
  locked = false,
} = {}) {
  const children = [];
  let cy = 0;
  if (label) {
    children.push(text('Label', 0, 0, label, TYPOGRAPHY.micro, {
      fill: dark ? COLORS.text.inverseMuted : COLORS.text.secondary,
    }));
    cy = 20;
  }
  const borderMap = {
    default: dark ? COLORS.border.dark : COLORS.border.light,
    focused: COLORS.brand.action,
    error: COLORS.status.danger,
    disabled: dark ? '#262E37' : '#E2E8F0',
  };
  const bg = dark
    ? '#1E252C'
    : (state === 'disabled' || locked ? '#F1F5F9' : '#FFFFFF');

  children.push(
    rect('Field Box', 0, cy, width, 36, {
      fill: bg,
      stroke: borderMap[state] || borderMap.default,
      strokeWeight: state === 'focused' || state === 'error' ? 1.5 : 1,
      cornerRadius: GEOMETRY.radii.input,
    }),
  );

  const displayText = value || placeholder;
  const textColor = value
    ? (dark ? COLORS.text.inverse : COLORS.text.primary)
    : (dark ? COLORS.text.inverseMuted : COLORS.text.muted);

  children.push(
    text('Value', 12, cy + 9, displayText, TYPOGRAPHY.body, {
      fill: textColor,
    }),
  );

  if (locked) {
    children.push(
      text('Lock Tag', width - 54, cy + 11, 'Locked', TYPOGRAPHY.micro, {
        fill: COLORS.text.muted,
      }),
    );
  }

  let totalH = cy + 36;
  if (helper) {
    children.push(
      text('Helper', 0, totalH + 5, helper, { ...TYPOGRAPHY.micro, fontWeight: 500 }, {
        fill: state === 'error' ? COLORS.status.danger : COLORS.text.secondary,
      }),
    );
    totalH += 20;
  }

  return groupFrame(`Input / ${label || placeholder || 'Field'}`, x, y, width, totalH, children);
}

export function drawTopBar({
  width = 1440,
  variant = 'board',
  activeNav = 'boards',
  syncState = 'synced',
  unreadCount = 2,
  isAdmin = true,
  user = FIXTURES.user,
} = {}) {
  const bg = variant === 'board' ? COLORS.bg.topbarBoard : COLORS.bg.topbarApp;
  const h = GEOMETRY.topBarHeight;
  const children = [
    rect('Header BG', 0, 0, width, h, { fill: bg }),
    line('Bottom Divider', 0, h - 1, width, { stroke: '#FFFFFF18', strokeWeight: 1 }),
    drawBrandLogo(20, 12, { darkBg: true, scale: 0.96 }),
  ];

  // Center-left nav links
  const navItems = [
    { key: 'projects', label: 'Projects', x: 168 },
    { key: 'boards', label: 'Boards', x: 244 },
    ...(isAdmin ? [{ key: 'admin', label: 'Admin Console', x: 316 }] : []),
  ];
  navItems.forEach((item) => {
    const active = activeNav === item.key;
    const itemW = approxTextWidth(item.label, 13, 500) + 28;
    if (active) {
      children.push(
        rect(`Nav Active / ${item.label}`, item.x, 10, itemW, 32, {
          fill: '#FFFFFF1A',
          cornerRadius: 6,
        }),
      );
    }
    children.push(
      text(`Nav / ${item.label}`, item.x + 14, 17, item.label, TYPOGRAPHY.control, {
        fill: active ? '#FFFFFF' : COLORS.text.inverseMuted,
      }),
    );
  });

  // Right cluster: Sync Pill + Notifications Bell + User Menu
  const syncPill = drawSyncPill(width - 332, 13, syncState);
  children.push(syncPill);

  // Notification Bell button
  const bellX = width - 196;
  children.push(
    rect('Bell BG', bellX, 10, 32, 32, {
      fill: '#FFFFFF12',
      cornerRadius: 6,
    }),
    text('Bell Icon', bellX + 9, 17, '🔔', { ...TYPOGRAPHY.control, fontSize: 13 }, { fill: COLORS.text.inverse }),
  );
  if (unreadCount > 0) {
    children.push(
      ellipse('Unread Dot', bellX + 20, 10, 14, 14, { fill: COLORS.status.danger }),
      text('Unread Count', bellX + 20, 11, String(unreadCount), {
        ...TYPOGRAPHY.micro,
        fontSize: 9,
        lineHeight: 12,
      }, {
        width: 14,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: '#FFFFFF',
      }),
    );
  }

  // User Menu Pill
  const userX = width - 152;
  children.push(
    rect('User Pill', userX, 10, 134, 32, {
      fill: '#FFFFFF12',
      cornerRadius: 6,
    }),
    drawAvatar(userX + 5, 13, { initials: user.initials, color: user.color, size: 26 }),
    text('User Name', userX + 37, 17, user.name, { ...TYPOGRAPHY.control, fontSize: 12.5 }, {
      fill: COLORS.text.inverse,
    }),
  );

  return groupFrame('TopBar', 0, 0, width, h, children);
}

export function drawBoardTabs({ width = 1440, tabs = ['Get To Work', 'Sprint Q1', 'Design Specs'], activeIndex = 0 } = {}) {
  const y = GEOMETRY.topBarHeight;
  const h = GEOMETRY.tabBarHeight;
  const children = [
    rect('TabBar BG', 0, 0, width, h, { fill: COLORS.bg.tabbar }),
    line('Bottom Border', 0, h - 1, width, { stroke: '#FFFFFF16', strokeWeight: 1 }),
  ];

  let cx = 20;
  tabs.forEach((tab, idx) => {
    const active = idx === activeIndex;
    const tw = approxTextWidth(tab, 13, 500) + 32;
    children.push(
      rect(`Tab / ${tab}`, cx, 6, tw, h - 6, {
        fill: active ? COLORS.bg.tabActive : 'none',
        cornerRadius: [6, 6, 0, 0],
      }),
      text(`Tab Text / ${tab}`, cx + 16, 14, tab, TYPOGRAPHY.control, {
        fill: active ? '#FFFFFF' : COLORS.text.inverseMuted,
      }),
    );
    if (active) {
      children.push(
        rect('Active Underline', cx, h - 3, tw, 3, { fill: COLORS.brand.accentTeal }),
      );
    }
    cx += tw + 4;
  });

  // Add board '+' button
  children.push(
    rect('Add Board Btn', cx + 4, 9, 28, 26, {
      fill: '#FFFFFF14',
      cornerRadius: 6,
    }),
    text('Plus', cx + 13, 12, '+', TYPOGRAPHY.h2, { fill: COLORS.text.inverse }),
  );

  return groupFrame('BoardTabs', 0, y, width, h, children);
}

export function drawKanbanCard(x, y, {
  title,
  labels = [],
  due = null,
  checklist = null,
  hasDescription = false,
  commentsCount = 0,
  assignees = [],
  dragging = false,
  width = 268,
} = {}) {
  const pad = GEOMETRY.cardPadding;
  let cy = pad;
  const children = [];

  // Placeholder BG pushed first, height updated at end
  const bg = rect('Card BG', 0, 0, width, 100, {
    fill: '#FFFFFF',
    stroke: dragging ? COLORS.brand.action : COLORS.border.light,
    strokeWeight: dragging ? 1.5 : 1,
    cornerRadius: GEOMETRY.radii.card,
    effects: dragging ? SHADOWS.cardDrag : SHADOWS.card,
    ...(dragging ? { rotation: 1.5 } : {}),
  });
  children.push(bg);

  // Labels row
  if (labels.length > 0) {
    let lx = pad;
    labels.forEach((lbl) => {
      const pill = drawLabelPill(lx, cy, lbl.name, lbl.color, {
        textColor: lbl.textColor || '#FFFFFF',
        compact: true,
      });
      children.push(pill);
      lx += pill.width + 6;
    });
    cy += 24;
  }

  // Title (wrap estimate)
  const charsPerLine = Math.floor((width - pad * 2) / 7.5);
  const lines = Math.max(1, Math.ceil(title.length / charsPerLine));
  children.push(
    text('Card Title', pad, cy, title, TYPOGRAPHY.cardTitle, {
      width: width - pad * 2,
      textAutoResize: 'height',
      fill: COLORS.text.primary,
    }),
  );
  cy += lines * 20 + 8;

  // Checklist progress bar (if any)
  if (checklist) {
    const pct = checklist.total > 0 ? checklist.done / checklist.total : 0;
    const barW = width - pad * 2 - 42;
    children.push(
      rect('Progress Track', pad, cy + 5, barW, 5, {
        fill: '#E2E8F0',
        cornerRadius: 99,
      }),
      rect('Progress Fill', pad, cy + 5, Math.max(6, Math.round(barW * pct)), 5, {
        fill: pct === 1 ? COLORS.status.synced : COLORS.brand.primary,
        cornerRadius: 99,
      }),
      text('Checklist Count', pad + barW + 8, cy, `${checklist.done}/${checklist.total}`, TYPOGRAPHY.micro, {
        fill: pct === 1 ? COLORS.status.synced : COLORS.text.secondary,
      }),
    );
    cy += 22;
  }

  // Footer row: Due chip + Desc/Comment indicators + Assignees
  const hasFooter = Boolean(due || hasDescription || commentsCount > 0 || assignees.length > 0);
  if (hasFooter) {
    let fx = pad;
    if (due) {
      const chip = drawDueChip(fx, cy, due.label, due.variant);
      children.push(chip);
      fx += chip.width + 8;
    }
    if (hasDescription) {
      children.push(
        text('Desc Icon', fx, cy + 4, '≡', { ...TYPOGRAPHY.control, fontSize: 13 }, { fill: COLORS.text.muted }),
      );
      fx += 18;
    }
    if (commentsCount > 0) {
      children.push(
        text('Comment Meta', fx, cy + 4, `💬 ${commentsCount}`, TYPOGRAPHY.micro, { fill: COLORS.text.secondary }),
      );
    }
    if (assignees.length > 0) {
      const stack = drawAvatarStack(width - pad - (assignees.length * 18 + 6), cy - 1, assignees, { size: 22 });
      children.push(stack);
    }
    cy += 26;
  }

  const totalH = cy + 6;
  bg.height = totalH;
  return groupFrame(`Card / ${title}`, x, y, width, totalH, children);
}

export function drawKanbanList(x, y, {
  title,
  preset,
  cards = [],
  width = GEOMETRY.columnWidth,
  dropIndicatorAfterIndex = null,
} = {}) {
  const pad = 12;
  const children = [];
  const bg = rect('Column BG', 0, 0, width, 200, {
    fill: preset.fill,
    cornerRadius: GEOMETRY.radii.column,
  });
  children.push(bg);

  // Header
  children.push(
    ellipse('Preset Dot', pad + 2, 17, 10, 10, { fill: preset.dot }),
    text('List Title', pad + 18, 12, title, TYPOGRAPHY.listHeader, { fill: COLORS.text.primary }),
    text('Card Count', pad + 24 + approxTextWidth(title, 14, 600), 14, String(cards.length), TYPOGRAPHY.micro, {
      fill: COLORS.text.secondary,
    }),
    text('Menu Dots', width - 26, 11, '···', TYPOGRAPHY.h2, { fill: COLORS.text.secondary }),
  );

  let cy = 44;
  cards.forEach((c, idx) => {
    const cardNode = drawKanbanCard(pad, cy, { ...c, width: width - pad * 2 });
    children.push(cardNode);
    cy += cardNode.height + 10;

    if (dropIndicatorAfterIndex === idx) {
      children.push(
        rect('DnD Drop Bar', pad, cy - 4, width - pad * 2, 4, {
          fill: COLORS.brand.action,
          cornerRadius: 2,
        }),
      );
      cy += 8;
    }
  });

  // Footer "+ Add a card"
  children.push(
    rect('Add Card Hit', pad, cy, width - pad * 2, 32, {
      fill: '#0000000A',
      cornerRadius: 6,
    }),
    text('Add Card Text', pad + 10, cy + 7, '+ Add a card', TYPOGRAPHY.control, {
      fill: COLORS.text.secondary,
    }),
  );

  const totalH = cy + 44;
  bg.height = totalH;
  return groupFrame(`List / ${title}`, x, y, width, totalH, children);
}

export function drawModalShell(frameW, frameH, { width = 520, height = 420, title = 'Modal Title', subtitle = null } = {}, bodyChildren = []) {
  const mx = Math.round((frameW - width) / 2);
  const my = Math.round((frameH - height) / 2);
  return groupFrame('Modal Layer', 0, 0, frameW, frameH, [
    rect('Scrim', 0, 0, frameW, frameH, { fill: COLORS.bg.scrim }),
    groupFrame(`Modal / ${title}`, mx, my, width, height, [
      rect('Modal Surface', 0, 0, width, height, {
        fill: COLORS.surface.modal,
        cornerRadius: GEOMETRY.radii.modal,
        effects: SHADOWS.modal,
      }),
      text('Modal Title', 24, 20, title, TYPOGRAPHY.h1, { fill: COLORS.text.primary }),
      ...(subtitle ? [text('Modal Subtitle', 24, 48, subtitle, TYPOGRAPHY.body, { fill: COLORS.text.secondary })] : []),
      rect('Close Btn', width - 48, 18, 28, 28, { fill: COLORS.surface.subtle, cornerRadius: 6 }),
      text('Close X', width - 39, 22, '×', TYPOGRAPHY.h1, { fill: COLORS.text.secondary }),
      line('Header Divider', 0, subtitle ? 76 : 62, width, { stroke: COLORS.border.light, strokeWeight: 1 }),
      ...bodyChildren,
    ]),
  ]);
}
