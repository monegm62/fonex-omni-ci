import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { bodyClass, buttonClass, errorText, helpApi, inputClass, primaryClass, type HelpArticle, type HelpCategory, type HelpLanguage, type HelpVersion } from './helpApi';
import { RichTextEditor } from './RichTextEditor';
import { formatDateTime } from '@/lib/dates';

export interface HelpArticleEditorProps {
  article: HelpArticle | null;
  translationOf?: HelpArticle | null;
  categories: HelpCategory[];
  onClose: () => void;
  onOpenTranslation: (id: number) => void;
  onTranslate: (article: HelpArticle) => void;
}

export function HelpArticleEditor({ article: initial, translationOf, categories, onClose, onOpenTranslation, onTranslate }: HelpArticleEditorProps) {
  const { t } = useTranslation();
  const [article, setArticle] = useState(initial);
  const [form, setForm] = useState({
    title: initial?.title ?? '',
    body_html: initial?.body_html ?? '',
    language: (initial?.language ?? (translationOf?.language === 'en' ? 'ar' : 'en')) as HelpLanguage,
    category_id: initial?.category_id ?? translationOf?.category_id ?? null,
    audience: initial?.audience ?? translationOf?.audience ?? 'internal',
  });
  // A new number remounts the editor after a restore.
  const [revision, setRevision] = useState(0);
  const [versions, setVersions] = useState<HelpVersion[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const busy = saving || uploading;
  const [error, setError] = useState<string | null>(null);
  const published = article?.status === 'published';

  async function act(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const save = (status: 'draft' | 'published') =>
    act(async () => {
      const extra = !article && translationOf ? { translation_of_id: translationOf.id } : {};
      const res = await helpApi.save(article?.id ?? null, { ...form, ...extra, status });
      setArticle(res.article);
      setVersions(null);
    });

  const restore = (versionId: number) =>
    act(async () => {
      const res = await helpApi.restore(article!.id, versionId);
      setArticle(res.article);
      setForm((f) => ({ ...f, title: res.article.title, body_html: res.article.body_html }));
      setRevision((n) => n + 1);
      setVersions(null);
    });

  return (
    <div className="space-y-3" data-testid="help-article-editor">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} onClick={onClose}>{t('helpCenter.back')}</button>
        <span className="text-[13px] text-[#6B7280]" data-testid="help-editor-status">{t(`helpCenter.status.${article?.status ?? 'draft'}`)}</span>
        <div className="ms-auto flex flex-wrap gap-2">
          {published ? (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void save('draft')}>{t('helpCenter.unpublish')}</button>
          ) : (
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void save('draft')}>{t('helpCenter.saveDraft')}</button>
          )}
          <button type="button" className={primaryClass} disabled={busy || !form.title.trim()} onClick={() => void save('published')}>{t('helpCenter.publish')}</button>
        </div>
      </div>
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <input className={`${inputClass} flex-1 min-w-60`} dir={form.language === 'ar' ? 'rtl' : 'ltr'} maxLength={200} value={form.title} aria-label={t('helpCenter.fields.title')} placeholder={t('helpCenter.fields.title')} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <select className={inputClass} aria-label={t('helpCenter.fields.language')} value={form.language} disabled={!!article} onChange={(e) => setForm({ ...form, language: e.target.value as HelpLanguage })}>
          <option value="en">{t('faq.languages.en')}</option>
          <option value="ar">{t('faq.languages.ar')}</option>
        </select>
        <select className={inputClass} aria-label={t('helpCenter.fields.category')} value={form.category_id ?? ''} onChange={(e) => setForm({ ...form, category_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">{t('helpCenter.fields.category')}</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{form.language === 'ar' && c.name_ar ? c.name_ar : c.name}</option>)}
        </select>
        <select className={inputClass} aria-label={t('helpCenter.fields.visibility')} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value as 'internal' | 'public' })}>
          <option value="internal">{t('helpCenter.audience.internal')}</option>
          <option value="public">{t('helpCenter.audience.public')}</option>
        </select>
      </div>
      <RichTextEditor key={revision} initial={form.body_html} dir={form.language === 'ar' ? 'rtl' : 'ltr'} onUploading={setUploading} onChange={(body_html) => setForm((f) => ({ ...f, body_html }))} />
      {article && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#6B7280]">
          <span>{[article.author, article.updated_by].filter(Boolean).join(' · ')}</span>
          <span>{formatDateTime(article.updated_at)}</span>
          {article.translations.map((tr) => (
            <button key={tr.id} type="button" className={buttonClass} onClick={() => onOpenTranslation(tr.id)}>{t(`faq.languages.${tr.language}`)}</button>
          ))}
          {article.translations.length === 0 && (
            <button type="button" className={buttonClass} onClick={() => onTranslate(article)}>{t('helpCenter.addTranslation')}</button>
          )}
          <button type="button" className={buttonClass} onClick={() => void act(async () => setVersions((await helpApi.versions(article.id)).versions))}>{t('helpCenter.history')}</button>
          <button type="button" className={buttonClass} onClick={() => setConfirmDelete(true)}>{t('common.delete')}</button>
        </div>
      )}
      {versions && (
        <ul className="space-y-2" data-testid="help-history">
          {versions.length === 0 && <li className="text-[13px] text-[#6B7280]">{t('helpCenter.noHistory')}</li>}
          {versions.map((v) => (
            <li key={v.id} className="rounded-[8px] border border-[#E5E7EB] bg-white p-3">
              <details>
                <summary className="cursor-pointer text-[13px]">{`${v.title} · ${formatDateTime(v.at)} ${v.by ?? ''}`}</summary>
                <SafeHtml html={v.body_html} className={bodyClass} />
                <button type="button" className={buttonClass} disabled={busy} onClick={() => void restore(v.id)}>{t('helpCenter.restore')}</button>
              </details>
            </li>
          ))}
        </ul>
      )}
      {confirmDelete && article && (
        <Modal open onClose={() => setConfirmDelete(false)} testId="help-delete-confirm" ariaLabel={t('common.delete')} overlayClassName="bg-black/45" panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl">
          <p className="text-[14px]">{article.title}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</button>
            <button type="button" className="h-10 px-4 rounded-[6px] bg-[#DC3545] text-white text-[13px] font-semibold cursor-pointer" onClick={() => void act(async () => { await helpApi.remove(article.id); onClose(); })}>{t('common.delete')}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
