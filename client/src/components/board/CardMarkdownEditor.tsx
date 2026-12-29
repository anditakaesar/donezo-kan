import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  ButtonWithTooltip,
  CodeToggle,
  CreateLink,
  DiffSourceToggleWrapper,
  InsertCodeBlock,
  InsertTable,
  InsertThematicBreak,
  ListsToggle,
  MDXEditor,
  Separator,
  StrikeThroughSupSubToggles,
  UndoRedo,
  codeBlockPlugin,
  codeMirrorPlugin,
  diffSourcePlugin,
  headingsPlugin,
  imagePlugin,
  insertImage$,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  usePublisher,
  type MDXEditorMethods,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';
import { ImagePlus } from 'lucide-react';
import {
  INLINE_IMAGE_ACCEPT_ATTR,
  isInlineAttachmentImageUrl,
  normalizeInlineImageFile,
  validateInlineImageFile,
} from '../../ui/attachments';
import { sanitizeMarkdownUrl } from '../../ui/markdown';

export interface CardMarkdownEditorHandle {
  getMarkdown: () => string;
  setMarkdown: (value: string) => void;
  insertMarkdown: (value: string) => void;
  focus: () => void;
}

export interface CardMarkdownEditorProps {
  initialMarkdown: string;
  isOnline: boolean;
  uploadingCount: number;
  onChange: (markdown: string) => void;
  onUploadImage: (file: File) => Promise<string>;
  onUploadError: (message: string | null) => void;
  onRequestSave?: () => void;
}

const CODE_BLOCK_LANGUAGES: Record<string, string> = {
  txt: 'Plain text',
  js: 'JavaScript',
  ts: 'TypeScript',
  tsx: 'TSX',
  go: 'Go',
  py: 'Python',
  sql: 'SQL',
  bash: 'Bash',
  json: 'JSON',
  yaml: 'YAML',
  html: 'HTML',
  css: 'CSS',
  md: 'Markdown',
};

interface EditorToolbarState {
  isOnline: boolean;
  uploadingCount: number;
  onUploadError: (message: string | null) => void;
}

const EditorToolbarContext = createContext<EditorToolbarState>({
  isOnline: true,
  uploadingCount: 0,
  onUploadError: () => undefined,
});

function ToolbarImageUploadButton() {
  const { isOnline, uploadingCount, onUploadError } = useContext(EditorToolbarContext);
  const insertImage = usePublisher(insertImage$);
  const inputRef = useRef<HTMLInputElement>(null);
  const disabled = !isOnline || uploadingCount > 0;

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    if (!isOnline) {
      onUploadError('Connect to the internet to upload images.');
      return;
    }
    onUploadError(null);
    for (const rawFile of files) {
      const normalized = normalizeInlineImageFile(rawFile);
      const err = validateInlineImageFile(normalized);
      if (err) {
        onUploadError(err);
        continue;
      }
      insertImage({ file: normalized, altText: normalized.name });
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={INLINE_IMAGE_ACCEPT_ATTR}
        onChange={handleFileChange}
        className="hidden"
      />
      <ButtonWithTooltip
        title={isOnline ? 'Upload & insert image (PNG, JPG, WebP, GIF)' : 'Connect to upload images'}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlus className="h-4 w-4" />
      </ButtonWithTooltip>
    </>
  );
}

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-theme-mode') === 'dark';
}

