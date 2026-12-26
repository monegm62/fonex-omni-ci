import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { HelpArticleEditor } from './HelpArticleEditor';
import { HelpArticlePicker } from './HelpArticlePicker';
import { HelpCategoriesPanel } from './HelpCategoriesPanel';
import { HelpReportsPanel } from './HelpReportsPanel';
import { HelpSettingsPanel } from './HelpSettingsPanel';
import { buttonClass, cardClass, errorText, helpApi, inputClass, primaryClass, type HelpArticle, type HelpCategory, type HelpSummary } from './helpApi';
import { LoadFailed } from '@/design-system/LoadFailed';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';

type Tab = 'articles' | 'categories' | 'reports' | 'settings';
type Editing = { article: HelpArticle | null; translationOf?: HelpArticle };

export function HelpCenterView() {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const canWrite = hasRole(role, 'supervisor');
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('articles');
  const [categories, setCategories] = useState<HelpCategory[]>([]);
  const [items, setItems] = useState<HelpSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({ q: '', language: '', status: '', category_id: '', page: '1' });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listFailed, setListFailed] = useState(false);

  const loadCategories = useCallback(() => {
    helpApi.categories().then((res) => setCategories(res.categories)).catch((e: unknown) => setError(errorText(e)));
  }, []);

  const loadArticles = useCallback(() => {
    helpApi
      .list(filters)
      .then((res) => {
        setItems(res.articles);
        setTotal(res.meta.total);
        setListFailed(false);
      })
      .catch(() => setListFailed(true));
  }, [filters]);

  useEffect(loadCategories, [loadCategories]);
  useEffect(() => {
    if (canWrite) loadArticles();
  }, [canWrite, loadArticles]);

  const open = useCallback((id: number) => {
    helpApi.show(id).then((res) => setEditing({ article: res.article })).catch((e: unknown) => setError(errorText(e)));
  }, []);

  // "Make an article" on the FAQ screen lands here with the new draft.
  const linked = Number(params.get('article'));
  useEffect(() => {
    if (linked && canWrite) {
      open(linked);
      setParams({}, { replace: true });
    }
  }, [linked, canWrite, open, setParams]);

  const tabs: Tab[] = ['articles', 'categories', 'reports', ...(hasRole(role, 'admin') ? (['settings'] as const) : [])];
  const change = (patch: Partial<typeof filters>) => setFilters({ ...filters, page: '1', ...patch });
  const pages = Math.max(1, Math.ceil(total / 25));
  const page = Number(filters.page);

  return (
    <div data-testid="help-center-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('helpCenter.title') }]}
        actions={
          canWrite && !editing && tab === 'articles' && (
            <button type="button" className={primaryClass} data-testid="help-new-article" onClick={() => setEditing({ article: null })}>{t('helpCenter.newArticle')}</button>
          )
        }
      />
      {error && <p role="alert" className="text-[13px] text-[#DC3545]">{error}</p>}

      {!canWrite && <div className={cardClass}><HelpArticlePicker /></div>}

      {canWrite && editing && (
        <HelpArticleEditor
          key={editing.article?.id ?? `new-${editing.translationOf?.id ?? 0}`}
          article={editing.article}
          translationOf={editing.translationOf}
          categories={categories}
          onClose={() => {
            setEditing(null);
            loadArticles();
          }}
          onOpenTranslation={open}
          onTranslate={(source) => setEditing({ article: null, translationOf: source })}
        />
      )}

      {canWrite && !editing && (
        <>
          <div className="flex gap-6 border-b border-[#E5E7EB]">
            {tabs.map((name) => (
              <button key={name} type="button" data-testid={`help-tab-${name}`} className={clsx('pb-2.5 text-[13.5px] border-b-2 cursor-pointer', tab === name ? 'border-[var(--omni-primary)] font-semibold text-[var(--omni-primary)]' : 'border-transparent text-[#6B7280]')} onClick={() => setTab(name)}>
                {t(`helpCenter.tabs.${name}`)}
              </button>
            ))}
          </div>

          {tab === 'categories' && <HelpCategoriesPanel categories={categories} onChange={loadCategories} />}
          {tab === 'reports' && <HelpReportsPanel />}
          {tab === 'settings' && <HelpSettingsPanel />}
          {tab === 'articles' && (
            <div className={cardClass}>
              <div className="flex flex-wrap gap-2">
                <input type="search" className={`${inputClass} w-64`} maxLength={100} value={filters.q} placeholder={t('helpCenter.search')} aria-label={t('helpCenter.search')} onChange={(e) => change({ q: e.target.value })} />
                <select className={inputClass} aria-label={t('helpCenter.fields.language')} value={filters.language} onChange={(e) => change({ language: e.target.value })}>
                  <option value="">{t('helpCenter.fields.language')}</option>
                  <option value="en">{t('faq.languages.en')}</option>
                  <option value="ar">{t('faq.languages.ar')}</option>
                </select>
                <select className={inputClass} aria-label={t('helpCenter.fields.status')} value={filters.status} onChange={(e) => change({ status: e.target.value })}>
                  <option value="">{t('helpCenter.fields.status')}</option>
                  <option value="draft">{t('helpCenter.status.draft')}</option>
                  <option value="published">{t('helpCenter.status.published')}</option>
                </select>
                <select className={inputClass} aria-label={t('helpCenter.fields.category')} value={filters.category_id} onChange={(e) => change({ category_id: e.target.value })}>
                  <option value="">{t('helpCenter.fields.category')}</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              {listFailed && <LoadFailed onRetry={loadArticles} />}
              {!listFailed && items.length === 0 && <p className="text-[13px] text-[#6B7280]">{t('helpCenter.empty')}</p>}
              <ul className="divide-y divide-[#F1F5F9] text-[13px]">
                {(listFailed ? [] : items).map((item) => (
                  <li key={item.id}>
                    <button type="button" data-testid={`help-row-${item.id}`} className="w-full flex flex-wrap gap-3 py-3 text-start cursor-pointer" onClick={() => open(item.id)}>
                      <span className="flex-1 font-medium"><bdi>{item.title}</bdi></span>
                      <span className="text-[#6B7280]">{item.category}</span>
                      <span className="text-[#6B7280]">{t(`helpCenter.audience.${item.audience}`)}</span>
                      <span className="text-[#6B7280]">{t(`helpCenter.status.${item.status}`)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {pages > 1 && (
                <div className="flex items-center justify-end gap-2">
                  <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => setFilters({ ...filters, page: String(page - 1) })}>{t('common.previous')}</button>
                  <button type="button" className={buttonClass} disabled={page >= pages} onClick={() => setFilters({ ...filters, page: String(page + 1) })}>{t('common.next')}</button>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
