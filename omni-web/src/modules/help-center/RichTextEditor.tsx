import { useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { bodyClass, buttonClass, errorText, helpApi, inputClass } from './helpApi';

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The browser's own editing commands. The server cleans whatever comes out of it. */
export function RichTextEditor({ initial, dir, onChange }: { initial: string; dir: 'ltr' | 'rtl'; onChange: (html: string) => void }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const range = useRef<Range | null>(null);
  const [html] = useState(initial);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    try {
      const { url } = await helpApi.uploadImage(file);
      run('insertHTML', `<img src="${escapeAttr(url)}" alt="${escapeAttr(file.name)}">`);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const cell = '<td><br></td>';
  const tools: [string, () => void][] = [
    ['heading', () => run('formatBlock', 'h2')],
    ['subheading', () => run('formatBlock', 'h3')],
    ['paragraph', () => run('formatBlock', 'p')],
    ['bold', () => run('bold')],
    ['italic', () => run('italic')],
    ['bullets', () => run('insertUnorderedList')],
    ['numbers', () => run('insertOrderedList')],
    ['link', () => setLink('https://')],
    ['table', () => run('insertHTML', `<table><tbody>${`<tr>${cell.repeat(3)}</tr>`.repeat(3)}</tbody></table><p><br></p>`)],
    ['row', addRow],
  ];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {tools.map(([name, action]) => (
          <button key={name} type="button" className={buttonClass} onMouseDown={(e) => e.preventDefault()} onClick={action}>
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
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      <SafeHtml
        ref={area}
        html={html}
        dir={dir}
        testId="help-editor-body"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={t('helpCenter.fields.body')}
        className={clsx(bodyClass, 'min-h-60 rounded-[6px] border border-[#E5E7EB] bg-white p-3')}
        onInput={changed}
        onKeyUp={remember}
        onMouseUp={remember}
        onPaste={(e) => {
          e.preventDefault();
          run('insertText', e.clipboardData.getData('text/plain'));
        }}
      />
    </div>
  );
}
