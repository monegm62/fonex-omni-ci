import type { FormEvent } from 'react';
import {
  ArrowRightLeft,
  Bookmark,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ExternalLink,
  LayoutGrid,
  Link2,
  Search,
  Tag,
  User,
  Users,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { MonitorInteractionRow, MonitorStatusKey } from '@/app/api';
import { useMonitorStore } from '@/stores/monitor.store';
import {
  MEDIA_KIND_OPTIONS,
  MONITOR_STATUS_ORDER,
  STATUS_VISUAL_STYLES,
} from './monitorFormatters';
import { formatDateTime } from '@/lib/dates';
import { LoadFailedRow } from '@/design-system/LoadFailed';

export interface MonitorInteractionsTabProps {
  onRequestResolve: (interaction: MonitorInteractionRow) => void;
  onRequestTransfer: (interaction: MonitorInteractionRow) => void;
}

export function MonitorInteractionsTab({
  onRequestResolve,
  onRequestTransfer,
}: MonitorInteractionsTabProps) {
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();

  const intSearch = useMonitorStore((s) => s.intSearch);
  const intMedia = useMonitorStore((s) => s.intMedia);
  const intChannelId = useMonitorStore((s) => s.intChannelId);
  const intGroupId = useMonitorStore((s) => s.intGroupId);
  const intMemberId = useMonitorStore((s) => s.intMemberId);
  const intStatus = useMonitorStore((s) => s.intStatus);
  const intLabel = useMonitorStore((s) => s.intLabel);
  const channels = useMonitorStore((s) => s.channels);
  const labels = useMonitorStore((s) => s.labels);
  const catalogWorkgroups = useMonitorStore((s) => s.catalogWorkgroups);
  const catalogMembers = useMonitorStore((s) => s.catalogMembers);
  const interactions = useMonitorStore((s) => s.interactions);
  const interactionsTotal = useMonitorStore((s) => s.interactionsTotal);
  const interactionsPage = useMonitorStore((s) => s.interactionsPage);
  const interactionsPerPage = useMonitorStore((s) => s.interactionsPerPage);
  const interactionsLoading = useMonitorStore((s) => s.interactionsLoading);
  const failed = useMonitorStore((s) => s.failed.interactions);

  const totalPages = Math.max(1, Math.ceil(interactionsTotal / interactionsPerPage));
  const rangeFrom =
    interactionsTotal === 0 ? 0 : (interactionsPage - 1) * interactionsPerPage + 1;
  const rangeTo = Math.min(interactionsTotal, interactionsPage * interactionsPerPage);

  function mediaLabel(kind: string): string {
    const key = `monitor.media.${kind}`;
    return i18n.exists(key) ? t(key) : kind;
  }

  function applyFilters(e: FormEvent): void {
    e.preventDefault();
    const store = useMonitorStore.getState();
    store.setInteractionsPage(1);
    void store.fetchInteractions();
  }

  function goToPage(nextPage: number): void {
    if (nextPage < 1 || nextPage > totalPages) return;
    const store = useMonitorStore.getState();
    store.setInteractionsPage(nextPage);
    void store.fetchInteractions();
  }

  function openConversation(row: MonitorInteractionRow): void {
    const path = row.can_open_live ? '/service-desk/inbox' : '/service-desk/inbox/investigate';
    void navigate(`${path}?conversation=${encodeURIComponent(String(row.id))}`);
  }

  return (
    <div data-testid="monitor-interactions-tab" className="space-y-4">
      <form className="grid grid-cols-1 md:grid-cols-3 gap-3" onSubmit={applyFilters}>
        <div className="relative">
          <Search className="h-4 w-4 text-[#6B7280] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            aria-label={t('monitor.filters.searchCustomer')}
            value={intSearch}
            onChange={(e) => useMonitorStore.getState().setIntSearch(e.target.value)}
            type="search"
            data-testid="int-filter-search"
            placeholder={t('monitor.filters.searchCustomer')}
            className="w-full h-10 ps-9 pe-3 rounded-lg border border-[#D1D5DB] bg-white text-[13px] text-[#1A1D24] focus:outline-none focus:border-[var(--omni-primary)]"
          />
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <LayoutGrid className="h-4 w-4" />
          </span>
          <select
            value={intMedia}
            onChange={(e) => useMonitorStore.getState().setIntMedia(e.target.value)}
            data-testid="int-filter-media"
            aria-label={t('monitor.filters.allMedia')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allMedia')}</option>
            {MEDIA_KIND_OPTIONS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`monitor.media.${kind}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <Link2 className="h-4 w-4" />
          </span>
          <select
            value={intChannelId}
            onChange={(e) => useMonitorStore.getState().setIntChannelId(e.target.value)}
            data-testid="int-filter-channel"
            aria-label={t('monitor.filters.allChannels')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allChannels')}</option>
            {channels.map((ch) => (
              <option key={ch.id} value={String(ch.id)}>
                {ch.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <Users className="h-4 w-4" />
          </span>
          <select
            value={intGroupId}
            onChange={(e) => useMonitorStore.getState().setIntGroupId(e.target.value)}
            data-testid="int-filter-group"
            aria-label={t('monitor.filters.allGroups')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allGroups')}</option>
            {catalogWorkgroups.map((wg) => (
              <option key={wg.id} value={String(wg.id)}>
                {wg.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <User className="h-4 w-4" />
          </span>
          <select
            value={intMemberId}
            onChange={(e) => useMonitorStore.getState().setIntMemberId(e.target.value)}
            data-testid="int-filter-member"
            aria-label={t('monitor.filters.allMembers')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allMembers')}</option>
            {catalogMembers.map((m) => (
              <option key={m.user_id} value={String(m.user_id)}>
                {m.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <Bookmark className="h-4 w-4" />
          </span>
          <select
            value={intStatus}
            onChange={(e) =>
              useMonitorStore.getState().setIntStatus(e.target.value as MonitorStatusKey | '')
            }
            data-testid="int-filter-status"
            aria-label={t('monitor.filters.allStatus')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allStatus')}</option>
            {MONITOR_STATUS_ORDER.map((st) => (
              <option key={st} value={st}>
                {t(`monitor.cards.${st}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <Tag className="h-4 w-4" />
          </span>
          <select
            value={intLabel}
            onChange={(e) => useMonitorStore.getState().setIntLabel(e.target.value)}
            data-testid="int-filter-label"
            aria-label={t('monitor.filters.allLabels')}
            className="flex-1 h-full px-3 bg-white text-[13px] text-[#1A1D24] focus:outline-none cursor-pointer"
          >
            <option value="">{t('monitor.filters.allLabels')}</option>
            {labels.map((lbl) => (
              <option key={lbl.id} value={lbl.slug}>
                {lbl.title}
              </option>
            ))}
          </select>
        </div>

        <div className="hidden md:block" />

        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            data-testid="int-filter-clear"
            className="h-10 flex-1 px-5 rounded-lg border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] text-[13px] font-medium transition-colors cursor-pointer"
            onClick={() => void useMonitorStore.getState().clearInteractionFilters()}
          >
            {t('monitor.filters.clear')}
          </button>
          <button
            type="submit"
            data-testid="int-filter-apply"
            className="h-10 flex-1 px-5 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold transition-colors cursor-pointer"
          >
            {t('monitor.filters.apply')}
          </button>
        </div>
      </form>

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse min-w-[980px]">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                <th className="py-3 px-4 text-start">
                  {t('monitor.interactionsTable.customerName')}
                </th>
                <th className="py-3 px-3 text-start">{t('monitor.interactionsTable.channel')}</th>
                <th className="py-3 px-3 text-start">{t('monitor.interactionsTable.workgroup')}</th>
                <th className="py-3 px-3 text-start">{t('monitor.interactionsTable.agent')}</th>
                <th className="py-3 px-3 text-center">{t('monitor.interactionsTable.status')}</th>
                <th className="py-3 px-3 text-start">{t('monitor.interactionsTable.labels')}</th>
                <th className="py-3 px-3 text-start">
                  <button
                    type="button"
                    data-testid="int-sort-created_at"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() =>
                      void useMonitorStore.getState().toggleInteractionSort('created_at')
                    }
                  >
                    <span>{t('monitor.interactionsTable.startTime')}</span>
                    <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151]" />
                  </button>
                </th>
                <th className="py-3 px-3 text-start">
                  <button
                    type="button"
                    data-testid="int-sort-last_activity_at"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() =>
                      void useMonitorStore.getState().toggleInteractionSort('last_activity_at')
                    }
                  >
                    <span>{t('monitor.interactionsTable.lastActivity')}</span>
                    <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151]" />
                  </button>
                </th>
                <th className="py-3 px-3 text-center">{t('monitor.interactionsTable.actions')}</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
              {failed ? (
                <LoadFailedRow columns={9} onRetry={() => void useMonitorStore.getState().fetchInteractions()} />
              ) : interactionsLoading && interactions.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-[#6B7280]">
                    {t('common.loading')}
                  </td>
                </tr>
              ) : interactions.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-[#6B7280]">
                    {t('monitor.interactionsTable.empty')}
                  </td>
                </tr>
              ) : (
                interactions.map((row) => (
                  <tr
                    key={row.id}
                    data-testid={`monitor-int-row-${row.id}`}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-medium text-[#1A1D24]">
                        {row.contact?.name || `#${row.display_id}`}
                      </div>
                      <div className="text-[11px] text-[#6B7280] tabular-nums">
                        #{row.display_id}
                      </div>
                    </td>

                    <td className="py-3 px-3">
                      <div className="font-medium text-[#1A1D24] truncate max-w-[150px]">
                        {row.channel.name}
                      </div>
                      <div className="text-[11px] text-[#6B7280]">
                        {mediaLabel(row.channel.kind)}
                      </div>
                    </td>

                    <td className="py-3 px-3 text-[#374151]">
                      {row.workgroup?.name || t('monitor.interactionsTable.noWorkgroup')}
                    </td>

                    <td className="py-3 px-3 text-[#374151]">
                      {row.assignee?.name || t('monitor.interactionsTable.unassigned')}
                    </td>

                    <td className="py-3 px-3 text-center">
                      <span
                        data-testid={`int-status-pill-${row.id}`}
                        className={clsx(
                          'inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold',
                          STATUS_VISUAL_STYLES[row.monitor_status]?.badgeBg,
                          STATUS_VISUAL_STYLES[row.monitor_status]?.badgeText
                        )}
                      >
                        {t(`monitor.cards.${row.monitor_status}`)}
                      </span>
                    </td>

                    <td className="py-3 px-3">
                      <div className="flex flex-wrap gap-1 max-w-[170px]">
                        {row.labels.map((lbl) => (
                          <span
                            key={lbl.slug}
                            className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium text-white"
                            style={{ backgroundColor: lbl.color || '#1B2559' }}
                          >
                            {lbl.title}
                          </span>
                        ))}
                        {row.labels.length === 0 && <span className="text-xs text-[#9CA3AF]">—</span>}
                      </div>
                    </td>

                    <td className="py-3 px-3 text-xs text-[#4B5563] whitespace-nowrap tabular-nums">
                      {formatDateTime(row.created_at)}
                    </td>

                    <td className="py-3 px-3 text-xs text-[#4B5563] whitespace-nowrap tabular-nums">
                      {formatDateTime(row.last_activity_at)}
                    </td>

                    <td className="py-3 px-3">
                      <div className="flex items-center justify-center gap-1">
                        <button
                          type="button"
                          data-testid={`int-action-open-${row.id}`}
                          title={t('monitor.interactionsTable.openAction')}
                          aria-label={t('monitor.interactionsTable.openAction')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => openConversation(row)}
                        >
                          <ExternalLink className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`int-action-resolve-${row.id}`}
                          disabled={row.monitor_status === 'resolved'}
                          title={t('monitor.interactionsTable.resolveAction')}
                          aria-label={t('monitor.interactionsTable.resolveAction')}
                          className="p-1.5 rounded-md text-[#16A34A] hover:bg-green-50 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                          onClick={() => onRequestResolve(row)}
                        >
                          <CheckCircle2 className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`int-action-transfer-${row.id}`}
                          disabled={row.monitor_status === 'resolved'}
                          title={t('monitor.interactionsTable.transferAction')}
                          aria-label={t('monitor.interactionsTable.transferAction')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                          onClick={() => onRequestTransfer(row)}
                        >
                          <ArrowRightLeft className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {interactionsTotal > 0 && (
          <div className="px-4 py-3 border-t border-[#E5E7EB] flex items-center justify-between text-xs text-[#4B5563]">
            <span>
              {t('monitor.interactionsTable.showingRange', {
                from: rangeFrom,
                to: rangeTo,
                total: interactionsTotal,
              })}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                aria-label={t('common.previous')}
                type="button"
                data-testid="int-page-prev"
                disabled={interactionsPage <= 1}
                className="h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] disabled:opacity-40 inline-flex items-center cursor-pointer"
                onClick={() => goToPage(interactionsPage - 1)}
              >
                <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              </button>
              <span className="px-2 font-medium tabular-nums">
                {interactionsPage} / {totalPages}
              </span>
              <button
                aria-label={t('common.next')}
                type="button"
                data-testid="int-page-next"
                disabled={interactionsPage >= totalPages}
                className="h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] disabled:opacity-40 inline-flex items-center cursor-pointer"
                onClick={() => goToPage(interactionsPage + 1)}
              >
                <ChevronRight className="h-4 w-4 rtl:rotate-180" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
