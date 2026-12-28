import { describe, expect, it } from 'vitest';
import {
  LIST_COLOR_PRESETS,
  PROJECT_BACKGROUND_PRESETS,
  getListPreset,
  getProjectCanvasStyle,
  isValidHexColor,
} from './presets';

describe('project background and list color presets', () => {
  it('provides 12 curated list color presets with unique hexes and CSS custom properties', () => {
    expect(LIST_COLOR_PRESETS).toHaveLength(12);
    const seen = new Set<string>();
    for (const p of LIST_COLOR_PRESETS) {
      expect(isValidHexColor(p.hex)).toBe(true);
      expect(p.surface.startsWith('var(--color-list-')).toBe(true);
      seen.add(p.hex.toUpperCase());
      expect(getListPreset(p.hex).name).toBe(p.name);
    }
    expect(seen.size).toBe(12);
  });

  it('provides valid 6-digit hex presets', () => {
    expect(PROJECT_BACKGROUND_PRESETS.length).toBeGreaterThanOrEqual(8);
    for (const p of PROJECT_BACKGROUND_PRESETS) {
      expect(isValidHexColor(p.hex)).toBe(true);
    }
    expect(isValidHexColor('#1e293b')).toBe(true);
    expect(isValidHexColor('#FFF')).toBe(false);
    expect(isValidHexColor('javascript:alert(1)')).toBe(false);
    expect(isValidHexColor(null)).toBe(false);
  });

  it('returns undefined canvas override when using theme default or invalid color', () => {
    expect(getProjectCanvasStyle(null)).toBeUndefined();
    expect(getProjectCanvasStyle(undefined)).toBeUndefined();
    expect(getProjectCanvasStyle('not-a-hex')).toBeUndefined();
  });

  it('computes high-contrast toolbar variables for both dark and light custom backgrounds', () => {
    const darkStyle = getProjectCanvasStyle('#1e293b');
    expect(darkStyle).toBeDefined();
    expect(darkStyle?.backgroundColor).toBe('#1E293B');
    expect(darkStyle?.['--color-text-board']).toBe('#F8FAFC');

    const lightStyle = getProjectCanvasStyle('#e2e8f0');
    expect(lightStyle).toBeDefined();
    expect(lightStyle?.backgroundColor).toBe('#E2E8F0');
    expect(lightStyle?.['--color-text-board']).toBe('#0F172A');
  });
});
