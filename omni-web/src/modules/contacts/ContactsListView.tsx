import { useEffect, useState, type FormEvent } from 'react';
import {
  ChevronUp,
  Eye,
  Filter,
  MoreHorizontal,
  Plus,
  SquarePen,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Modal } from '@/components/shared/Modal';
import type { ContactRecordItem } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useContactsStore } from '@/stores/contacts.store';
import { ContactFormModal } from './ContactFormModal';
import { ContactTagsModal } from './ContactTagsModal';
import { ContactImportModal } from './ContactImportModal';
import { formatDateTime } from '@/lib/dates';
import { LoadFailedRow } from '@/design-system/LoadFailed';

export function ContactsListView() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const role = useAuthStore((s) => s.role);
  const contacts = useContactsStore((s) => s.contacts);
  const total = useContactsStore((s) => s.total);
  const page = useContactsStore((s) => s.page);
  const perPage = useContactsStore((s) => s.perPage);
  const loading = useContactsStore((s) => s.loading);
  const failed = useContactsStore((s) => s.error !== null);
  const filters = useContactsStore((s) => s.filters);
  const tags = useContactsStore((s) => s.tags);

  const canManageBulk = hasRole(role, 'supervisor');
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const [filterOpen, setFilterOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [tagsModalOpen, setTagsModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingContact, setEditingContact] = useState<ContactRecordItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<ContactRecordItem | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const store = useContactsStore.getState();
    void Promise.all([store.fetchTags(), store.fetchContacts()]);
  }, []);

  function openCreate(): void {
    setEditingContact(null);
    setModalError(null);
    setFormModalOpen(true);
  }

  function openEdit(contact: ContactRecordItem): void {
    setEditingContact(contact);
    setModalError(null);
    setFormModalOpen(true);
  }

  async function handleSaveContact(payload: Record<string, unknown>): Promise<void> {
    setSaving(true);
    setModalError(null);
    try {
      const api = useAuthStore.getState().api;
      if (editingContact) {
        await api.updateContact(editingContact.id, payload);
      } else {
        await api.createContact(payload);
      }
      setFormModalOpen(false);
      const store = useContactsStore.getState();
      await Promise.all([store.fetchContacts(), store.fetchTags()]);
    } catch (e) {
      setModalError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function openDeleteModal(contact: ContactRecordItem): Promise<void> {
    setDeleteError(null);
    try {
      const detail = await useAuthStore.getState().api.getContact(contact.id);
      setDeleteTarget(detail.contact);
    } catch {
      setDeleteTarget(contact);
    }
  }

  const deleteBlockedReason = (() => {
    const p = deleteTarget?.delete_preview;
    if (!p) return null;
    if (p.is_online) return 'contacts.deleteBlockedOnline';
    if (p.has_open_conversations) return 'contacts.deleteBlockedOpenConv';
    if (p.has_open_tickets) return 'contacts.deleteBlockedOpenTicket';
    return null;
  })();

  async function confirmDeleteContact(): Promise<void> {
    if (!deleteTarget) return;
    setDeleteError(null);
    try {
      await useAuthStore.getState().api.deleteContact(deleteTarget.id);
      setDeleteTarget(null);
      await useContactsStore.getState().fetchContacts();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'Delete failed');
    }
  }

  async function handleExport(format: 'csv' | 'xlsx'): Promise<void> {
    setMoreMenuOpen(false);
    try {
      const res = await useContactsStore.getState().exportCurrent(format);
      const url = URL.createObjectURL(res.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      // surfaced silently
    }
  }

  function applyFilters(e: FormEvent): void {
    e.preventDefault();
    const store = useContactsStore.getState();
    store.setPage(1);
    void store.fetchContacts();
  }

  function resetFilters(): void {
    const store = useContactsStore.getState();
    store.resetFilters();
    void store.fetchContacts();
  }

  return (
    <div data-testid="contacts-list-view" className="space-y-4">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <h1 className="text-[18px] font-semibold text-[var(--omni-primary)]">
          {t('contacts.title')}
        </h1>

        <div className="flex flex-wrap items-center gap-2.5 relative">
          <button
            type="button"
            data-testid="btn-contact-tags"
            className="h-10 px-4 whitespace-nowrap rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[var(--omni-primary)] text-[13px] font-medium inline-flex items-center gap-2 cursor-pointer"
            onClick={() => setTagsModalOpen(true)}
          >
            <Tag className="h-4 w-4" />
            <span>{t('contacts.contactTags')}</span>
          </button>

          <button
            type="button"
            data-testid="btn-new-contact"
            className="h-10 px-4 whitespace-nowrap rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            onClick={openCreate}
          >
            <Plus className="h-4 w-4" />
            <span>{t('contacts.newContact')}</span>
          </button>

          {canManageBulk && (
            <div className="relative">
              <button
                type="button"
                data-testid="btn-contacts-more"
                aria-label={t('common.moreActions')}
                className="h-10 w-10 rounded-[6px] hover:bg-[#F3F4F6] text-[#374151] inline-flex items-center justify-center cursor-pointer"
                onClick={() => setMoreMenuOpen((prev) => !prev)}
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>
              {moreMenuOpen && (
                <div
                  data-testid="contacts-more-menu"
                  className="absolute end-0 mt-1.5 w-48 rounded-lg bg-white border border-[#E5E7EB] shadow-lg py-1 z-30"
                >
                  <button
                    type="button"
                    data-testid="btn-import-contacts"
                    className="w-full px-3.5 py-2 text-start text-xs text-[#1F2937] hover:bg-[var(--omni-tint)] cursor-pointer"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setImportModalOpen(true);
                    }}
                  >
                    {t('contacts.importContacts')}
                  </button>
                  <button
                    type="button"
                    data-testid="btn-export-contacts-csv"
                    className="w-full px-3.5 py-2 text-start text-xs text-[#1F2937] hover:bg-[var(--omni-tint)] cursor-pointer"
                    onClick={() => void handleExport('csv')}
                  >
                    {t('contacts.exportCsv')}
                  </button>
                  <button
                    type="button"
                    data-testid="btn-export-contacts-xlsx"
                    className="w-full px-3.5 py-2 text-start text-xs text-[#1F2937] hover:bg-[var(--omni-tint)] cursor-pointer"
                    onClick={() => void handleExport('xlsx')}
                  >
                    {t('contacts.exportXlsx')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          data-testid="btn-toggle-contact-filters"
          className="h-10 px-4 whitespace-nowrap rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[var(--omni-primary)] text-[13px] font-medium inline-flex items-center gap-2 cursor-pointer"
          onClick={() => setFilterOpen((prev) => !prev)}
        >
          <Filter className="h-4 w-4" />
          <span>{t('contacts.filterContacts')}</span>
        </button>
      </div>

      {filterOpen && (
        <form
          data-testid="contact-filter-panel"
          className="bg-white rounded-[10px] border border-[#E5E7EB] p-4 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
          onSubmit={applyFilters}
        >
          <div>
            <label htmlFor="contacts-list-search" className="block text-xs font-medium text-[#374151] mb-1">
              {t('common.search')}
            </label>
            <input id="contacts-list-search"
              value={filters.q}
              onChange={(e) => useContactsStore.getState().setFilter('q', e.target.value)}
              type="search"
              data-testid="contact-filter-q"
              placeholder={t('contacts.searchPlaceholder')}
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>
          <div>
            <label htmlFor="contacts-list-tags" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.tags')}
            </label>
            <select id="contacts-list-tags"
              value={filters.tag}
              onChange={(e) => useContactsStore.getState().setFilter('tag', e.target.value)}
              data-testid="contact-filter-tag"
              className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
            >
              <option value="">{t('common.all')}</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.slug}>
                  {tag.title}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="contacts-list-country" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.country')}
            </label>
            <input id="contacts-list-country"
              value={filters.country}
              onChange={(e) => useContactsStore.getState().setFilter('country', e.target.value)}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              data-testid="btn-apply-contact-filters"
              className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold cursor-pointer"
            >
              {t('common.apply')}
            </button>
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
              onClick={resetFilters}
            >
              {t('common.reset')}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse min-w-[780px]">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                <th className="py-3.5 px-4 w-12" />
                <th className="py-3.5 px-4 text-start">
                  <button
                    type="button"
                    data-testid="contacts-sort-name"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() => useContactsStore.getState().toggleSort('name')}
                  >
                    <span>{t('contacts.table.contact')}</span>
                    <ChevronUp
                      className={clsx(
                        'h-3.5 w-3.5 transition-transform',
                        filters.sort_by === 'name' && filters.sort_dir === 'desc' && 'rotate-180'
                      )}
                    />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-start">
                  <button
                    type="button"
                    data-testid="contacts-sort-phone"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() => useContactsStore.getState().toggleSort('phone_number')}
                  >
                    <span>{t('contacts.table.phoneNumber')}</span>
                    <ChevronUp
                      className={clsx(
                        'h-3.5 w-3.5 transition-transform',
                        filters.sort_by === 'phone_number' &&
                          filters.sort_dir === 'desc' &&
                          'rotate-180'
                      )}
                    />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-start">
                  <button
                    type="button"
                    data-testid="contacts-sort-last-seen"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() => useContactsStore.getState().toggleSort('last_activity_at')}
                  >
                    <span>{t('contacts.table.lastSeen')}</span>
                    <ChevronUp
                      className={clsx(
                        'h-3.5 w-3.5 transition-transform',
                        filters.sort_by === 'last_activity_at' &&
                          filters.sort_dir === 'desc' &&
                          'rotate-180'
                      )}
                    />
                  </button>
                </th>
                <th className="py-3.5 px-4 text-end w-28" />
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
              {failed ? (
                <LoadFailedRow columns={5} onRetry={() => void useContactsStore.getState().fetchContacts()} />
              ) : loading && contacts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#6B7280]">
                    {t('common.loading')}
                  </td>
                </tr>
              ) : contacts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#6B7280]">
                    {t('contacts.empty')}
                  </td>
                </tr>
              ) : (
                contacts.map((c) => (
                  <tr
                    key={c.id}
                    data-testid={`contact-row-${c.id}`}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <span className="h-9 w-9 rounded-full bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] text-xs font-bold inline-flex items-center justify-center">
                        {c.initials}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <button
                        type="button"
                        data-testid={`contact-link-${c.id}`}
                        className="font-semibold text-[var(--omni-primary)] hover:underline text-start block cursor-pointer"
                        onClick={() => void navigate(`/service-desk/contacts/${c.id}`)}
                      >
                        {c.name}
                      </button>
                      <div className="text-xs text-[#6B7280]">{c.email || '—'}</div>
                      {c.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {c.tags.map((tag) => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 rounded-full bg-[var(--omni-tint)] text-[var(--omni-primary)] text-[10.5px] font-medium"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[#374151]">
                      <bdi dir="ltr">{c.phone_number || '—'}</bdi>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#4B5563]">
                      {formatDateTime(c.last_activity_at)}
                    </td>
                    <td className="py-3.5 px-4 text-end">
                      <div className="inline-flex items-center gap-1">
                        <button
                          aria-label={`${t('contacts.viewProfile')} ${c.name}`}
                          type="button"
                          data-testid={`contact-view-${c.id}`}
                          className="p-1.5 rounded text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => void navigate(`/service-desk/contacts/${c.id}`)}
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          aria-label={`${t('common.edit')} ${c.name}`}
                          type="button"
                          data-testid={`contact-edit-${c.id}`}
                          className="p-1.5 rounded text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => openEdit(c)}
                        >
                          <SquarePen className="h-4 w-4" />
                        </button>
                        {canManageBulk && (
                          <button
                            aria-label={`${t('common.delete')} ${c.name}`}
                            type="button"
                            data-testid={`contact-delete-${c.id}`}
                            className="p-2 rounded text-[#DC3545] hover:bg-red-50 cursor-pointer"
                            onClick={() => void openDeleteModal(c)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {total > 0 && (
          <div className="px-5 py-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs text-[#6B7280]">
            <span>{t('common.paginationSummary', { page, totalPages, total })}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                className="h-8 px-3 rounded-md border border-[#D1D5DB] bg-white disabled:opacity-40 cursor-pointer"
                onClick={() => {
                  const store = useContactsStore.getState();
                  store.setPage(page - 1);
                  void store.fetchContacts();
                }}
              >
                {t('common.previous')}
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                className="h-8 px-3 rounded-md border border-[#D1D5DB] bg-white disabled:opacity-40 cursor-pointer"
                onClick={() => {
                  const store = useContactsStore.getState();
                  store.setPage(page + 1);
                  void store.fetchContacts();
                }}
              >
                {t('common.next')}
              </button>
            </div>
          </div>
        )}
      </div>

      {formModalOpen && (
        <ContactFormModal
          contact={editingContact}
          saving={saving}
          error={modalError}
          onClose={() => setFormModalOpen(false)}
          onSubmit={(payload) => void handleSaveContact(payload)}
        />
      )}

      {tagsModalOpen && (
        <ContactTagsModal
          onClose={() => {
            setTagsModalOpen(false);
            void useContactsStore.getState().fetchContacts();
          }}
        />
      )}

      {importModalOpen && (
        <ContactImportModal
          onClose={() => setImportModalOpen(false)}
          onCompleted={() => void useContactsStore.getState().fetchContacts()}
        />
      )}

      {deleteTarget && (
        <Modal
          open
          onClose={() => setDeleteTarget(null)}
          testId="contact-delete-confirm"
          ariaLabel={t('contacts.deleteTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-[#111827]">{t('contacts.deleteTitle')}</h3>
            <button
              aria-label={t('common.close')}
              type="button"
              className="cursor-pointer"
              onClick={() => setDeleteTarget(null)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="text-xs text-[#374151]">
            {t('contacts.deleteImpactSummary', {
              name: deleteTarget.name,
              conversations: deleteTarget.delete_preview?.conversations_count ?? 0,
              messages: deleteTarget.delete_preview?.messages_count ?? 0,
              tickets: deleteTarget.delete_preview?.tickets_count ?? 0,
            })}
          </p>

          {deleteBlockedReason && (
            <div
              data-testid="contact-delete-blocked"
              className="p-3 rounded-lg bg-[#FFF8E2] border border-[#F59E0B]/40 text-xs text-[#92400E]"
            >
              {t(deleteBlockedReason)}
            </div>
          )}
          {deleteError && (
            <div className="p-2.5 rounded-lg bg-red-50 text-xs text-red-700">{deleteError}</div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
              onClick={() => setDeleteTarget(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-delete-contact"
              disabled={Boolean(deleteBlockedReason)}
              className="h-9 px-4 rounded-lg bg-[#DC3545] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
              onClick={() => void confirmDeleteContact()}
            >
              {t('common.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
