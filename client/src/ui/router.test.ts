import { describe, expect, it } from 'vitest';
import { buildSSOLoginHref, formatSSOError } from '../components/auth/AuthPages';
import { parseRoute, sanitizeNextPath } from './router';

describe('SSO routing and URL helpers', () => {
  it('sanitizes next redirect paths against open redirects', () => {
    expect(sanitizeNextPath('/projects/p1/boards/b1?view=timeline')).toBe(
      '/projects/p1/boards/b1?view=timeline',
    );
    expect(sanitizeNextPath('//evil.com/steal')).toBe('/');
    expect(sanitizeNextPath('/\\evil.com')).toBe('/');
    expect(sanitizeNextPath('https://evil.com')).toBe('/');
    expect(sanitizeNextPath('')).toBe('/');
    expect(sanitizeNextPath(null)).toBe('/');
  });

  it('parses login route sso_error and next query params safely', () => {
    const parsed = parseRoute({
      pathname: '/login',
      search: '?sso_error=group_forbidden&next=%2Fprojects%2F1%2Fboards%2F2',
      searchParams: new URLSearchParams('sso_error=group_forbidden&next=%2Fprojects%2F1%2Fboards%2F2'),
    });
    expect(parsed).toEqual({
      view: 'login',
      ssoError: 'group_forbidden',
      next: '/projects/1/boards/2',
    });

    const unsafe = parseRoute({
      pathname: '/login',
      search: '?next=//evil.example',
      searchParams: new URLSearchParams('next=//evil.example'),
    });
    expect(unsafe).toEqual({
      view: 'login',
      ssoError: '',
      next: '/',
    });
  });

  it('builds SSO login URLs with optional next and login_hint', () => {
    expect(buildSSOLoginHref({ enabled: true, loginUrl: '/api/auth/sso/login' })).toBe(
      '/api/auth/sso/login',
    );
    expect(
      buildSSOLoginHref(
        { enabled: true, loginUrl: '/api/auth/sso/login' },
        { next: '/projects/p1/boards/b1', loginHint: 'alice@example.com' },
      ),
    ).toBe('/api/auth/sso/login?next=%2Fprojects%2Fp1%2Fboards%2Fb1&login_hint=alice%40example.com');
  });

  it('maps known and unknown SSO error codes to safe messages', () => {
    expect(formatSSOError('')).toBeNull();
    expect(formatSSOError('email_unverified')).toContain('verify your email');
    expect(formatSSOError('unknown_raw_idp_error')).toContain('Unable to complete Single Sign-On');
  });
});
