import { describe, expect, it } from 'vitest';
import {
  buildInlineImageMarkdown,
  extractAttachmentExtension,
  extractPastedImageFiles,
  formatFileSize,
  getFileBadgeLabel,
  isInlineAttachmentImageUrl,
  normalizeInlineImageFile,
  validateFileForUpload,
  validateInlineImageFile,
} from './attachments';

const BOARD_ID = '11111111-1111-4111-8111-111111111111';
const CARD_ID = '22222222-2222-4222-8222-222222222222';
const ATT_ID = '33333333-3333-4333-8333-333333333333';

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

  it('strictly allowlists only first-party card attachment inline download URLs', () => {
    const valid = `/api/boards/${BOARD_ID}/cards/${CARD_ID}/attachments/${ATT_ID}/download?inline=1`;
    expect(isInlineAttachmentImageUrl(valid)).toBe(true);

    expect(isInlineAttachmentImageUrl('https://evil.example/tracker.png')).toBe(false);
    expect(isInlineAttachmentImageUrl('data:image/png;base64,iVBOR')).toBe(false);
    expect(isInlineAttachmentImageUrl(`//evil.example${valid}`)).toBe(false);
    expect(
      isInlineAttachmentImageUrl(
        `/api/boards/${BOARD_ID}/cards/${CARD_ID}/attachments/${ATT_ID}/download`,
      ),
    ).toBe(false);
    expect(
      isInlineAttachmentImageUrl(
        `/api/boards/${BOARD_ID}/cards/${CARD_ID}/attachments/${ATT_ID}/download?inline=1&x=2`,
      ),
    ).toBe(false);
    expect(
      isInlineAttachmentImageUrl(
        `/api/boards/../cards/${CARD_ID}/attachments/${ATT_ID}/download?inline=1`,
      ),
    ).toBe(false);
  });

  it('validates inline raster images and rejects non-raster files', () => {
    expect(validateInlineImageFile({ name: 'ui.png', size: 1000, type: 'image/png' }, 4096)).toBeNull();
    expect(validateInlineImageFile({ name: 'photo.webp', size: 1000, type: 'image/webp' }, 4096)).toBeNull();
    expect(validateInlineImageFile({ name: 'empty.png', size: 0, type: 'image/png' }, 4096)).toMatch(/empty/i);
    expect(validateInlineImageFile({ name: 'big.jpg', size: 5000, type: 'image/jpeg' }, 4096)).toMatch(/exceeds/i);
    expect(validateInlineImageFile({ name: 'logo.svg', size: 300, type: 'image/svg+xml' }, 4096)).toMatch(/supported inline image/i);
    expect(validateInlineImageFile({ name: 'doc.pdf', size: 300, type: 'application/pdf' }, 4096)).toMatch(/supported inline image/i);
  });

  it('normalizes generic clipboard screenshot filenames while keeping meaningful names', () => {
    const fixedDate = new Date(2026, 11, 28, 15, 18, 9);
    const generic = new File(['abc'], 'image.png', { type: 'image/png' });
    const normalized = normalizeInlineImageFile(generic, fixedDate);
    expect(normalized.name).toMatch(/^screenshot-20261228-151809-\d{3}\.png$/);

    const named = new File(['abc'], 'wireframe-v2.webp', { type: 'image/webp' });
    expect(normalizeInlineImageFile(named, fixedDate).name).toBe('wireframe-v2.webp');
  });

  it('builds safe Markdown image snippets escaping brackets in alt text', () => {
    const md = buildInlineImageMarkdown('ui [final]\nshot.png', BOARD_ID, CARD_ID, ATT_ID);
    expect(md).toBe(
      `![ui finalshot.png](/api/boards/${BOARD_ID}/cards/${CARD_ID}/attachments/${ATT_ID}/download?inline=1)`,
    );
  });

  it('extracts pasted image files and yields when plain text is also on the clipboard', () => {
    const imgFile = new File(['pngbytes'], 'image.png', { type: 'image/png' });
    const imageOnlyClipboard = {
      getData: () => '',
      items: [
        {
          kind: 'file',
          type: 'image/png',
          getAsFile: () => imgFile,
        },
      ] as unknown as DataTransferItemList,
    };
    expect(extractPastedImageFiles(imageOnlyClipboard)).toEqual([imgFile]);

    const richTextClipboard = {
      getData: (fmt: string) => (fmt === 'text/plain' ? 'Copied cell text' : ''),
      items: [
        {
          kind: 'file',
          type: 'image/png',
          getAsFile: () => imgFile,
        },
      ] as unknown as DataTransferItemList,
    };
    expect(extractPastedImageFiles(richTextClipboard)).toEqual([]);
  });
});
