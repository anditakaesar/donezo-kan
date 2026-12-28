import { useCallback, useEffect, useState } from 'react';

export type ThemeId =
  | 'executive-slate'
  | 'nordic-frost'
  | 'warm-alabaster'
  | 'forest-harbor'
  | 'obsidian-carbon'
  | 'midnight-indigo';

export type ThemeMode = 'light' | 'dark';

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  tagline: string;
  mode: ThemeMode;
  preview: {
    topbar: string;
    canvas: string;
    surface: string;
    accent: string;
  };
}

export const DEFAULT_THEME_ID: ThemeId = 'executive-slate';
export const THEME_STORAGE_KEY = 'donezo_theme';
const THEME_CHANGE_EVENT = 'donezo:theme-change';

export const THEMES: ThemeDefinition[] = [
  {
    id: 'executive-slate',
    name: 'Executive Slate',
    tagline: 'Crisp cool slate workspace, deep navy bar & cobalt accents',
    mode: 'light',
    preview: {
      topbar: '#0F172A',
      canvas: '#EEF2F6',
      surface: '#FFFFFF',
      accent: '#2563EB',
    },
  },
  {
    id: 'nordic-frost',
    name: 'Nordic Frost',
    tagline: 'Bright Swiss daylight canvas with steel-indigo chrome',
    mode: 'light',
    preview: {
      topbar: '#1E1B4B',
      canvas: '#F1F5F9',
      surface: '#FFFFFF',
      accent: '#4F46E5',
    },
  },
  {
    id: 'warm-alabaster',
    name: 'Warm Alabaster',
    tagline: 'Editorial warm stone paper, charcoal chrome & bronze accents',
    mode: 'light',
    preview: {
      topbar: '#1C1917',
      canvas: '#EFECE5',
      surface: '#FFFFFF',
      accent: '#B45309',
    },
  },
  {
    id: 'forest-harbor',
    name: 'Forest Harbor',
    tagline: 'Classic deep emerald board canvas with crisp white cards',
    mode: 'light',
    preview: {
      topbar: '#102A27',
      canvas: '#163A36',
      surface: '#FFFFFF',
      accent: '#1E7F74',
    },
  },
  {
    id: 'obsidian-carbon',
    name: 'Obsidian Carbon',
    tagline: 'True neutral graphite dark mode with crisp cobalt highlights',
    mode: 'dark',
    preview: {
      topbar: '#090B0E',
      canvas: '#0E1116',
      surface: '#161B22',
      accent: '#3B82F6',
    },
  },
  {
    id: 'midnight-indigo',
    name: 'Midnight Indigo',
    tagline: 'Deep blue-black developer dark mode with luminous sky accents',
    mode: 'dark',
    preview: {
      topbar: '#070B14',
      canvas: '#0B1120',
      surface: '#111A2E',
      accent: '#0EA5E9',
    },
  },
];

const THEME_MAP = new Map<ThemeId, ThemeDefinition>(THEMES.map((t) => [t.id, t]));

export function isValidThemeId(value: string | null | undefined): value is ThemeId {
  return Boolean(value && THEME_MAP.has(value as ThemeId));
}

export function getThemeById(id?: string | null): ThemeDefinition {
  if (isValidThemeId(id)) {
    return THEME_MAP.get(id)!;
  }
  return THEME_MAP.get(DEFAULT_THEME_ID)!;
}

export function loadStoredTheme(): ThemeId {
  if (typeof window === 'undefined') return DEFAULT_THEME_ID;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidThemeId(raw)) return raw;
  } catch {
    // Ignore storage access errors (private browsing / restricted iframes).
  }
  return DEFAULT_THEME_ID;
}

export function applyThemeToDocument(id: ThemeId): ThemeDefinition {
  const theme = getThemeById(id);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = theme.id;
    root.dataset.themeMode = theme.mode;
    root.style.colorScheme = theme.mode;
  }
  return theme;
}

export function setStoredTheme(id: ThemeId): ThemeDefinition {
  const theme = applyThemeToDocument(id);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch {
      // Ignore storage quota / privacy errors.
    }
    window.dispatchEvent(new CustomEvent<ThemeId>(THEME_CHANGE_EVENT, { detail: theme.id }));
  }
  return theme;
}

export function initTheme(): ThemeId {
  const id = loadStoredTheme();
  applyThemeToDocument(id);
  return id;
}

export function useTheme() {
  const [themeId, setThemeId] = useState<ThemeId>(() => loadStoredTheme());

  useEffect(() => {
    applyThemeToDocument(themeId);
  }, [themeId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<ThemeId>).detail;
      if (isValidThemeId(detail)) {
        setThemeId(detail);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        const next = isValidThemeId(e.newValue) ? e.newValue : DEFAULT_THEME_ID;
        applyThemeToDocument(next);
        setThemeId(next);
      }
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const selectTheme = useCallback((nextId: ThemeId) => {
    setStoredTheme(nextId);
    setThemeId(nextId);
  }, []);

  return {
    themeId,
    theme: getThemeById(themeId),
    setTheme: selectTheme,
    themes: THEMES,
  };
}
