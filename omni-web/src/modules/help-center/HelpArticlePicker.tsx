import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { bodyClass, buttonClass, errorText, helpApi, inputClass, primaryClass, type HelpArticle, type HelpSummary } from './helpApi';

/** Search and read published articles; `onInsert` puts text in a reply draft. Nothing is sent. */
export function HelpArticlePicker({ onInsert }: { onInsert?: (content: string) => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<HelpSummary[]>([]);
  const [open, setOpen] = useState<HelpArticle | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Only what was typed to the end is searched (and counted when it finds nothing).
    const timer = setTimeout(() => {
      helpApi
        .list({ q: query.trim(), status: 'published' })
        .then((res) => setItems(res.articles))
        .catch((e: unknown) => setError(errorText(e)));
    }, query ? 600 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  if (open) {
    const dir = open.language === 'ar' ? 'rtl' : 'ltr';
    return (
      <div className="space-y-3" data-testid="help-article-read">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} onClick={() => setOpen(null)}>{t('helpCenter.back')}</button>
          {onInsert && (
            <button type="button" className={primaryClass} data-testid="help-insert-text" onClick={() => onInsert(open.body_text)}>{t('helpCenter.insertText')}</button>
          )}
          {onInsert && open.public_path && (
            <button type="button" className={buttonClass} data-testid="help-insert-link" onClick={() => onInsert(`${window.location.origin}${open.public_path}`)}>{t('helpCenter.insertLink')}</button>
          )}
        </div>
        <h2 dir={dir} className="text-[16px] font-semibold">{open.title}</h2>
        <SafeHtml html={open.body_html} dir={dir} className={clsx(bodyClass, 'max-h-[50vh] overflow-auto')} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <input type="search" className={clsx(inputClass, 'w-full')} value={query} maxLength={100} placeholder={t('helpCenter.search')} aria-label={t('helpCenter.search')} onChange={(e) => setQuery(e.target.value)} />
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      {items.length === 0 && <p className="text-[13px] text-[#6B7280]">{t('helpCenter.empty')}</p>}
      <ul className="max-h-[50vh] overflow-auto divide-y divide-[#F1F5F9]">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className="w-full py-2.5 text-start text-[13.5px] hover:underline cursor-pointer" dir={item.language === 'ar' ? 'rtl' : 'ltr'} onClick={() => void helpApi.show(item.id).then((res) => setOpen(res.article))}>
              {item.title}
              {item.category && <span className="ms-2 text-[12px] text-[#6B7280]">{item.category}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
