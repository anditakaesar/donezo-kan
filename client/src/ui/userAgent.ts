export type DeviceKind = 'desktop' | 'mobile' | 'cli' | 'unknown';

export interface ParsedUserAgent {
  summary: string;
  kind: DeviceKind;
}

/**
 * Lightweight, dependency-free User-Agent summarizer for Active Sessions UI.
 * Never executes or interprets arbitrary strings; returns clean human labels.
 */
export function parseUserAgent(raw?: string | null): ParsedUserAgent {
  const ua = (raw ?? '').trim();
  if (!ua) {
    return { summary: 'Unknown device', kind: 'unknown' };
  }

  // CLI / automated clients
  if (/^curl\//i.test(ua)) return { summary: 'curl CLI', kind: 'cli' };
  if (/^wget\//i.test(ua)) return { summary: 'Wget CLI', kind: 'cli' };
  if (/^go-http-client\//i.test(ua)) return { summary: 'Go HTTP Client', kind: 'cli' };
  if (/^python-requests\//i.test(ua) || /^httpx\//i.test(ua)) {
    return { summary: 'Python HTTP Client', kind: 'cli' };
  }
  if (/^httpie\//i.test(ua)) return { summary: 'HTTPie CLI', kind: 'cli' };

  // Browser detection (order matters because Chrome/Edge/Opera include Safari tokens)
  let browser: string | null = null;
  if (/EdgA?\/|Edge\//i.test(ua)) {
    browser = 'Edge';
  } else if (/OPR\/|Opera/i.test(ua)) {
    browser = 'Opera';
  } else if (/Firefox\/|FxiOS\//i.test(ua)) {
    browser = 'Firefox';
  } else if (/Chrome\/|CriOS\//i.test(ua)) {
    browser = 'Chrome';
  } else if (/Safari\//i.test(ua)) {
    browser = 'Safari';
  }

  // OS detection (iOS/Android before macOS/Linux because iOS contains "like Mac OS X" and Android contains "Linux")
  let os: string | null = null;
  let kind: DeviceKind = 'desktop';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    os = 'iOS';
    kind = 'mobile';
  } else if (/Android/i.test(ua)) {
    os = 'Android';
    kind = 'mobile';
  } else if (/Windows/i.test(ua)) {
    os = 'Windows';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = 'macOS';
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }

  if (browser && os) {
    return { summary: `${browser} on ${os}`, kind };
  }
  if (browser) {
    return { summary: browser, kind };
  }
  if (os) {
    return { summary: os, kind };
  }

  const trimmed = ua.length > 48 ? `${ua.slice(0, 45)}...` : ua;
  return { summary: trimmed, kind: 'unknown' };
}

export function parseUserAgentSummary(raw?: string | null): string {
  return parseUserAgent(raw).summary;
}
