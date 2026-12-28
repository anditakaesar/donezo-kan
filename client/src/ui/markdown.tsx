import ReactMarkdown from 'react-markdown';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Strict URL sanitizer for Markdown links and images.
 * Allows ONLY http:, https:, mailto:, and safe relative paths (/ or #).
 * Strips control characters and blocks javascript:, data:, vbscript:, file:, etc.
 */
export function sanitizeMarkdownUrl(rawUrl: string): string {
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, '').trim();
  if (!cleaned) {
    return '';
  }

  // Allow safe same-origin relative links or anchor hashes (reject protocol-relative //evil.com)
  if (cleaned.startsWith('#') || (cleaned.startsWith('/') && !cleaned.startsWith('//'))) {
    return cleaned;
  }

  try {
    const parsed = new URL(cleaned);
    if (ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return cleaned;
    }
    return '';
  } catch {
    return '';
  }
}

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

/**
 * Renders untrusted user Markdown safely:
 * - Raw HTML tags are NEVER parsed as DOM (no rehype-raw).
 * - Links pass through `sanitizeMarkdownUrl` (strict http/https/mailto allowlist).
 * - External links receive `target="_blank" rel="noopener noreferrer nofollow"`.
 */
export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  return (
    <div className={className ? `md-prose ${className}` : 'md-prose'}>
      <ReactMarkdown
        urlTransform={(url) => sanitizeMarkdownUrl(url)}
        components={{
          a: ({ href, children, node: _node, ...props }) => {
            const safeHref = href ? sanitizeMarkdownUrl(href) : '';
            if (!safeHref) {
              return <span className="text-text-secondary">{children}</span>;
            }
            const isExternal = safeHref.startsWith('http:') || safeHref.startsWith('https:');
            return (
              <a
                {...props}
                href={safeHref}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer nofollow' : undefined}
              >
                {children}
              </a>
            );
          },
          // Disallow arbitrary external image tracking/XSS vectors in v1 descriptions/comments
          img: ({ alt }) => <span className="text-text-muted italic">[image: {alt || 'omitted'}]</span>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
