import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MutableRefObject,
} from 'react';
import {
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  ImagePlus,
  Paperclip,
  RefreshCw,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { BoardRole } from '../../types/auth';
import type { CardAttachmentEntity } from '../../types/board';
import {
  ALLOWED_ATTACHMENT_EXTENSIONS,
  ATTACHMENT_ACCEPT_ATTR,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  formatFileSize,
  getFileBadgeLabel,
  validateFileForUpload,
} from '../../ui/attachments';
import { formatRelativeTime } from '../../ui/presets';

export interface CardAttachmentsSectionProps {
  boardId: string;
  cardId: string;
  isOnline: boolean;
  canWrite: boolean;
  effectiveRole?: BoardRole;
  currentUserId?: string;
  readOnly?: boolean;
  /** Preloaded attachments for read-only archived card previews (skips extra list fetch). */
  preloadedAttachments?: CardAttachmentEntity[];
  /** Optional ref wired to open the hidden file picker from the CardDetailModal sidebar button. */
  triggerUploadRef?: MutableRefObject<(() => void) | null>;
  /** Incremented by parent when an inline image is uploaded from Description/Comments. */
  refreshSignal?: number;
  /** Inserts an existing image attachment as Markdown into the card's Description editor. */
  onInsertIntoDescription?: (att: CardAttachmentEntity) => void;
}

function isArchiveExt(filename: string): boolean {
  const lower = filename.toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz') ||
    lower.endsWith('.gz')
  );
}

