import { useEffect, useState } from 'react';
import {
  Bookmark,
  Clock,
  Filter,
  Plus,
  Share,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Modal } from '@/components/shared/Modal';
import { useAuthStore } from '@/stores/auth.store';
import { useTicketsStore } from '@/stores/tickets.store';
import { hasRole } from '@/app/navigation';
import { formatDateTime } from '@/lib/dates';
import { LoadFailedRow } from '@/design-system/LoadFailed';

function priorityStyle(priority: string): string {
  switch (priority) {
    case 'urgent':
      return 'bg-[#FEE2E2] text-[#B91C1C]';
    case 'high':
      return 'bg-[#FFEDD5] text-[#C2410C]';
    case 'medium':
      return 'bg-[#FEF3C7] text-[#B45309]';
    default:
      return 'bg-[#F1F5F9] text-[#475569]';
  }
}

function statusStyle(status: string): string {
  switch (status) {
    case 'in_progress':
      return 'bg-[#E0F2FE] text-[#0369A1]';
    case 'pending':
      return 'bg-[#FEF3C7] text-[#B45309]';
    case 'resolved':
      return 'bg-[#DCFCE7] text-[#15803D]';
    case 'closed':
      return 'bg-[#E5E7EB] text-[#374151]';
    default:
      return 'bg-[#F1F5F9] text-[#475569]';
  }
}

