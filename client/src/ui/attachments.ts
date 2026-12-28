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
