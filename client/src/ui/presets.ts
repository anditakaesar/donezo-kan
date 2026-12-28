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
    name: 'Soft Sage',
    hex: '#DBE7B5',
    surface: 'var(--color-list-soft-sage)',
    dot: '#65A30D',
    border: '#C5D88F',
  },
  {
    name: 'Soft Sky',
    hex: '#CDE3F5',
    surface: 'var(--color-list-soft-sky)',
    dot: '#0284C7',
    border: '#A7CFEB',
  },
  {
    name: 'Soft Amber',
    hex: '#F6E3B4',
    surface: 'var(--color-list-soft-amber)',
    dot: '#D97706',
    border: '#E8CB82',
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

export function isLightHex(hex: string): boolean {
  const cleaned = hex.replace('#', '');
  if (cleaned.length !== 6) {
    return false;
  }
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.68;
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
