import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { bodyClass, buttonClass, errorText, helpApi, inputClass } from './helpApi';

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const TOOLS = ['heading', 'subheading', 'paragraph', 'bold', 'italic', 'bullets', 'numbers', 'link', 'table', 'row'] as const;
type Tool = (typeof TOOLS)[number];

export interface RichTextEditorProps {
  /** Read once. It is drawn as it is: only text that the server or `cleanDescription` has cleaned. */
  initial: string;
  dir: 'ltr' | 'rtl' | 'auto';
  onChange: (html: string) => void;
  tools?: readonly Tool[];
  /** Puts a picture on the server and returns its address. A picture can also be pasted. */
  uploadImage?: (file: File) => Promise<string>;
  label?: string;
  placeholder?: string;
  /** A picture is on its way: what is saved now would lose it. */
  onUploading?: (uploading: boolean) => void;
  testId?: string;
  className?: string;
}

/** The browser's own editing commands. The server cleans whatever comes out of it. */
export function RichTextEditor({
  initial,
  dir,
  onChange,
  tools: shown = TOOLS,
  uploadImage = async (file) => (await helpApi.uploadImage(file)).url,
  label,
  placeholder,
  onUploading,
  testId = 'help-editor-body',
  className = 'min-h-60',
}: RichTextEditorProps) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const [html] = useState(initial);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState(0);
  const uploading = uploads > 0;
  useEffect(() => {
    onUploading?.(uploading);
    return () => onUploading?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a start and an end are told
  }, [uploading]);

  const changed = () => onChange(area.current?.innerHTML ?? '');

  function remember(): void {
    const selection = window.getSelection();
    if (selection?.rangeCount && area.current?.contains(selection.anchorNode)) range.current = selection.getRangeAt(0);
  }

  function run(command: string, value?: string): void {
    area.current?.focus();
    if (range.current) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range.current);
    }
    document.execCommand(command, false, value);
    remember();
    changed();
  }

  function addRow(): void {
    const row = range.current?.startContainer.parentElement?.closest('tr');
    if (!row) return;
    const copy = row.cloneNode(true) as HTMLTableRowElement;
    copy.querySelectorAll('td,th').forEach((cell) => (cell.innerHTML = '<br>'));
    row.after(copy);
    changed();
  }

  async function addImage(file: File): Promise<void> {
    setError(null);
    setUploads((n) => n + 1);
    try {
      const url = await uploadImage(file);
      run('insertHTML', `<img src="${escapeAttr(url)}" alt="${escapeAttr(file.name)}">`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUploads((n) => n - 1);
    }
  }

  const cell = '<td><br></td>';
  const actions: Record<Tool, () => void> = {
    heading: () => run('formatBlock', 'h2'),
    subheading: () => run('formatBlock', 'h3'),
    paragraph: () => run('formatBlock', 'p'),
    bold: () => run('bold'),
    italic: () => run('italic'),
    bullets: () => run('insertUnorderedList'),
    numbers: () => run('insertOrderedList'),
    link: () => setLink('https://'),
    table: () => run('insertHTML', `<table><tbody>${`<tr>${cell.repeat(3)}</tr>`.repeat(3)}</tbody></table><p><br></p>`),
    row: addRow,
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {shown.map((name) => (
          <button key={name} type="button" className={buttonClass} onMouseDown={(e) => e.preventDefault()} onClick={actions[name]}>
            {t(`helpCenter.editor.${name}`)}
          </button>
        ))}
        <label className={clsx(buttonClass, 'inline-flex items-center')}>
          {t('helpCenter.editor.image')}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void addImage(file);
            }}
          />
        </label>
      </div>
      {link !== null && (
        <div className="flex gap-2">
          <input className={clsx(inputClass, 'flex-1')} dir="ltr" value={link} aria-label={t('helpCenter.editor.link')} onChange={(e) => setLink(e.target.value)} />
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              const href = link.trim();
              if (range.current?.collapsed === false) run('createLink', href);
              else run('insertHTML', `<a href="${escapeAttr(href)}">${escapeAttr(href)}</a>`);
              setLink(null);
            }}
          >
            {t('helpCenter.editor.addLink')}
          </button>
        </div>
      )}
      {uploading && <p role="status" className="text-[13px] text-[var(--omni-text-secondary)]">{t('campaigns.audience.uploading')}</p>}
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      <SafeHtml
        ref={area}
        html={html}
        dir={dir}
        testId={testId}
        data-placeholder={placeholder}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={label ?? t('helpCenter.fields.body')}
        className={clsx(bodyClass, className, 'empty:before:text-[var(--omni-text-muted)] empty:before:content-[attr(data-placeholder)] rounded-[6px] border border-[#E5E7EB] bg-white p-3')}
        // Every line a paragraph of its own: that is what the server keeps.
        onFocus={() => document.execCommand?.('defaultParagraphSeparator', false, 'p')}
        onInput={changed}
        onKeyUp={remember}
        onMouseUp={remember}
        onPaste={(e) => {
          e.preventDefault();
          const picture = Array.from(e.clipboardData.items ?? []).find((item) => item.type.startsWith('image/'))?.getAsFile();
          if (picture) void addImage(picture);
          else run('insertText', e.clipboardData.getData('text/plain'));
        }}
      />
    </div>
  );
}
