// Page 01: Auth & Onboarding (01.1 Login, 01.2 Setup, 01.3 Invite Register, 01.4 Password Reset)

import { COLORS, TYPOGRAPHY, GEOMETRY } from '../tokens.mjs';
import { frame, groupFrame, rect, ellipse, text, SHADOWS } from '../figcraft-dsl.mjs';
import { drawButton, drawInput, approxTextWidth } from '../components.mjs';

function drawAuthBackdrop(width, height) {
  return groupFrame('Auth Backdrop', 0, 0, width, height, [
    rect('Gradient BG', 0, 0, width, height, {
      fills: [{
        type: 'linearGradient',
        stops: ['#0D2421', '#163A36'],
      }],
    }),
    // Subtle translucent Kanban column silhouettes (vector-native, 6-9% opacity)
    rect('Silhouette Col 1', 84, 120, 220, 560, { fill: '#FFFFFF0A', cornerRadius: 12 }),
    rect('Silhouette Card 1a', 102, 168, 184, 72, { fill: '#FFFFFF0F', cornerRadius: 8 }),
    rect('Silhouette Card 1b', 102, 254, 184, 96, { fill: '#FFFFFF0D', cornerRadius: 8 }),
    rect('Silhouette Card 1c', 102, 364, 184, 64, { fill: '#FFFFFF0A', cornerRadius: 8 }),

    rect('Silhouette Col 2', 332, 210, 220, 490, { fill: '#4FD1C50D', cornerRadius: 12 }),
    rect('Silhouette Card 2a', 350, 258, 184, 84, { fill: '#4FD1C512', cornerRadius: 8 }),

    rect('Silhouette Col 3', 916, 150, 220, 520, { fill: '#4FD1C50D', cornerRadius: 12 }),
    rect('Silhouette Card 3a', 934, 198, 184, 78, { fill: '#FFFFFF0E', cornerRadius: 8 }),
    rect('Silhouette Card 3b', 934, 290, 184, 110, { fill: '#FFFFFF0A', cornerRadius: 8 }),

    rect('Silhouette Col 4', 1164, 240, 220, 460, { fill: '#FFFFFF08', cornerRadius: 12 }),
    rect('Silhouette Card 4a', 1182, 288, 184, 68, { fill: '#FFFFFF0E', cornerRadius: 8 }),

    // Soft ambient radial glow behind center card
    ellipse('Center Glow', 420, 150, 600, 600, { fill: '#1E7F741F' }),
  ]);
}

function drawAuthLogoMark(centerX, y) {
  const tileX = centerX - 22;
  return groupFrame('Auth Logo', 0, y, 440, 76, [
    rect('Logo Tile', tileX, 0, 44, 44, {
      fill: COLORS.bg.topbarBoard,
      cornerRadius: 10,
      stroke: '#255B54',
      strokeWeight: 1,
    }),
    rect('Bar 1', tileX + 10, 10, 6, 24, { fill: '#FFFFFF', cornerRadius: 2 }),
    rect('Bar 2', tileX + 19, 10, 6, 16, { fill: COLORS.brand.accentTeal, cornerRadius: 2 }),
    rect('Bar 3', tileX + 28, 10, 6, 21, { fill: '#FFFFFF', cornerRadius: 2 }),
    text('Wordmark', 0, 52, 'Donezo', {
      ...TYPOGRAPHY.h2,
      fontSize: 16,
      fontWeight: 700,
    }, {
      width: 440,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.primary,
    }),
  ]);
}

function drawContextPill(centerX, y, label, variant = 'teal') {
  const styles = {
    teal: { bg: '#E6F4F1', border: '#99D5C9', text: '#115E59' },
    green: { bg: '#DCFCE7', border: '#86EFAC', text: '#166534' },
    amber: { bg: '#FEF3C7', border: '#FCD34D', text: '#B45309' },
  };
  const s = styles[variant] || styles.teal;
  const w = Math.max(180, approxTextWidth(label, 11, 600) + 28);
  const px = Math.round(centerX - w / 2);
  return groupFrame(`Context Pill / ${label}`, px, y, w, 24, [
    rect('Pill BG', 0, 0, w, 24, {
      fill: s.bg,
      stroke: s.border,
      strokeWeight: 1,
      cornerRadius: 999,
    }),
    text('Pill Text', 0, 5, label, TYPOGRAPHY.micro, {
      width: w,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: s.text,
    }),
  ]);
}

function drawPasswordField(x, y, { label, value = '••••••••••••', helper = null, width = 368 } = {}) {
  const base = drawInput(x, y, { label, value, helper, width });
  // Right-aligned Show toggle pill inside input box
  base.children.push(
    rect('Show Toggle BG', width - 54, 27, 44, 22, {
      fill: COLORS.surface.subtle,
      cornerRadius: 4,
    }),
    text('Show Toggle', width - 54, 31, 'Show', { ...TYPOGRAPHY.micro, fontSize: 10.5 }, {
      width: 44,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.secondary,
    }),
  );
  return base;
}

