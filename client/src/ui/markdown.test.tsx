import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SafeMarkdown, sanitizeMarkdownUrl } from './markdown';

describe('SafeMarkdown XSS & URL sanitization', () => {
  it('blocks dangerous URL schemes including obfuscated javascript: and data: URIs', () => {
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('  JaVaScRiPt:alert(document.cookie)')).toBe('');
    expect(sanitizeMarkdownUrl('java\tscript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeMarkdownUrl('//evil.example.com/phish')).toBe('');
  });

  it('allows safe http, https, mailto, and relative URLs', () => {
    expect(sanitizeMarkdownUrl('https://designinginterfaces.com')).toBe(
      'https://designinginterfaces.com',
    );
    expect(sanitizeMarkdownUrl('http://localhost:8080/docs')).toBe('http://localhost:8080/docs');
    expect(sanitizeMarkdownUrl('mailto:team@example.com')).toBe('mailto:team@example.com');
    expect(sanitizeMarkdownUrl('#section-1')).toBe('#section-1');
    expect(sanitizeMarkdownUrl('/projects/1/boards/2')).toBe('/projects/1/boards/2');
  });

  it('never renders raw HTML script/img tags or javascript: hrefs in rendered markup', () => {
    const payload = [
      'Hello **world**',
      '<script>alert("xss")</script>',
      '<img src=x onerror=alert(1)>',
      '[Click me](javascript:alert(1))',
      '[Data link](data:text/html;base64,PHNjcmlwdD4=)',
      '[Safe](https://example.com)',
    ].join('\n\n');

    const html = renderToStaticMarkup(<SafeMarkdown content={payload} />);

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:text/html');
    expect(html).not.toContain('node=');
    // Raw HTML tags must be safely HTML-escaped as inert text
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img');
    expect(html).toContain('<strong>world</strong>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });
});