export function TicketsListView() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const role = useAuthStore((s) => s.role);
  const tickets = useTicketsStore((s) => s.tickets);
  const total = useTicketsStore((s) => s.total);
  const page = useTicketsStore((s) => s.page);
  const perPage = useTicketsStore((s) => s.perPage);
  const loading = useTicketsStore((s) => s.loading);
  const failed = useTicketsStore((s) => s.error !== null);
  const filters = useTicketsStore((s) => s.filters);
  const options = useTicketsStore((s) => s.options);
  const savedFilters = useTicketsStore((s) => s.savedFilters);

  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [saveFilterName, setSaveFilterName] = useState('');
  const [saveFilterShared, setSaveFilterShared] = useState(false);
  const [saveFilterError, setSaveFilterError] = useState<string | null>(null);

  const canShareFilter = hasRole(role, 'supervisor');
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const selectedQuickValue = filters.saved_filter_id
    ? `saved:${filters.saved_filter_id}`
    : filters.quick_filter
      ? `preset:${filters.quick_filter}`
      : '';

  useEffect(() => {
    const store = useTicketsStore.getState();
    void Promise.all([store.fetchOptions(), store.fetchSavedFilters(), store.fetchTickets()]);
  }, []);

  function onQuickFilterChange(val: string): void {
    const store = useTicketsStore.getState();
    store.patchFilters({
      quick_filter: val.startsWith('preset:') ? val.slice(7) : '',
      saved_filter_id: val.startsWith('saved:') ? val.slice(6) : '',
    });
    store.setPage(1);
    void store.fetchTickets();
  }

  function applyDrawerFilters(): void {
    const store = useTicketsStore.getState();
    store.setPage(1);
    setFilterDrawerOpen(false);
    void store.fetchTickets();
  }

  function resetAllFilters(): void {
    const store = useTicketsStore.getState();
    store.resetFilters();
    void store.fetchTickets();
  }

  async function handleSaveFilter(): Promise<void> {
    if (!saveFilterName.trim()) return;
    setSaveFilterError(null);
    try {
      await useTicketsStore
        .getState()
        .saveCurrentFilter(saveFilterName.trim(), canShareFilter && saveFilterShared);
      setSaveFilterName('');
      setSaveFilterShared(false);
    } catch (e) {
      setSaveFilterError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    }
  }

  async function handleExport(format: 'csv' | 'xlsx'): Promise<void> {
    setExportMenuOpen(false);
    setExportNotice(null);
    try {
      const result = await useTicketsStore.getState().exportCurrent(format);
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = result.filename;
      link.click();
      URL.revokeObjectURL(url);
      if (result.truncated) {
        setExportNotice(
          t('reports.exportTruncated', { total: result.total })
        );
      }
    } catch {
      setExportNotice(t('reports.exportFailed'));
    }
  }

  function goToPage(nextPage: number): void {
    if (nextPage < 1 || nextPage > totalPages) return;
    const store = useTicketsStore.getState();
    store.setPage(nextPage);
    void store.fetchTickets();
  }

  return (
    <div data-testid="tickets-list-view" className="space-y-4">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[18px] font-semibold text-[var(--omni-primary)]">
            {t('tickets.title')}
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] text-[11px] font-semibold">
            {t('common.earlyAccess')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 relative">
          <div className="relative">
            <button
              type="button"
              data-testid="btn-export-tickets"
              className="h-10 px-4 whitespace-nowrap rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#1F2937] text-[13px] font-medium inline-flex items-center gap-2 cursor-pointer shadow-[0_1px_2px_rgba(16,24,40,0.05)]"
              onClick={() => setExportMenuOpen((prev) => !prev)}
            >
              <Share className="h-4 w-4 text-[#4B5563]" />
              <span>{t('tickets.exportTickets')}</span>
            </button>
            {exportMenuOpen && (
              <div
                data-testid="tickets-export-menu"
                className="absolute end-0 mt-1.5 w-44 rounded-lg bg-white border border-[#E5E7EB] shadow-lg py-1 z-30"
              >
                <button
                  type="button"
                  data-testid="btn-export-tickets-csv"
                  className="w-full px-3.5 py-2 text-start text-xs text-[#1F2937] hover:bg-[var(--omni-tint)] cursor-pointer"
                  onClick={() => void handleExport('csv')}
                >
                  {t('tickets.exportCsv')}
                </button>
                <button
                  type="button"
                  data-testid="btn-export-tickets-xlsx"
                  className="w-full px-3.5 py-2 text-start text-xs text-[#1F2937] hover:bg-[var(--omni-tint)] cursor-pointer"
                  onClick={() => void handleExport('xlsx')}
                >
                  {t('tickets.exportXlsx')}
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="btn-create-ticket"
            className="h-10 px-4 whitespace-nowrap rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-[0_1px_2px_rgba(16,24,40,0.05)]"
            onClick={() => void navigate('/service-desk/ticketing/new')}
          >
            <Plus className="h-4 w-4" />
            <span>{t('tickets.createTicket')}</span>
          </button>
        </div>
      </div>

      {exportNotice && (
        <div
          data-testid="tickets-export-notice"
          className="px-4 py-2.5 rounded-lg bg-[#FFF8E2] border border-[#F59E0B]/40 text-xs text-[#92400E] flex items-center justify-between"
        >
          <span>{exportNotice}</span>
          <button
            aria-label={t('common.close')}
            type="button"
            className="cursor-pointer"
            onClick={() => setExportNotice(null)}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-full sm:w-64">
          <select
            value={selectedQuickValue}
            onChange={(e) => onQuickFilterChange(e.target.value)}
            data-testid="tickets-quick-filter-select"
            aria-label={t('tickets.chooseQuickFilter')}
            className="w-full h-10 px-3 rounded-[6px] border border-[#D1D5DB] bg-white text-[13px] text-[#374151] focus:outline-none focus:border-[var(--omni-primary)] cursor-pointer"
          >
            <option value="">{t('tickets.chooseQuickFilter')}</option>
            <optgroup label={t('tickets.presetsHeading')}>
              <option value="preset:my_assigned">{t('tickets.presets.my_assigned')}</option>
              <option value="preset:unassigned">{t('tickets.presets.unassigned')}</option>
              <option value="preset:open">{t('tickets.presets.open')}</option>
              <option value="preset:urgent">{t('tickets.presets.urgent')}</option>
              <option value="preset:overdue">{t('tickets.presets.overdue')}</option>
            </optgroup>
            {savedFilters.length > 0 && (
              <optgroup label={t('tickets.savedFiltersHeading')}>
                {savedFilters.map((sf) => (
                  <option key={sf.id} value={`saved:${sf.id}`}>
                    {sf.name}
                    {sf.is_shared ? ` (${t('tickets.sharedTag')})` : ''}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            data-testid="btn-open-ticket-filters"
            className="h-10 px-4 whitespace-nowrap rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold inline-flex items-center gap-2 cursor-pointer"
            onClick={() => setFilterDrawerOpen(true)}
          >
            <Filter className="h-4 w-4" />
            <span>{t('tickets.filtersBtn')}</span>
          </button>

          <button
            type="button"
            data-testid="btn-reset-ticket-filters"
            className="h-10 px-4 whitespace-nowrap rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] text-[13px] font-medium cursor-pointer"
            onClick={resetAllFilters}
          >
            {t('tickets.resetFilter')}
          </button>
        </div>
      </div>

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse min-w-[920px]">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                <th className="py-3.5 px-5 text-start w-[36%]">{t('tickets.table.ticket')}</th>
                <th className="py-3.5 px-4 text-start">{t('tickets.table.type')}</th>
                <th className="py-3.5 px-4 text-start">{t('tickets.table.priority')}</th>
                <th className="py-3.5 px-4 text-start">{t('tickets.table.workgroup')}</th>
                <th className="py-3.5 px-4 text-start">{t('tickets.table.assignee')}</th>
                <th className="py-3.5 px-4 text-start">{t('tickets.table.status')}</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
              {failed ? (
                <LoadFailedRow columns={6} onRetry={() => void useTicketsStore.getState().fetchTickets()} />
              ) : loading && tickets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-[#6B7280]">
                    {t('common.loading')}
                  </td>
                </tr>
              ) : tickets.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-[#6B7280]">
                    {t('tickets.empty')}
                  </td>
                </tr>
              ) : (
                tickets.map((tkt) => (
                  <tr
                    key={tkt.id}
                    data-testid={`ticket-row-${tkt.id}`}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-4 px-5">
                      <div className="flex items-center gap-3.5">
                        <span className="h-10 w-10 rounded-full bg-[var(--omni-primary)] text-white text-xs font-bold inline-flex items-center justify-center shrink-0">
                          {tkt.created_by_initials || 'TK'}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[11px] text-[#6B7280] font-mono" dir="ltr">
                            {tkt.display_number}
                          </div>
                          <button
                            type="button"
                            data-testid={`ticket-link-${tkt.id}`}
                            className="text-[13.5px] font-semibold text-[var(--omni-primary)] hover:underline text-start truncate block max-w-[300px] cursor-pointer"
                            onClick={() => void navigate(`/service-desk/ticketing/${tkt.id}`)}
                          >
                            {tkt.subject}
                          </button>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[#6B7280]">
                            <Clock className="h-3 w-3 shrink-0" />
                            <span className="truncate">
                              {tkt.created_by_name || tkt.contact_name || t('common.system')}
                            </span>
                            <span>{formatDateTime(tkt.created_at)}</span>
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-4 px-4 text-[#374151]">
                      {t(`tickets.types.${tkt.ticket_type || 'inquiry'}`)}
                    </td>

                    <td className="py-4 px-4">
                      <span
                        className={clsx(
                          'inline-flex px-2.5 py-0.5 rounded-[5px] text-xs font-semibold',
                          priorityStyle(tkt.priority)
                        )}
                      >
                        {t(`tickets.priorities.${tkt.priority}`)}
                      </span>
                    </td>

                    <td className="py-4 px-4 text-[#374151]">
                      {tkt.workgroup_name ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Users className="h-3.5 w-3.5 text-[#6B7280]" />
                          <span>{tkt.workgroup_name}</span>
                        </span>
                      ) : (
                        <span className="text-[#9CA3AF]">—</span>
                      )}
                    </td>

                    <td className="py-4 px-4 text-[#374151]">{tkt.assignee_name || '—'}</td>

                    <td className="py-4 px-4">
                      <span
                        className={clsx(
                          'inline-flex px-2.5 py-0.5 rounded-[5px] text-xs font-semibold',
                          statusStyle(tkt.status)
                        )}
                      >
                        {t(`tickets.statuses.${tkt.status}`)}
                      </span>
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
                onClick={() => goToPage(page - 1)}
              >
                {t('common.previous')}
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                className="h-8 px-3 rounded-md border border-[#D1D5DB] bg-white disabled:opacity-40 cursor-pointer"
                onClick={() => goToPage(page + 1)}
              >
                {t('common.next')}
              </button>
            </div>
          </div>
        )}
      </div>

      {filterDrawerOpen && (
        <Modal
          open
          onClose={() => setFilterDrawerOpen(false)}
          variant="drawer"
          testId="ticket-filters-drawer"
          ariaLabel={t('tickets.filtersBtn')}
          overlayClassName="bg-black/40"
          panelClassName="w-full max-w-md bg-white h-full shadow-2xl flex flex-col"
        >
          <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--omni-primary)]">
              {t('tickets.filtersBtn')}
            </h3>
            <button
              aria-label={t('common.close')}
              type="button"
              className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
              onClick={() => setFilterDrawerOpen(false)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div>
              <label htmlFor="tickets-list-search" className="block text-xs font-medium text-[#374151] mb-1">
                {t('tickets.filters.search')}
              </label>
              <input id="tickets-list-search"
                value={filters.q}
                onChange={(e) => useTicketsStore.getState().setFilter('q', e.target.value)}
                type="search"
                data-testid="ticket-filter-q"
                placeholder={t('tickets.filters.searchPlaceholder')}
                className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="tickets-list-type" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.type')}
                </label>
                <select id="tickets-list-type"
                  value={filters.ticket_type}
                  onChange={(e) =>
                    useTicketsStore.getState().setFilter('ticket_type', e.target.value)
                  }
                  data-testid="ticket-filter-type"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.types || []).map((typeKey) => (
                    <option key={typeKey} value={typeKey}>
                      {t(`tickets.types.${typeKey}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tickets-list-priority" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.priority')}
                </label>
                <select id="tickets-list-priority"
                  value={filters.priority}
                  onChange={(e) =>
                    useTicketsStore.getState().setFilter('priority', e.target.value)
                  }
                  data-testid="ticket-filter-priority"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.priorities || []).map((p) => (
                    <option key={p} value={p}>
                      {t(`tickets.priorities.${p}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="tickets-list-status" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.status')}
                </label>
                <select id="tickets-list-status"
                  value={filters.status}
                  onChange={(e) => useTicketsStore.getState().setFilter('status', e.target.value)}
                  data-testid="ticket-filter-status"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.statuses || []).map((st) => (
                    <option key={st} value={st}>
                      {t(`tickets.statuses.${st}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tickets-list-workgroup" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.workgroup')}
                </label>
                <select id="tickets-list-workgroup"
                  value={filters.workgroup_id}
                  onChange={(e) =>
                    useTicketsStore.getState().setFilter('workgroup_id', e.target.value)
                  }
                  data-testid="ticket-filter-wg"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.workgroups || []).map((wg) => (
                    <option key={wg.id} value={String(wg.id)}>
                      {wg.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="tickets-list-assignee" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.assignee')}
                </label>
                <select id="tickets-list-assignee"
                  value={filters.assignee_id}
                  onChange={(e) =>
                    useTicketsStore.getState().setFilter('assignee_id', e.target.value)
                  }
                  data-testid="ticket-filter-assignee"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.assignees || []).map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tickets-list-channel" className="block text-xs font-medium text-[#374151] mb-1">
                  {t('tickets.fields.channel')}
                </label>
                <select id="tickets-list-channel"
                  value={filters.inbox_id}
                  onChange={(e) =>
                    useTicketsStore.getState().setFilter('inbox_id', e.target.value)
                  }
                  data-testid="ticket-filter-channel"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
                >
                  <option value="">{t('common.all')}</option>
                  {(options?.channels || []).map((c) => (
                    <option key={c.inbox_id} value={String(c.inbox_id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-4 border-t border-[#E5E7EB] space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#374151]">
                <Bookmark className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                <span>{t('tickets.saveAsQuickFilter')}</span>
              </div>
              {saveFilterError && <div className="text-[11px] text-red-600">{saveFilterError}</div>}
              <div className="flex gap-2">
                <input
                  aria-label={t('tickets.savedFilterNamePlaceholder')}
                  value={saveFilterName}
                  onChange={(e) => setSaveFilterName(e.target.value)}
                  type="text"
                  data-testid="input-saved-filter-name"
                  placeholder={t('tickets.savedFilterNamePlaceholder')}
                  className="flex-1 h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
                />
                <button
                  type="button"
                  data-testid="btn-save-quick-filter"
                  disabled={!saveFilterName.trim()}
                  className="h-9 px-3.5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
                  onClick={() => void handleSaveFilter()}
                >
                  {t('common.save')}
                </button>
              </div>
              {canShareFilter && (
                <label className="inline-flex items-center gap-2 text-xs text-[#4B5563] cursor-pointer">
                  <input
                    checked={saveFilterShared}
                    onChange={(e) => setSaveFilterShared(e.target.checked)}
                    type="checkbox"
                    data-testid="checkbox-share-filter"
                    className="h-3.5 w-3.5"
                  />
                  <span>{t('tickets.shareWithWorkspace')}</span>
                </label>
              )}

              {savedFilters.length > 0 && (
                <div className="space-y-1.5 pt-2">
                  {savedFilters.map((sf) => (
                    <div
                      key={sf.id}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-md bg-[#F9FAFB] border border-[#E5E7EB] text-xs"
                    >
                      <span className="truncate">{sf.name}</span>
                      {sf.can_edit && (
                        <button
                          aria-label={`${t('common.delete')} ${sf.name}`}
                          type="button"
                          data-testid={`btn-delete-saved-filter-${sf.id}`}
                          className="text-red-600 hover:bg-red-50 p-[9px] rounded cursor-pointer"
                          onClick={() => void useTicketsStore.getState().deleteSavedFilter(sf.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="p-4 border-t border-[#E5E7EB] flex items-center justify-end gap-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs font-medium cursor-pointer"
              onClick={() => {
                resetAllFilters();
                setFilterDrawerOpen(false);
              }}
            >
              {t('tickets.resetFilter')}
            </button>
            <button
              type="button"
              data-testid="btn-apply-ticket-filters"
              className="h-9 px-5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold cursor-pointer"
              onClick={applyDrawerFilters}
            >
              {t('common.apply')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
