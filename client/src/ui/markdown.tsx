import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isInlineAttachmentImageUrl } from './attachments';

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

  // Allow safe same-origin relative links or anchor hashes
  // (reject protocol-relative //evil.com and backslash-normalized /\evil.com)
  if (
    cleaned.startsWith('#') ||
    (cleaned.startsWith('/') && !cleaned.startsWith('//') && !cleaned.includes('\\'))
  ) {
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

function InlineMarkdownImage({
  src,
  alt,
  onOpenImage,
}: {
  src: string;
  alt: string;
  onOpenImage?: (src: string, alt: string) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    return (
      <span className="my-1.5 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle px-2.5 py-1.5 text-xs text-text-muted">
        <ImageOff className="h-3.5 w-3.5 shrink-0" />
        <span>Image unavailable ({alt || 'attachment'}) — may be offline or deleted</span>
      </span>
    );
  }

  return (
    <span className="block my-2">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (onOpenImage) {
            onOpenImage(src, alt || 'Image');
          } else {
            window.open(src, '_blank', 'noopener,noreferrer');
          }
        }}
        title={alt ? `View ${alt}` : 'View image'}
        className="block max-w-full border border-border-light bg-surface-modal p-1 shadow-block-xs hover:border-brand-primary transition-colors cursor-zoom-in"
      >
        <img
          src={src}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
          className="block max-h-[420px] max-w-full object-contain"
        />
      </button>
    </span>
  );
}

export interface SafeMarkdownProps {
  content: string;
  className?: string;
  onOpenImage?: (src: string, alt: string) => void;
}

/**
 * Renders untrusted user Markdown safely:
 * - Raw HTML tags are NEVER parsed as DOM (no rehype-raw).
 * - Links pass through `sanitizeMarkdownUrl` (strict http/https/mailto allowlist).
 * - External links receive `target="_blank" rel="noopener noreferrer nofollow"`.
 * - Inline images are rendered ONLY for verified same-origin card attachment preview URLs
 *   (`/api/boards/<uuid>/cards/<uuid>/attachments/<uuid>/download?inline=1`);
 *   arbitrary external URLs remain safely omitted.
 */
export function SafeMarkdown({ content, className, onOpenImage }: SafeMarkdownProps) {
  return (
    <div className={className ? `md-prose ${className}` : 'md-prose'}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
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
                onClick={(e) => e.stopPropagation()}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer nofollow' : undefined}
              >
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            const safeSrc = src ? sanitizeMarkdownUrl(src) : '';
            if (!safeSrc || !isInlineAttachmentImageUrl(safeSrc)) {
              return <span className="text-text-muted italic">[image: {alt || 'omitted'}]</span>;
            }
            return (
              <InlineMarkdownImage
                src={safeSrc}
                alt={alt || ''}
                onOpenImage={onOpenImage}
              />
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
