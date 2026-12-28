import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_STORAGE_KEY,
  getThemeById,
  initTheme,
  isValidThemeId,
  loadStoredTheme,
  setStoredTheme,
} from './themes';

describe('themes', () => {
  let store: Map<string, string>;
  let dataset: Record<string, string>;
  let style: { colorScheme: string };
  let dispatchedEvents: Event[];

  beforeEach(() => {
    store = new Map();
    dataset = {};
    style = { colorScheme: '' };
    dispatchedEvents = [];

    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => {
          store.set(key, val);
        },
        clear: () => store.clear(),
      },
      dispatchEvent: (ev: Event) => {
        dispatchedEvents.push(ev);
        return true;
      },
    });
    vi.stubGlobal('document', {
      documentElement: {
        dataset,
        style,
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('provides 4 light/professional themes and 2 dark mode themes with Executive Slate default', () => {
    expect(DEFAULT_THEME_ID).toBe('executive-slate');
    const light = THEMES.filter((t) => t.mode === 'light');
    const dark = THEMES.filter((t) => t.mode === 'dark');
    expect(light).toHaveLength(4);
    expect(dark).toHaveLength(2);
    expect(dark.map((t) => t.id)).toEqual(['obsidian-carbon', 'midnight-indigo']);
  });

  it('falls back safely to Executive Slate on empty or invalid storage values', () => {
    expect(loadStoredTheme()).toBe('executive-slate');
    store.set(THEME_STORAGE_KEY, 'unknown-theme');
    expect(loadStoredTheme()).toBe('executive-slate');
    expect(isValidThemeId('unknown-theme')).toBe(false);
    expect(getThemeById('unknown-theme').id).toBe('executive-slate');
  });

  it('persists and applies dark and light themes to documentElement', () => {
    const applied = setStoredTheme('obsidian-carbon');
    expect(applied.mode).toBe('dark');
    expect(store.get(THEME_STORAGE_KEY)).toBe('obsidian-carbon');
    expect(dataset.theme).toBe('obsidian-carbon');
    expect(dataset.themeMode).toBe('dark');
    expect(style.colorScheme).toBe('dark');
    expect(dispatchedEvents).toHaveLength(1);

    expect(initTheme()).toBe('obsidian-carbon');

    setStoredTheme('warm-alabaster');
    expect(dataset.theme).toBe('warm-alabaster');
    expect(dataset.themeMode).toBe('light');
    expect(style.colorScheme).toBe('light');
  });
});