export const CardMarkdownEditor = forwardRef<CardMarkdownEditorHandle, CardMarkdownEditorProps>(
  function CardMarkdownEditor(
    {
      initialMarkdown,
      isOnline,
      uploadingCount,
      onChange,
      onUploadImage,
      onUploadError,
      onRequestSave,
    },
    ref,
  ) {
    const editorRef = useRef<MDXEditorMethods>(null);
    const [isDark, setIsDark] = useState<boolean>(readIsDarkTheme);

    // Keep latest callbacks in refs so MDXEditor plugins array stays referentially stable
    const isOnlineRef = useRef(isOnline);
    isOnlineRef.current = isOnline;
    const onUploadImageRef = useRef(onUploadImage);
    onUploadImageRef.current = onUploadImage;
    const onUploadErrorRef = useRef(onUploadError);
    onUploadErrorRef.current = onUploadError;

    const toolbarContextValue = useMemo<EditorToolbarState>(
      () => ({
        isOnline,
        uploadingCount,
        onUploadError: (msg) => onUploadErrorRef.current(msg),
      }),
      [isOnline, uploadingCount],
    );

    // Live-sync dark-theme class when user switches themes while editing
    useEffect(() => {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
      const root = document.documentElement;
      const observer = new MutationObserver(() => setIsDark(readIsDarkTheme()));
      observer.observe(root, { attributes: true, attributeFilter: ['data-theme-mode'] });
      return () => observer.disconnect();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        getMarkdown: () => editorRef.current?.getMarkdown() ?? initialMarkdown,
        setMarkdown: (value: string) => editorRef.current?.setMarkdown(value),
        insertMarkdown: (value: string) => editorRef.current?.insertMarkdown(value),
        focus: () => editorRef.current?.focus(undefined, { defaultSelection: 'rootEnd' }),
      }),
      [initialMarkdown],
    );

    const plugins = useMemo(
      () => [
        headingsPlugin({ allowedHeadingLevels: [1, 2, 3] }),
        listsPlugin(),
        quotePlugin(),
        thematicBreakPlugin(),
        linkPlugin({
          validateUrl: (url) => Boolean(sanitizeMarkdownUrl(url)),
        }),
        linkDialogPlugin(),
        tablePlugin(),
        codeBlockPlugin({ defaultCodeBlockLanguage: 'txt' }),
        codeMirrorPlugin({
          codeBlockLanguages: CODE_BLOCK_LANGUAGES,
        }),
        imagePlugin({
          disableImageResize: true,
          disableImageSettingsButton: true,
          imagePreviewHandler: async (src) => {
            const safe = sanitizeMarkdownUrl(src);
            if (!safe || !isInlineAttachmentImageUrl(safe)) {
              return '';
            }
            return safe;
          },
          imageUploadHandler: async (rawFile) => {
            if (!isOnlineRef.current) {
              const msg = 'Connect to the internet to upload pasted or dropped images.';
              onUploadErrorRef.current(msg);
              throw new Error(msg);
            }
            const normalized = normalizeInlineImageFile(rawFile);
            const validationErr = validateInlineImageFile(normalized);
            if (validationErr) {
              onUploadErrorRef.current(validationErr);
              throw new Error(validationErr);
            }
            onUploadErrorRef.current(null);
            return onUploadImageRef.current(normalized);
          },
        }),
        diffSourcePlugin({
          viewMode: 'rich-text',
          diffMarkdown: initialMarkdown,
        }),
        markdownShortcutPlugin(),
        toolbarPlugin({
          toolbarContents: () => (
            <DiffSourceToggleWrapper options={['rich-text', 'source']}>
              <UndoRedo />
              <Separator />
              <BlockTypeSelect />
              <Separator />
              <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
              <StrikeThroughSupSubToggles options={['Strikethrough']} />
              <CodeToggle />
              <Separator />
              <ListsToggle />
              <Separator />
              <CreateLink />
              <ToolbarImageUploadButton />
              <InsertTable />
              <InsertCodeBlock />
              <InsertThematicBreak />
            </DiffSourceToggleWrapper>
          ),
        }),
      ],
      // Plugins are intentionally built once per editor mount; live props flow through refs.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    return (
      <EditorToolbarContext.Provider value={toolbarContextValue}>
        <div
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && onRequestSave) {
              e.preventDefault();
              onRequestSave();
            }
          }}
        >
          <MDXEditor
            ref={editorRef}
            markdown={initialMarkdown}
            onChange={(md) => onChange(md)}
            onError={({ error }) => onUploadError(error)}
            suppressHtmlProcessing
            autoFocus={{ defaultSelection: 'rootEnd', preventScroll: true }}
            placeholder="Add a detailed description (Markdown shortcuts supported — type #, -, >, ``` or paste images)..."
            className={`donezo-mdx-editor${isDark ? ' dark-theme' : ''}`}
            contentEditableClassName="md-prose donezo-mdx-content"
            plugins={plugins}
          />
        </div>
      </EditorToolbarContext.Provider>
    );
  },
);

export default CardMarkdownEditor;
