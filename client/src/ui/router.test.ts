import { describe, expect, it } from 'vitest';
import { sanitizeNextPath } from './router';

describe('sanitizeNextPath', () => {
  it('allows safe local relative paths', () => {
    expect(sanitizeNextPath('/')).toBe('/');
    expect(sanitizeNextPath('/projects/abc/boards/def')).toBe('/projects/abc/boards/def');
    expect(sanitizeNextPath('/projects/abc/boards/def?card=123&view=timeline')).toBe(
      '/projects/abc/boards/def?card=123&view=timeline',
    );
    expect(sanitizeNextPath('/account?section=security')).toBe('/account?section=security');
  });

  it('rejects external URLs, protocol-relative paths, backslashes, and control characters', () => {
    expect(sanitizeNextPath('')).toBe('/');
    expect(sanitizeNextPath(null)).toBe('/');
    expect(sanitizeNextPath(undefined)).toBe('/');
    expect(sanitizeNextPath('https://evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath('//evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath('/\\evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath('/projects/foo\\bar')).toBe('/');
    expect(sanitizeNextPath('/\t/evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath('/\n/evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath('/\r/evil.example.com/phish')).toBe('/');
    expect(sanitizeNextPath(`/${'a'.repeat(600)}`)).toBe('/');
  });
});
