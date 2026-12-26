import { useEffect, useState, type FormEvent } from 'react';
import { Folder, Plus, Search, SquarePen, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { CustomFieldDefinitionItem, CustomFieldTemplateItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { CustomFieldTemplateModal } from './CustomFieldTemplateModal';
import { LoadFailedRow } from '@/design-system/LoadFailed';

const SCOPES = ['', 'contact', 'ticket'] as const;

export function CustomFieldsTemplatesView() {
  const { t } = useTranslation();

  const templates = useCustomFieldsStore((s) => s.templates);
  const loading = useCustomFieldsStore((s) => s.loading);
  const failed = useCustomFieldsStore((s) => s.error !== null);
  const scopeFilter = useCustomFieldsStore((s) => s.scopeFilter);
  const search = useCustomFieldsStore((s) => s.search);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CustomFieldTemplateItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomFieldTemplateItem | null>(null);

  useEffect(() => {
    void useCustomFieldsStore.getState().fetchTemplates();
  }, []);

  function openCreate(): void {
    setEditing(null);
    setModalError(null);
    setModalOpen(true);
  }

  function openEdit(tpl: CustomFieldTemplateItem): void {
    setEditing(tpl);
    setModalError(null);
    setModalOpen(true);
  }

  async function handleSave(payload: {
    name: string;
    description: string;
    entity_type: 'contact' | 'ticket';
    active: boolean;
    fields: CustomFieldDefinitionItem[];
  }): Promise<void> {
    setSaving(true);
    setModalError(null);
    try {
      const api = useAuthStore.getState().api;
      if (editing) {
        await api.updateCustomFieldTemplate(editing.id, {
          name: payload.name,
          description: payload.description,
          active: payload.active,
          fields: payload.fields,
        });
      } else {
        await api.createCustomFieldTemplate(payload);
      }
      setModalOpen(false);
      await useCustomFieldsStore.getState().fetchTemplates();
    } catch (e) {
      setModalError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(tpl: CustomFieldTemplateItem): Promise<void> {
    try {
      await useAuthStore.getState().api.updateCustomFieldTemplate(tpl.id, { active: !tpl.active });
      await useCustomFieldsStore.getState().fetchTemplates();
    } catch {
      // surfaced via store.error if reload fails
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget) return;
    try {
      await useAuthStore.getState().api.deleteCustomFieldTemplate(deleteTarget.id);
      setDeleteTarget(null);
      await useCustomFieldsStore.getState().fetchTemplates();
    } catch {
      // handled cleanly
    }
  }

  function setScope(scope: '' | 'contact' | 'ticket'): void {
    const store = useCustomFieldsStore.getState();
    store.setScopeFilter(scope);
    void store.fetchTemplates();
  }

  function handleSearchSubmit(e: FormEvent): void {
    e.preventDefault();
    void useCustomFieldsStore.getState().fetchTemplates();
  }

  const isEmptyInitial = !failed && !loading && templates.length === 0 && !scopeFilter && !search.trim();

  return (
    <div data-testid="custom-fields-view" className="space-y-5">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[18px] font-semibold text-[var(--omni-primary)]">
            {t('customFields.title')}
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] text-[11px] font-semibold">
            {t('common.earlyAccess')}
          </span>
        </div>

        <button
          type="button"
          data-testid="btn-create-cft"
          className="h-10 px-4 whitespace-nowrap rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-[0_1px_2px_rgba(16,24,40,0.05)]"
          onClick={openCreate}
        >
          <Plus className="h-4 w-4" />
          <span>{t('customFields.createTemplate')}</span>
        </button>
      </div>

      {isEmptyInitial ? (
        <div
          data-testid="custom-fields-empty"
          className="py-24 flex flex-col items-center justify-center text-center px-4"
        >
          <div
            className="relative h-24 w-24 mb-5 flex items-center justify-center"
            aria-hidden="true"
          >
            <div className="absolute inset-2 -translate-x-2 -translate-y-1 rounded-2xl border border-[#E5E7EB] bg-[#F3F4F6] -rotate-6" />
            <div className="absolute inset-2 translate-x-1 rounded-2xl border border-[#E5E7EB] bg-[#F9FAFB] -rotate-2" />
            <div className="relative h-16 w-16 rounded-2xl border border-[#D1D5DB] bg-white shadow-xs flex items-center justify-center">
              <Folder className="h-7 w-7 text-[#6B7280]" strokeWidth={1.6} />
            </div>
          </div>
          <h2 className="text-[16px] font-semibold text-[#111827]">{t('customFields.emptyTitle')}</h2>
          <p className="mt-2 text-[13px] text-[#6B7280] max-w-lg">
            {t('customFields.emptySubtitle')}
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {SCOPES.map((sc) => (
                <button
                  key={sc || 'all'}
                  type="button"
                  data-testid={`cft-scope-${sc || 'all'}`}
                  className={clsx(
                    'h-9 px-3.5 rounded-full text-xs font-semibold border cursor-pointer transition-colors',
                    scopeFilter === sc
                      ? 'bg-[var(--omni-primary)] text-white border-[var(--omni-primary)]'
                      : 'bg-white text-[#374151] border-[#D1D5DB] hover:bg-[#F9FAFB]'
                  )}
                  onClick={() => setScope(sc)}
                >
                  {sc === '' ? t('common.all') : t(`customFields.entities.${sc}`)}
                </button>
              ))}
            </div>

            <form className="flex items-center gap-2" onSubmit={handleSearchSubmit}>
              <div className="relative w-64">
                <Search className="h-4 w-4 text-[#6B7280] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  aria-label={t('customFields.searchPlaceholder')}
                  value={search}
                  onChange={(e) => useCustomFieldsStore.getState().setSearch(e.target.value)}
                  type="search"
                  placeholder={t('customFields.searchPlaceholder')}
                  className="w-full h-9 ps-9 pe-3 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                />
              </div>
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold cursor-pointer"
              >
                {t('common.apply')}
              </button>
            </form>
          </div>

          <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]">
            <table className="w-full text-start border-collapse">
              <thead>
                <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                  <th className="py-3 px-4 text-start">{t('customFields.table.name')}</th>
                  <th className="py-3 px-4 text-start">{t('customFields.table.appliesTo')}</th>
                  <th className="py-3 px-4 text-center">{t('customFields.table.fieldsCount')}</th>
                  <th className="py-3 px-4 text-center">{t('customFields.table.status')}</th>
                  <th className="py-3 px-4 text-end">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9] text-[13px]">
                {failed ? (
                  <LoadFailedRow columns={5} onRetry={() => void useCustomFieldsStore.getState().fetchTemplates()} />
                ) : loading ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[#6B7280]">
                      {t('common.loading')}
                    </td>
                  </tr>
                ) : templates.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[#6B7280]">
                      {t('customFields.emptyFiltered')}
                    </td>
                  </tr>
                ) : (
                  templates.map((tpl) => (
                    <tr key={tpl.id} data-testid={`cft-row-${tpl.id}`} className="hover:bg-[#F9FAFB]">
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-[var(--omni-primary)]">{tpl.name}</div>
                        {tpl.description && (
                          <div className="text-xs text-[#6B7280] mt-0.5">{tpl.description}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="px-2.5 py-0.5 rounded-full bg-[var(--omni-tint)] text-[var(--omni-primary)] text-xs font-medium">
                          {t(`customFields.entities.${tpl.entity_type}`)}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-center tabular-nums font-medium">
                        {tpl.fields_count}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          data-testid={`cft-toggle-${tpl.id}`}
                          className={clsx(
                            'px-2.5 py-0.5 rounded-full text-xs font-semibold cursor-pointer',
                            tpl.active
                              ? 'bg-[#EEF9EA] text-[#017020]'
                              : 'bg-[#F3F4F6] text-[#6B7280]'
                          )}
                          onClick={() => void toggleActive(tpl)}
                        >
                          {tpl.active ? t('common.active') : t('common.inactive')}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-end">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            aria-label={`${t('common.edit')} ${tpl.name}`}
                            type="button"
                            data-testid={`cft-edit-${tpl.id}`}
                            className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                            onClick={() => openEdit(tpl)}
                          >
                            <SquarePen className="h-4 w-4" />
                          </button>
                          <button
                            aria-label={`${t('common.delete')} ${tpl.name}`}
                            type="button"
                            data-testid={`cft-delete-${tpl.id}`}
                            className="p-2 rounded-md text-[#DC3545] hover:bg-red-50 cursor-pointer"
                            onClick={() => setDeleteTarget(tpl)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {modalOpen && (
        <CustomFieldTemplateModal
          template={editing}
          saving={saving}
          error={modalError}
          onClose={() => setModalOpen(false)}
          onSubmit={(payload) => void handleSave(payload)}
        />
      )}

      {deleteTarget && (
        <Modal
          open
          onClose={() => setDeleteTarget(null)}
          testId="cft-delete-confirm"
          ariaLabel={t('customFields.deleteTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
        >
          <h3 className="text-base font-semibold text-[#111827]">{t('customFields.deleteTitle')}</h3>
          <p className="text-xs text-[#4B5563]">
            {t('customFields.deleteBody', { name: deleteTarget.name })}
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs font-medium cursor-pointer"
              onClick={() => setDeleteTarget(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-delete-cft"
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