function buildAuthFrame(frameName, x, {
  pill = null,
  heading,
  subtitle = null,
  fields = [],
  ctaLabel,
  footerHint = null,
  secondaryLink = null,
}) {
  const { width, height } = GEOMETRY.desktop;
  const cardW = 440;
  const pad = 36;
  const contentW = cardW - pad * 2;

  const cardChildren = [];
  const cardBg = rect('Auth Card Surface', 0, 0, cardW, 480, {
    fill: '#FFFFFF',
    cornerRadius: GEOMETRY.radii.modal,
    effects: SHADOWS.modal,
  });
  cardChildren.push(cardBg);

  let cy = 32;
  cardChildren.push(drawAuthLogoMark(cardW / 2, cy));
  cy += 84;

  if (pill) {
    cardChildren.push(drawContextPill(cardW / 2, cy, pill.label, pill.variant));
    cy += 34;
  }

  cardChildren.push(
    text('Heading', pad, cy, heading, {
      ...TYPOGRAPHY.display,
      fontSize: 22,
      lineHeight: 28,
    }, {
      width: contentW,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.primary,
    }),
  );
  cy += 34;

  if (subtitle) {
    const subLines = Math.max(1, Math.ceil(subtitle.length / 48));
    cardChildren.push(
      text('Subtitle', pad, cy, subtitle, TYPOGRAPHY.body, {
        width: contentW,
        textAutoResize: 'height',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),
    );
    cy += subLines * 20 + 18;
  } else {
    cy += 10;
  }

  fields.forEach((f) => {
    const node = f.password
      ? drawPasswordField(pad, cy, { ...f, width: contentW })
      : drawInput(pad, cy, { ...f, width: contentW });
    cardChildren.push(node);
    cy += node.height + 16;
  });

  cy += 4;
  cardChildren.push(
    drawButton(pad, cy, ctaLabel, { variant: 'primary', width: contentW, height: 40 }),
  );
  cy += 52;

  if (footerHint) {
    cardChildren.push(
      text('Security Hint', pad, cy, footerHint, { ...TYPOGRAPHY.micro, fontWeight: 400, lineHeight: 18 }, {
        width: contentW,
        textAutoResize: 'height',
        textAlign: 'center',
        fill: COLORS.text.secondary,
      }),
    );
    cy += 36;
  }

  if (secondaryLink) {
    cardChildren.push(
      text('Secondary Link', pad, cy, secondaryLink, { ...TYPOGRAPHY.control, fontSize: 12.5 }, {
        width: contentW,
        textAutoResize: 'none',
        textAlign: 'center',
        fill: COLORS.brand.primary,
      }),
    );
    cy += 24;
  }

  const cardH = cy + 16;
  cardBg.height = cardH;
  const cardX = Math.round((width - cardW) / 2);
  const cardY = Math.round((height - cardH) / 2) - 12;

  return frame(frameName, x, 0, width, height, { fill: '#102A27' }, [
    drawAuthBackdrop(width, height),
    groupFrame('Centered Auth Card', cardX, cardY, cardW, cardH, cardChildren),
    text('Instance Footer', 0, cardY + cardH + 20, 'Donezo Kanban · Self-hosted & Offline-First', {
      ...TYPOGRAPHY.micro,
      fontSize: 12,
      fontWeight: 400,
    }, {
      width,
      textAutoResize: 'none',
      textAlign: 'center',
      fill: COLORS.text.inverseMuted,
    }),
  ]);
}

export function buildAuthOnboardingPage() {
  const step = GEOMETRY.desktop.width + GEOMETRY.desktop.gap;

  const loginFrame = buildAuthFrame('01.1 Login (/login)', 0, {
    heading: 'Sign in to Donezo',
    subtitle: 'Enter your email and password to access your workspaces.',
    fields: [
      { label: 'Email', value: 'andita@example.com' },
      { label: 'Password', value: '••••••••••••', password: true },
    ],
    ctaLabel: 'Sign in →',
    footerHint: 'Need an account or password reset? Contact your workspace admin.',
  });

  const setupFrame = buildAuthFrame('01.2 First-Run Admin Setup (/setup)', step, {
    pill: { label: 'One-time Instance Setup · Admin Account', variant: 'teal' },
    heading: 'Initialize your workspace',
    subtitle: 'Create the first administrator account. This setup screen closes permanently once completed.',
    fields: [
      { label: 'Full name', value: 'Andita Fahmi' },
      { label: 'Email', value: 'admin@donezo.local' },
      { label: 'Password', value: '••••••••••••', helper: 'Minimum 12 characters', password: true },
      { label: 'Confirm password', value: '••••••••••••', password: true },
    ],
    ctaLabel: 'Create admin & continue →',
  });

  const inviteFrame = buildAuthFrame('01.3 Invite Registration (/register)', step * 2, {
    pill: { label: '✓ Valid Invitation · Expires in 6 days', variant: 'green' },
    heading: 'Accept your invitation',
    subtitle: 'Set your display name and password to join the workspace.',
    fields: [
      { label: 'Email', value: 'maya@donezo.local', state: 'disabled', locked: true },
      { label: 'Full name', value: 'Maya Pratama' },
      { label: 'Password', value: '••••••••••••', helper: 'Minimum 12 characters', password: true },
      { label: 'Confirm password', value: '••••••••••••', password: true },
    ],
    ctaLabel: 'Complete registration →',
    secondaryLink: 'Already have an account? Sign in',
  });

  const resetFrame = buildAuthFrame('01.4 Password Reset (/reset-password)', step * 3, {
    pill: { label: 'Single-use Reset Link · Expires in 52 min', variant: 'amber' },
    heading: 'Set a new password',
    subtitle: 'For security, saving a new password signs out all existing sessions on every device.',
    fields: [
      { label: 'New password', value: '••••••••••••', helper: 'Minimum 12 characters', password: true },
      { label: 'Confirm new password', value: '••••••••••••', password: true },
    ],
    ctaLabel: 'Update password & sign in',
    secondaryLink: 'Back to Sign in',
  });

  return {
    name: '01 Auth & Onboarding',
    background: '#0D2421',
    frames: [loginFrame, setupFrame, inviteFrame, resetFrame],
  };
}
