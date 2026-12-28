import { describe, expect, it } from 'vitest';
import { buildAccountUrl, parseRoute } from './router';
import { parseUserAgent, parseUserAgentSummary } from './userAgent';

describe('parseUserAgent', () => {
  it('identifies desktop browsers and operating systems', () => {
    expect(
      parseUserAgent(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toEqual({ summary: 'Chrome on Linux', kind: 'desktop' });

    expect(
      parseUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:131.0) Gecko/20100101 Firefox/131.0',
      ),
    ).toEqual({ summary: 'Firefox on macOS', kind: 'desktop' });

    expect(
      parseUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toEqual({ summary: 'Edge on Windows', kind: 'desktop' });
  });

  it('identifies mobile browsers and CLI agents', () => {
    expect(
      parseUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
      ),
    ).toEqual({ summary: 'Safari on iOS', kind: 'mobile' });

    expect(
      parseUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      ),
    ).toEqual({ summary: 'Chrome on Android', kind: 'mobile' });

    expect(parseUserAgent('curl/8.7.1')).toEqual({ summary: 'curl CLI', kind: 'cli' });
    expect(parseUserAgent('Go-http-client/2.0')).toEqual({
      summary: 'Go HTTP Client',
      kind: 'cli',
    });
  });

  it('handles empty or unknown user agents safely', () => {
    expect(parseUserAgentSummary(null)).toBe('Unknown device');
    expect(parseUserAgentSummary('')).toBe('Unknown device');
    expect(parseUserAgentSummary('CustomSyncBot/1.0')).toBe('CustomSyncBot/1.0');
  });
});

describe('/account route parsing', () => {
  it('defaults /account to profile and parses valid sections', () => {
    expect(
      parseRoute({ pathname: '/account', search: '', searchParams: new URLSearchParams() }),
    ).toEqual({ view: 'account', section: 'profile' });

    expect(
      parseRoute({
        pathname: '/account',
        search: '?section=security',
        searchParams: new URLSearchParams('section=security'),
      }),
    ).toEqual({ view: 'account', section: 'security' });

    expect(
      parseRoute({
        pathname: '/account',
        search: '?section=sessions',
        searchParams: new URLSearchParams('section=sessions'),
      }),
    ).toEqual({ view: 'account', section: 'sessions' });

    expect(
      parseRoute({
        pathname: '/account',
        search: '?section=invalid',
        searchParams: new URLSearchParams('section=invalid'),
      }),
    ).toEqual({ view: 'account', section: 'profile' });
  });

  it('builds clean account URLs', () => {
    expect(buildAccountUrl()).toBe('/account');
    expect(buildAccountUrl('profile')).toBe('/account');
    expect(buildAccountUrl('security')).toBe('/account?section=security');
    expect(buildAccountUrl('sessions')).toBe('/account?section=sessions');
    expect(buildAccountUrl('preferences')).toBe('/account?section=preferences');
  });
});
