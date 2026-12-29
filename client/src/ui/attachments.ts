export const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MiB

export const ALLOWED_ATTACHMENT_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.pdf',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
  '.zip',
  '.tar',
  '.tar.gz',
  '.tgz',
  '.gz',
] as const;

export const ATTACHMENT_ACCEPT_ATTR = ALLOWED_ATTACHMENT_EXTENSIONS.join(',');

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function extractAttachmentExtension(filename: string): string {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.tar.gz')) return '.tar.gz';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0 || dot === lower.length - 1) return '';
  return lower.slice(dot);
}

export function getFileBadgeLabel(filename: string, mimeType: string): string {
  const ext = extractAttachmentExtension(filename);
  if (ext === '.tar.gz') return 'TGZ';
  if (ext) return ext.slice(1).toUpperCase().slice(0, 5);
  const slash = mimeType.indexOf('/');
  if (slash > 0) {
    return mimeType.slice(slash + 1).split(';')[0].toUpperCase().slice(0, 5);
  }
  return 'FILE';
}

export const ALLOWED_INLINE_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const;

export const INLINE_IMAGE_ACCEPT_ATTR = ALLOWED_INLINE_IMAGE_EXTENSIONS.join(',');

export const INLINE_IMAGE_MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const INLINE_ATTACHMENT_IMAGE_URL_RE =
  /^\/api\/boards\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/cards\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/download\?inline=1$/i;

const GENERIC_CLIPBOARD_NAMES = new Set([
  '',
  'image',
  'image.png',
  'image.jpg',
  'image.jpeg',
  'image.webp',
  'image.gif',
  'blob',
  'clipboard.png',
]);

/**
 * Strict allowlist for first-party card attachment inline image URLs rendered in Markdown.
 * Matches only `/api/boards/<uuid>/cards/<uuid>/attachments/<uuid>/download?inline=1`.
 */
export function isInlineAttachmentImageUrl(url: string): boolean {
  return INLINE_ATTACHMENT_IMAGE_URL_RE.test(url.trim());
}

/**
 * Extracts previewable raster image files from a clipboard DataTransfer on paste.
 * Yields to normal text pasting when non-empty plain text is also present on the clipboard
 * (e.g. rich text / spreadsheet snippets copied from Word, Excel, or web pages).
 */
export function extractPastedImageFiles(
  clipboardData: Pick<DataTransfer, 'items' | 'getData'> | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const plainText = typeof clipboardData.getData === 'function' ? clipboardData.getData('text/plain') : '';
  if (plainText && plainText.trim().length > 0) {
    return [];
  }
  const files: File[] = [];
  const items = clipboardData.items;
  if (!items) return files;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item.kind !== 'file') continue;
    const mime = (item.type || '').toLowerCase();
    if (!INLINE_IMAGE_MIME_TO_EXT[mime]) continue;
    const file = item.getAsFile();
    if (file) {
      files.push(file);
    }
  }
  return files;
}

/**
 * Generates a unique timestamped filename for generic OS clipboard screenshots
 * while preserving meaningful user filenames.
 */
export function normalizeInlineImageFile(file: File, now: Date = new Date()): File {
  const mime = (file.type || '').toLowerCase();
  const mimeExt = INLINE_IMAGE_MIME_TO_EXT[mime];
  const rawName = (file.name || '').trim();
  const rawLower = rawName.toLowerCase();
  const currentExt = extractAttachmentExtension(rawName);
  const hasValidImageExt =
    currentExt !== '' &&
    (ALLOWED_INLINE_IMAGE_EXTENSIONS as readonly string[]).includes(currentExt);

  if (!GENERIC_CLIPBOARD_NAMES.has(rawLower) && hasValidImageExt) {
    return file;
  }

  const ext = hasValidImageExt ? currentExt : mimeExt || '.png';
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const suffix = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  const nextName = `screenshot-${yyyy}${mm}${dd}-${hh}${mi}${ss}-${suffix}${ext}`;

  if (typeof File === 'undefined') {
    return file;
  }
  return new File([file], nextName, {
    type: file.type || 'image/png',
    lastModified: file.lastModified || now.getTime(),
  });
}

/**
 * Validates that a file is a supported inline raster image (PNG/JPG/WebP/GIF) within size limits.
 */
export function validateInlineImageFile(
  file: Pick<File, 'name' | 'size' | 'type'>,
  maxBytes: number = DEFAULT_MAX_ATTACHMENT_BYTES,
): string | null {
  if (file.size <= 0) {
    return `"${file.name || 'Image'}" is empty and cannot be uploaded.`;
  }
  if (file.size > maxBytes) {
    return `"${file.name || 'Image'}" (${formatFileSize(file.size)}) exceeds the ${formatFileSize(maxBytes)} limit.`;
  }
  const mime = (file.type || '').toLowerCase();
  const ext = extractAttachmentExtension(file.name || '');
  const validExt =
    ext !== '' && (ALLOWED_INLINE_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
  const validMime = mime !== '' && Boolean(INLINE_IMAGE_MIME_TO_EXT[mime]);

  if (!validExt && !validMime) {
    return `"${file.name || 'File'}" is not a supported inline image. Allowed: PNG, JPG, WebP, or GIF.`;
  }
  if (mime && !validMime) {
    return `"${file.name || 'File'}" is not a supported inline image. Allowed: PNG, JPG, WebP, or GIF.`;
  }
  return null;
}

/**
 * Builds the canonical first-party card attachment inline image preview URL.
 */
export function buildInlineAttachmentImageUrl(
  boardId: string,
  cardId: string,
  attachmentId: string,
): string {
  return `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/attachments/${encodeURIComponent(attachmentId)}/download?inline=1`;
}

/**
 * Builds safe Markdown syntax referencing a first-party card attachment inline preview.
 */
export function buildInlineImageMarkdown(
  filename: string,
  boardId: string,
  cardId: string,
  attachmentId: string,
): string {
  const safeAlt = (filename || 'image').replace(/[[\]\r\n]/g, '').trim() || 'image';
  return `![${safeAlt}](${buildInlineAttachmentImageUrl(boardId, cardId, attachmentId)})`;
}

export function validateFileForUpload(
  file: Pick<File, 'name' | 'size'>,
  maxBytes: number = DEFAULT_MAX_ATTACHMENT_BYTES,
  allowedExtensions: readonly string[] = ALLOWED_ATTACHMENT_EXTENSIONS,
): string | null {
  if (file.size <= 0) {
    return `"${file.name}" is empty and cannot be uploaded.`;
  }
  if (file.size > maxBytes) {
    return `"${file.name}" (${formatFileSize(file.size)}) exceeds the ${formatFileSize(maxBytes)} limit.`;
  }
  const ext = extractAttachmentExtension(file.name);
  if (!ext || !allowedExtensions.includes(ext)) {
    return `"${file.name}" has an unsupported file type. Allowed: images (PNG/JPG/WebP/GIF), PDF, docs/text, and ZIP/TAR/GZ archives.`;
  }
  return null;
}
