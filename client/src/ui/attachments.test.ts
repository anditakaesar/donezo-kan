import { describe, expect, it } from 'vitest';
import {
  extractAttachmentExtension,
  formatFileSize,
  getFileBadgeLabel,
  validateFileForUpload,
} from './attachments';

describe('attachments UI helpers', () => {
  it('formats byte sizes cleanly', () => {
    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(25 * 1024 * 1024)).toBe('25 MB');
  });

  it('extracts single and compound extensions', () => {
    expect(extractAttachmentExtension('archive.TAR.GZ')).toBe('.tar.gz');
    expect(extractAttachmentExtension('photo.PNG')).toBe('.png');
    expect(extractAttachmentExtension('noext')).toBe('');
  });

  it('produces short uppercase badge labels', () => {
    expect(getFileBadgeLabel('spec.pdf', 'application/pdf')).toBe('PDF');
    expect(getFileBadgeLabel('backup.tar.gz', 'application/gzip')).toBe('TGZ');
    expect(getFileBadgeLabel('report.docx', 'application/octet-stream')).toBe('DOCX');
  });

  it('validates allowed extensions, empty files, and size limits', () => {
    expect(validateFileForUpload({ name: 'shot.png', size: 1024 }, 4096)).toBeNull();
    expect(validateFileForUpload({ name: 'spec.pdf', size: 2048 }, 4096)).toBeNull();
    expect(validateFileForUpload({ name: 'empty.txt', size: 0 }, 4096)).toMatch(/empty/i);
    expect(validateFileForUpload({ name: 'huge.zip', size: 5000 }, 4096)).toMatch(/exceeds/i);
    expect(validateFileForUpload({ name: 'vector.svg', size: 200 }, 4096)).toMatch(/unsupported/i);
    expect(validateFileForUpload({ name: 'page.html', size: 200 }, 4096)).toMatch(/unsupported/i);
  });
});
