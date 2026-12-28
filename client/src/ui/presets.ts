export interface ListColorPreset {
  name: string;
  hex: string;
  surface: string;
  dot: string;
  border: string;
}

export const LIST_COLOR_PRESETS: ListColorPreset[] = [
  {
    name: 'Neutral',
    hex: '#E5E8EC',
    surface: 'var(--color-list-neutral)',
    dot: '#64748B',
    border: '#CBD5E1',
  },
  {
    name: 'Warm Stone',
    hex: '#DEDDD7',
    surface: 'var(--color-list-warm-stone)',
    dot: '#78716C',
    border: '#C7C5BD',
  },
  {
    name: 'Soft Rose',
    hex: '#F5C6D4',
    surface: 'var(--color-list-soft-rose)',
    dot: '#E11D48',
    border: '#ECA7BC',
  },
  {
    name: 'Soft Coral',
    hex: '#FAD2C3',
    surface: 'var(--color-list-soft-coral)',
    dot: '#EA580C',
    border: '#F0B59E',
  },
  {
    name: 'Soft Amber',
    hex: '#F6E3B4',
    surface: 'var(--color-list-soft-amber)',
    dot: '#D97706',
    border: '#E8CB82',
  },
  {
    name: 'Soft Sage',
    hex: '#DBE7B5',
    surface: 'var(--color-list-soft-sage)',
    dot: '#65A30D',
    border: '#C5D88F',
  },
  {
    name: 'Soft Mint',
    hex: '#C6EBD9',
    surface: 'var(--color-list-soft-mint)',
    dot: '#059669',
    border: '#9FD9BE',
  },
  {
    name: 'Soft Teal',
    hex: '#C2E7E5',
    surface: 'var(--color-list-soft-teal)',
    dot: '#0D9488',
    border: '#98D4D0',
  },
  {
    name: 'Soft Sky',
    hex: '#CDE3F5',
    surface: 'var(--color-list-soft-sky)',
    dot: '#0284C7',
    border: '#A7CFEB',
  },
  {
    name: 'Soft Periwinkle',
    hex: '#D2D9F8',
    surface: 'var(--color-list-soft-periwinkle)',
    dot: '#4F46E5',
    border: '#B1BDF0',
  },
  {
    name: 'Soft Lavender',
    hex: '#E2D4F4',
    surface: 'var(--color-list-soft-lavender)',
    dot: '#7C3AED',
    border: '#C8B3EA',
  },
  {
    name: 'Soft Slate',
    hex: '#CBD5E1',
    surface: 'var(--color-list-soft-slate)',
    dot: '#334155',
    border: '#94A3B8',
  },
];

export interface LabelColorPreset {
  name: string;
  hex: string;
  darkText?: boolean;
}

export const LABEL_COLOR_PRESETS: LabelColorPreset[] = [
  { name: 'Blue', hex: '#0F62A5' },
  { name: 'Lime', hex: '#C9D24B', darkText: true },
  { name: 'Orange', hex: '#EB8921' },
  { name: 'Green', hex: '#66BD7B' },
  { name: 'Teal', hex: '#00AEAC' },
  { name: 'Cyan', hex: '#1592C4' },
  { name: 'Violet', hex: '#8B5CF6' },
  { name: 'Crimson', hex: '#E11D48' },
];

export interface ProjectBackgroundPreset {
  name: string;
  hex: string;
}

export const PROJECT_BACKGROUND_PRESETS: ProjectBackgroundPreset[] = [
  { name: 'Slate Mist', hex: '#E2E8F0' },
  { name: 'Ice Blue', hex: '#DBEAFE' },
  { name: 'Sage Wash', hex: '#DCFCE7' },
  { name: 'Warm Sand', hex: '#EDE9DF' },
  { name: 'Deep Navy', hex: '#1E293B' },
  { name: 'Royal Indigo', hex: '#1E1B4B' },
  { name: 'Ocean Slate', hex: '#0F3D5E' },
  { name: 'Forest Pine', hex: '#163A36' },
  { name: 'Burgundy Dusk', hex: '#4C1D2D' },
  { name: 'Charcoal Ink', hex: '#18181B' },
];

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function isValidHexColor(value?: string | null): value is string {
  return Boolean(value && HEX_COLOR_RE.test(value.trim()));
}

/**
 * Returns inline style + CSS custom property overrides for a project's custom board background
 * so board toolbar controls and text automatically stay legible on both light and dark colors.
 * Returns undefined when no custom background is set (inherits active theme canvas).
 */
export function getProjectCanvasStyle(
  backgroundColor?: string | null,
): Record<string, string> | undefined {
  if (!isValidHexColor(backgroundColor)) {
    return undefined;
  }
  const hex = backgroundColor.trim().toUpperCase();
  const light = isLightHex(hex, 0.56);
  if (light) {
    return {
      backgroundColor: hex,
      '--color-bg-board': hex,
      '--color-text-board': '#0F172A',
      '--color-text-board-muted': '#475569',
      '--color-board-control-bg': 'rgba(255, 255, 255, 0.86)',
      '--color-board-control-hover': '#FFFFFF',
      '--color-board-control-border': 'rgba(15, 23, 42, 0.18)',
    };
  }
  return {
    backgroundColor: hex,
    '--color-bg-board': hex,
    '--color-text-board': '#F8FAFC',
    '--color-text-board-muted': '#CBD5E1',
    '--color-board-control-bg': 'rgba(255, 255, 255, 0.10)',
    '--color-board-control-hover': 'rgba(255, 255, 255, 0.18)',
    '--color-board-control-border': 'rgba(255, 255, 255, 0.22)',
  };
}

export const PROJECT_ACCENT_COLORS = [
  '#1E7F74',
  '#2563EB',
  '#8B5CF6',
  '#0284C7',
  '#D97706',
  '#E11D48',
];

const AVATAR_PALETTE = [
  '#1E7F74',
  '#2563EB',
  '#7C3AED',
  '#D97706',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
  '#059669',
];

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function getListPreset(color?: string | null): ListColorPreset {
  if (!color) {
    return LIST_COLOR_PRESETS[0];
  }
  const normalized = color.toUpperCase();
  const match = LIST_COLOR_PRESETS.find((p) => p.hex.toUpperCase() === normalized);
  if (match) {
    return match;
  }
  return { name: 'Custom', hex: color, surface: color, dot: '#475569', border: '#CBD5E1' };
}

export function isLightHex(hex: string, threshold = 0.68): boolean {
  const cleaned = hex.replace('#', '');
  if (cleaned.length !== 6) {
    return false;
  }
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > threshold;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function getAvatarColor(seed: string): string {
  return AVATAR_PALETTE[hashString(seed) % AVATAR_PALETTE.length];
}

export function getProjectAccent(projectId: string): string {
  return PROJECT_ACCENT_COLORS[hashString(projectId) % PROJECT_ACCENT_COLORS.length];
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  if (Number.isNaN(diffMs)) return '';
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export type DueStatus = 'completed' | 'overdue' | 'soon' | 'upcoming';

export function getDueStatus(dueDateIso: string, isCompleted: boolean): DueStatus {
  if (isCompleted) return 'completed';
  const due = new Date(dueDateIso).getTime();
  const now = Date.now();
  if (due < now) return 'overdue';
  if (due - now <= 24 * 60 * 60 * 1000) return 'soon';
  return 'upcoming';
}

export function formatShortDueDate(dueDateIso: string): string {
  const d = new Date(dueDateIso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