export function CardAttachmentsSection({
  boardId,
  cardId,
  isOnline,
  canWrite,
  effectiveRole,
  currentUserId,
  readOnly = false,
  preloadedAttachments,
  triggerUploadRef,
  refreshSignal = 0,
  onInsertIntoDescription,
}: CardAttachmentsSectionProps) {
  const [attachments, setAttachments] = useState<CardAttachmentEntity[]>(
    preloadedAttachments ?? [],
  );
  const [maxBytes, setMaxBytes] = useState<number>(DEFAULT_MAX_ATTACHMENT_BYTES);
  const [maxPerCard, setMaxPerCard] = useState<number>(50);
  const [allowedExtensions, setAllowedExtensions] = useState<readonly string[]>(
    ALLOWED_ATTACHMENT_EXTENSIONS,
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [uploadingCount, setUploadingCount] = useState<number>(0);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [lightboxItem, setLightboxItem] = useState<CardAttachmentEntity | null>(null);

  const sectionRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const canUpload = !readOnly && canWrite && isOnline;

  useEffect(() => {
    if (preloadedAttachments !== undefined) {
      setAttachments(preloadedAttachments);
    }
  }, [preloadedAttachments]);

  const loadAttachments = useCallback(
    async (signal?: AbortSignal) => {
      if (preloadedAttachments !== undefined) return;
      if (!isOnline) return;
      setLoading(true);
      setError(null);
      try {
        const res = await defaultApiClient.listCardAttachments(boardId, cardId, signal);
        setAttachments(res.attachments);
        if (res.maxFileSizeBytes > 0) setMaxBytes(res.maxFileSizeBytes);
        if (res.maxAttachmentsPerCard > 0) setMaxPerCard(res.maxAttachmentsPerCard);
        if (res.allowedExtensions.length > 0) setAllowedExtensions(res.allowedExtensions);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof ApiError ? err.message : 'Failed to load attachments.');
      } finally {
        setLoading(false);
      }
    },
    [boardId, cardId, isOnline, preloadedAttachments],
  );

  useEffect(() => {
    if (preloadedAttachments !== undefined) return;
    setAttachments([]);
    setError(null);
    setLightboxItem(null);
    if (!isOnline) return;
    const controller = new AbortController();
    void loadAttachments(controller.signal);
    return () => controller.abort();
  }, [boardId, cardId, isOnline, loadAttachments, preloadedAttachments]);

  useEffect(() => {
    if (preloadedAttachments !== undefined) return;
    if (refreshSignal <= 0 || !isOnline) return;
    const controller = new AbortController();
    void loadAttachments(controller.signal);
    return () => controller.abort();
  }, [refreshSignal, isOnline, loadAttachments, preloadedAttachments]);

  useEffect(() => {
    if (!triggerUploadRef) return;
    triggerUploadRef.current = () => {
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      if (canUpload) {
        fileInputRef.current?.click();
      }
    };
    return () => {
      triggerUploadRef.current = null;
    };
  }, [triggerUploadRef, canUpload]);

  // Close lightbox on Escape without closing the parent CardDetailModal.
  useEffect(() => {
    if (!lightboxItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightboxItem]);

  async function uploadFiles(files: FileList | File[]) {
    if (!canUpload) return;
    const list = Array.from(files);
    if (list.length === 0) return;

    setError(null);
    const errors: string[] = [];
    setUploadingCount(list.length);

    try {
      for (const file of list) {
        const validationErr = validateFileForUpload(file, maxBytes, allowedExtensions);
        if (validationErr) {
          errors.push(validationErr);
          continue;
        }
        try {
          const res = await defaultApiClient.uploadCardAttachment(boardId, cardId, file);
          setAttachments((prev) => [res.attachment, ...prev.filter((a) => a.id !== res.attachment.id)]);
        } catch (err) {
          const msg = err instanceof ApiError ? err.message : `Failed to upload "${file.name}".`;
          errors.push(msg);
        }
      }
    } finally {
      setUploadingCount(0);
    }

    if (errors.length > 0) {
      setError(errors.join(' '));
    }
  }

  function handleFileInputChange(e: ChangeEvent<HTMLInputElement>) {
    if (e.target.files && e.target.files.length > 0) {
      void uploadFiles(e.target.files);
    }
    e.target.value = '';
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    if (!canUpload) return;
    e.preventDefault();
    e.stopPropagation();
    if (!dragActive) setDragActive(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!canUpload) return;
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    if (!canUpload) return;
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files);
    }
  }

  function canDeleteAttachment(att: CardAttachmentEntity): boolean {
    if (readOnly || !canWrite || !isOnline) return false;
    if (effectiveRole === 'owner') return true;
    return Boolean(currentUserId && att.uploaderUserId && att.uploaderUserId === currentUserId);
  }

  async function handleDelete(att: CardAttachmentEntity) {
    if (!canDeleteAttachment(att)) return;
    if (!window.confirm(`Delete attachment "${att.filename}"?`)) return;
    setDeletingId(att.id);
    setError(null);
    try {
      await defaultApiClient.deleteCardAttachment(boardId, cardId, att.id);
      setAttachments((prev) => prev.filter((item) => item.id !== att.id));
      if (lightboxItem?.id === att.id) {
        setLightboxItem(null);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete attachment.');
    } finally {
      setDeletingId(null);
    }
  }

  // In read-only archived card previews, hide the section entirely when there are no attachments.
  if (readOnly && attachments.length === 0) {
    return null;
  }

  return (
    <section ref={sectionRef} className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Paperclip className="h-4 w-4 text-text-secondary" />
          <h3 className="text-sm font-semibold text-text-primary">
            Attachments ({attachments.length})
          </h3>
        </div>

        {!readOnly && (
          <div className="flex items-center gap-1.5">
            {isOnline && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAttachments()}
                title="Refresh attachments"
                className="h-8 px-2.5 inline-flex items-center gap-1.5 border border-border-light bg-surface-subtle hover:bg-surface-hover text-xs font-medium text-text-secondary hover:text-text-primary disabled:opacity-50 cursor-pointer shadow-block-xs"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
            {canWrite && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ATTACHMENT_ACCEPT_ATTR}
                  onChange={handleFileInputChange}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={!isOnline || uploadingCount > 0 || attachments.length >= maxPerCard}
                  onClick={() => fileInputRef.current?.click()}
                  title={
                    !isOnline
                      ? 'Uploading attachments requires an active connection'
                      : attachments.length >= maxPerCard
                        ? `Maximum ${maxPerCard} attachments per card reached`
                        : 'Upload files'
                  }
                  className="h-8 px-3 inline-flex items-center gap-1.5 border border-brand-primary-hover bg-brand-primary hover:bg-brand-primary-hover text-xs font-medium text-white disabled:opacity-50 cursor-pointer shadow-block-xs"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {uploadingCount > 0 ? 'Uploading...' : 'Upload'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Offline notice */}
      {!isOnline && (
        <div className="flex items-center gap-2 border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>File attachments are only available when online.</span>
        </div>
      )}

      {/* Error banner */}
      {error && (
        <div className="flex items-start justify-between gap-2 border border-red-200 bg-red-50 px-3 py-2 text-xs text-status-danger">
          <span className="break-words">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss attachment error"
            className="h-5 w-5 inline-flex items-center justify-center shrink-0 hover:bg-red-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Drag & drop area + list */}
      {isOnline && (
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`space-y-2 transition-colors ${
            dragActive ? 'border-2 border-dashed border-brand-action bg-teal-50/60 p-2' : ''
          }`}
        >
          {loading && attachments.length === 0 ? (
            <p className="text-xs text-text-muted py-1">Loading attachments...</p>
          ) : attachments.length === 0 ? (
            canUpload ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full border border-dashed border-border-light bg-surface-subtle hover:bg-surface-hover px-3.5 py-3 text-left text-xs text-text-muted cursor-pointer"
              >
                Drop files here or click <strong className="text-text-primary">Upload</strong> ·
                Images (PNG/JPG/WebP/GIF), PDF, docs/text, ZIP/TAR · up to {formatFileSize(maxBytes)}
              </button>
            ) : (
              <p className="text-xs text-text-muted">No attachments yet.</p>
            )
          ) : (
            <div className="space-y-2">
              {attachments.map((att) => {
                const downloadUrl = defaultApiClient.getAttachmentDownloadUrl(
                  boardId,
                  cardId,
                  att.id,
                  false,
                );
                const inlineUrl = att.isImage
                  ? defaultApiClient.getAttachmentDownloadUrl(boardId, cardId, att.id, true)
                  : null;
                const badge = getFileBadgeLabel(att.filename, att.mimeType);
                const deletable = canDeleteAttachment(att);

                return (
                  <div
                    key={att.id}
                    className="flex items-center gap-3 border border-border-light bg-surface-subtle p-2 shadow-block-xs"
                  >
                    {/* Thumbnail or file-type badge */}
                    {att.isImage && inlineUrl ? (
                      <button
                        type="button"
                        onClick={() => setLightboxItem(att)}
                        title={`Preview ${att.filename}`}
                        className="h-11 w-14 shrink-0 border border-border-light bg-surface-modal overflow-hidden cursor-pointer hover:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/30"
                      >
                        <img
                          src={inlineUrl}
                          alt={att.filename}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ) : (
                      <a
                        href={downloadUrl}
                        download={att.filename}
                        className="h-11 w-14 shrink-0 border border-border-light bg-surface-modal flex flex-col items-center justify-center gap-0.5 text-text-secondary hover:border-brand-action hover:text-text-primary"
                        title={`Download ${att.filename}`}
                      >
                        {isArchiveExt(att.filename) ? (
                          <FileArchive className="h-3.5 w-3.5" />
                        ) : (
                          <FileText className="h-3.5 w-3.5" />
                        )}
                        <span className="text-[9px] font-bold tracking-wider uppercase">{badge}</span>
                      </a>
                    )}

                    {/* Filename & metadata */}
                    <div className="flex-1 min-w-0">
                      {att.isImage ? (
                        <button
                          type="button"
                          onClick={() => setLightboxItem(att)}
                          className="block max-w-full text-left text-xs font-semibold text-text-primary hover:text-brand-primary truncate cursor-pointer"
                          title={att.filename}
                        >
                          {att.filename}
                        </button>
                      ) : (
                        <a
                          href={downloadUrl}
                          download={att.filename}
                          className="block max-w-full text-xs font-semibold text-text-primary hover:text-brand-primary truncate"
                          title={att.filename}
                        >
                          {att.filename}
                        </a>
                      )}
                      <p className="text-[11px] text-text-muted truncate">
                        {formatFileSize(att.sizeBytes)} · {att.uploaderName} ·{' '}
                        {formatRelativeTime(att.createdAt)}
                      </p>
                    </div>

                    {/* Row actions — uniform h-8 */}
                    <div className="flex items-center gap-1 shrink-0">
                      {att.isImage && canWrite && !readOnly && onInsertIntoDescription && (
                        <button
                          type="button"
                          onClick={() => onInsertIntoDescription(att)}
                          title="Insert image into description"
                          aria-label={`Insert ${att.filename} into description`}
                          className="h-8 px-2.5 inline-flex items-center gap-1 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary cursor-pointer shadow-block-xs"
                        >
                          <ImagePlus className="h-3.5 w-3.5 text-brand-primary" />
                          <span className="hidden md:inline">Insert</span>
                        </button>
                      )}
                      <a
                        href={downloadUrl}
                        download={att.filename}
                        title={`Download ${att.filename}`}
                        className="h-8 px-2.5 inline-flex items-center gap-1 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary shadow-block-xs"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Download</span>
                      </a>
                      {deletable && (
                        <button
                          type="button"
                          disabled={deletingId === att.id}
                          onClick={() => void handleDelete(att)}
                          title={`Delete ${att.filename}`}
                          aria-label={`Delete ${att.filename}`}
                          className="h-8 w-8 inline-flex items-center justify-center border border-red-200 bg-red-50 hover:bg-red-100 text-status-danger disabled:opacity-50 cursor-pointer shadow-block-xs"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {canUpload && attachments.length < maxPerCard && (
                <p className="text-[11px] text-text-muted">
                  Tip: drop files onto this section to upload (max {formatFileSize(maxBytes)} each,{' '}
                  {attachments.length}/{maxPerCard} used).
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Safe Raster Image Lightbox Modal */}
      {lightboxItem && lightboxItem.isImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setLightboxItem(null);
          }}
        >
          <div className="max-w-5xl w-full max-h-[90vh] flex flex-col bg-surface-modal border border-border-light shadow-block-lg">
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border-light bg-surface-subtle shrink-0">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-text-primary truncate">
                  {lightboxItem.filename}
                </p>
                <p className="text-[11px] text-text-muted">
                  {formatFileSize(lightboxItem.sizeBytes)} · Uploaded by {lightboxItem.uploaderName}{' '}
                  · {formatRelativeTime(lightboxItem.createdAt)}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={defaultApiClient.getAttachmentDownloadUrl(
                    boardId,
                    cardId,
                    lightboxItem.id,
                    true,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-2.5 inline-flex items-center gap-1.5 border border-border-light bg-surface-modal hover:bg-surface-hover text-xs font-medium text-text-primary shadow-block-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Open
                </a>
                <a
                  href={defaultApiClient.getAttachmentDownloadUrl(
                    boardId,
                    cardId,
                    lightboxItem.id,
                    false,
                  )}
                  download={lightboxItem.filename}
                  className="h-8 px-2.5 inline-flex items-center gap-1.5 border border-brand-primary-hover bg-brand-primary hover:bg-brand-primary-hover text-xs font-medium text-white shadow-block-xs"
                >
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  aria-label="Close image preview"
                  className="h-8 w-8 inline-flex items-center justify-center border border-border-light bg-surface-modal hover:bg-surface-hover text-text-secondary hover:text-text-primary cursor-pointer shadow-block-xs"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-900 flex items-center justify-center p-4">
              <img
                src={defaultApiClient.getAttachmentDownloadUrl(
                  boardId,
                  cardId,
                  lightboxItem.id,
                  true,
                )}
                alt={lightboxItem.filename}
                className="max-w-full max-h-[75vh] object-contain border border-white/10 bg-slate-950"
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
