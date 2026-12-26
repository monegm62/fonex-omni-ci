import { useEffect, useState, type FormEvent } from 'react';
import { BookOpen, SquarePen, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Modal } from '@/components/shared/Modal';
import type { FaqRecordItem } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useFaqStore } from '@/stores/faq.store';
import { helpApi } from '@/modules/help-center/helpApi';
import { FaqFormModal } from './FaqFormModal';
import { FaqImportModal } from './FaqImportModal';
import { LoadFailedRow } from '@/design-system/LoadFailed';

function languageLabel(code: string): string {
  if (code === 'en') return 'faq.languages.en';
  if (code === 'ar') return 'faq.languages.ar';
  return '';
}

export function FaqListView() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const role = useAuthStore((s) => s.role);
  const faqs = useFaqStore((s) => s.faqs);
  const languages = useFaqStore((s) => s.languages);
  const activeLanguage = useFaqStore((s) => s.activeLanguage);
  const query = useFaqStore((s) => s.query);
  const page = useFaqStore((s) => s.page);
  const perPage = useFaqStore((s) => s.perPage);
  const total = useFaqStore((s) => s.total);
  const loading = useFaqStore((s) => s.loading);
  const failed = useFaqStore((s) => s.error !== null);

  const canWrite = hasRole(role, 'supervisor');
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<FaqRecordItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FaqRecordItem | null>(null);

  useEffect(() => {
    void useFaqStore.getState().fetchFaqs();
  }, []);

  function openCreate(): void {
    setEditingFaq(null);
    setModalError(null);
    setFormModalOpen(true);
  }

  function openEdit(faq: FaqRecordItem): void {
    setEditingFaq(faq);
    setModalError(null);
    setFormModalOpen(true);
  }

  async function handleSave(payload: {
    language: string;
    title: string;
    answer: string;
    category: string;
    active: boolean;
  }): Promise<void> {
    setSaving(true);
    setModalError(null);
    try {
      const api = useAuthStore.getState().api;
      if (editingFaq) {
        await api.updateFaq(editingFaq.id, payload);
      } else {
        await api.createFaq(payload);
      }
      setFormModalOpen(false);
      const store = useFaqStore.getState();
      store.setActiveLanguage(payload.language);
      await store.fetchFaqs();
    } catch (e) {
      setModalError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget) return;
    await useAuthStore.getState().api.deleteFaq(deleteTarget.id);
    setDeleteTarget(null);
    await useFaqStore.getState().fetchFaqs();
  }

  function applySearch(e: FormEvent): void {
    e.preventDefault();
    const store = useFaqStore.getState();
    store.setPage(1);
    void store.fetchFaqs();
  }

  return (
    <div data-testid="faq-list-view" className="space-y-4">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <h1 className="text-[18px] font-semibold text-[var(--omni-primary)]">{t('faq.title')}</h1>

        {canWrite && (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              data-testid="btn-import-faqs"
              className="h-10 px-4 whitespace-nowrap rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[var(--omni-primary)] text-[13px] font-medium cursor-pointer"
              onClick={() => setImportModalOpen(true)}
            >
              {t('faq.importFaqs')}
            </button>

            <button
              type="button"
              data-testid="btn-new-faq"
              className="h-10 px-4 whitespace-nowrap rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold cursor-pointer"
              onClick={openCreate}
            >
              {t('faq.newFaq')}
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-6 border-b border-[#E5E7EB] px-1">
        {languages.map((lang) => {
          const labelKey = languageLabel(lang);
          return (
            <button
              key={lang}
              type="button"
              data-testid={`faq-lang-tab-${lang}`}
              className={clsx(
                'pb-2.5 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer',
                activeLanguage === lang
                  ? 'border-[var(--omni-primary)] text-[var(--omni-primary)] font-semibold'
                  : 'border-transparent text-[#6B7280] hover:text-[#111827]'
              )}
              onClick={() => useFaqStore.getState().setLanguage(lang)}
            >
              {labelKey ? t(labelKey) : lang.toUpperCase()}
            </button>
          );
        })}
      </div>

      <form className="flex flex-wrap items-center gap-2.5" onSubmit={applySearch}>
        <input
          aria-label={t('faq.filterByTitle')}
          value={query}
          onChange={(e) => useFaqStore.getState().setQuery(e.target.value)}
          type="search"
          data-testid="faq-filter-title"
          placeholder={t('faq.filterByTitle')}
          className="w-full sm:w-64 h-10 px-3.5 rounded-[6px] border border-[#E5E7EB] bg-white text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
        />
        <button
          type="submit"
          data-testid="btn-faq-apply"
          className="h-10 px-5 rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold cursor-pointer"
        >
          {t('common.apply')}
        </button>
        <button
          type="button"
          data-testid="btn-faq-reset"
          className="h-10 px-5 rounded-[6px] border border-[var(--omni-primary)]/40 bg-white hover:bg-[var(--omni-tint)] text-[var(--omni-primary)] text-[13px] font-medium cursor-pointer"
          onClick={() => useFaqStore.getState().resetSearch()}
        >
          {t('common.reset')}
        </button>
      </form>

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <table className="w-full text-start border-collapse">
          <thead>
            <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
              <th className="py-3.5 px-6 text-center w-[32%]">{t('faq.table.title')}</th>
              <th className="py-3.5 px-6 text-center">{t('faq.table.answer')}</th>
              {canWrite && <th className="py-3.5 px-5 text-end w-24" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
            {failed ? (
                <LoadFailedRow columns={canWrite ? 3 : 2} onRetry={() => void useFaqStore.getState().fetchFaqs()} />
              ) : loading && faqs.length === 0 ? (
              <tr>
                <td colSpan={canWrite ? 3 : 2} className="py-12 text-center text-[#6B7280]">
                  {t('common.loading')}
                </td>
              </tr>
            ) : faqs.length === 0 ? (
              <tr>
                <td colSpan={canWrite ? 3 : 2} className="py-12 text-center text-[#6B7280]">
                  {t('faq.empty')}
                </td>
              </tr>
            ) : (
              faqs.map((faq) => (
                <tr
                  key={faq.id}
                  data-testid={`faq-row-${faq.id}`}
                  className="odd:bg-white even:bg-[#F9FAFB]/60 hover:bg-[var(--omni-tint)]/50 transition-colors"
                >
                  <td
                    className="py-4 px-6 text-center font-medium text-[#1F2937]"
                    dir={faq.language === 'ar' ? 'rtl' : 'ltr'}
                  >
                    {faq.title}
                  </td>
                  <td
                    className="py-4 px-6 text-center text-[#374151] max-w-xl"
                    dir={faq.language === 'ar' ? 'rtl' : 'ltr'}
                  >
                    <span className="line-clamp-2">{faq.answer}</span>
                  </td>
                  {canWrite && (
                    <td className="py-4 px-5 text-end">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          data-testid={`faq-article-${faq.id}`}
                          title={t('helpCenter.fromFaq')}
                          aria-label={t('helpCenter.fromFaq')}
                          className="p-1.5 rounded text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => void helpApi.fromFaq(faq.id).then((res) => navigate(`/service-desk/help-center?article=${res.article.id}`))}
                        >
                          <BookOpen className="h-4 w-4" />
                        </button>
                        <button
                          aria-label={`${t('common.edit')} ${faq.title}`}
                          type="button"
                          data-testid={`faq-edit-${faq.id}`}
                          className="p-1.5 rounded text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => openEdit(faq)}
                        >
                          <SquarePen className="h-4 w-4" />
                        </button>
                        <button
                          aria-label={`${t('common.delete')} ${faq.title}`}
                          type="button"
                          data-testid={`faq-delete-${faq.id}`}
                          className="p-2 rounded text-[var(--omni-primary)] hover:bg-red-50 hover:text-[#DC3545] cursor-pointer"
                          onClick={() => setDeleteTarget(faq)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>

        {total > 0 && (
          <div className="px-5 py-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs text-[#6B7280]">
            <span>{t('common.paginationSummary', { page, totalPages, total })}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                className="h-8 px-3 rounded-md border border-[#D1D5DB] bg-white disabled:opacity-40 cursor-pointer"
                onClick={() => {
                  const store = useFaqStore.getState();
                  store.setPage(page - 1);
                  void store.fetchFaqs();
                }}
              >
                {t('common.previous')}
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                className="h-8 px-3 rounded-md border border-[#D1D5DB] bg-white disabled:opacity-40 cursor-pointer"
                onClick={() => {
                  const store = useFaqStore.getState();
                  store.setPage(page + 1);
                  void store.fetchFaqs();
                }}
              >
                {t('common.next')}
              </button>
            </div>
          </div>
        )}
      </div>

      {formModalOpen && (
        <FaqFormModal
          faq={editingFaq}
          defaultLanguage={activeLanguage}
          languages={languages}
          saving={saving}
          error={modalError}
          onClose={() => setFormModalOpen(false)}
          onSubmit={(payload) => void handleSave(payload)}
        />
      )}

      {importModalOpen && (
        <FaqImportModal
          defaultLanguage={activeLanguage}
          languages={languages}
          onClose={() => setImportModalOpen(false)}
          onImported={() => void useFaqStore.getState().fetchFaqs()}
        />
      )}

      {deleteTarget && (
        <Modal
          open
          onClose={() => setDeleteTarget(null)}
          testId="faq-delete-confirm"
          ariaLabel={t('faq.deleteTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
        >
          <h3 className="text-base font-semibold text-[#111827]">{t('faq.deleteTitle')}</h3>
          <p className="text-xs text-[#4B5563]">
            {t('faq.deleteBody', { title: deleteTarget.title })}
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
              onClick={() => setDeleteTarget(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-delete-faq"
              className="h-9 px-4 rounded-lg bg-[#DC3545] text-white text-xs font-semibold cursor-pointer"
              onClick={() => void confirmDelete()}
            >
              {t('common.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
