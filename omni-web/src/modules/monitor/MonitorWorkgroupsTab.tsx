import { useState, type FormEvent } from 'react';
import {
  AlarmClock,
  Bot,
  CheckCheck,
  ChevronsUpDown,
  Hourglass,
  Inbox,
  Info,
  LayoutGrid,
  MessagesSquare,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { MonitorStatusKey } from '@/app/api';
import { useMonitorStore } from '@/stores/monitor.store';
import {
  MEDIA_KIND_OPTIONS,
  MONITOR_STATUS_ORDER,
  STATUS_VISUAL_STYLES,
  formatDurationHms,
} from './monitorFormatters';

const SORT_COLS = [
  { key: 'ready_members', labelKey: 'monitor.workgroupsTable.readyAllMembers' },
  { key: 'with_operator', labelKey: 'monitor.workgroupsTable.withOperator' },
  { key: 'queued', labelKey: 'monitor.workgroupsTable.queued' },
  { key: 'pending', labelKey: 'monitor.workgroupsTable.pending' },
  { key: 'active', labelKey: 'monitor.workgroupsTable.active' },
  { key: 'snoozed', labelKey: 'monitor.workgroupsTable.snoozed' },
  { key: 'resolved', labelKey: 'monitor.workgroupsTable.resolved' },
  { key: 'longest_handle_sec', labelKey: 'monitor.workgroupsTable.longestHandle' },
  { key: 'longest_wait_sec', labelKey: 'monitor.workgroupsTable.longestWait' },
] as const;

function StatusBadgeIcon({ status }: { status: MonitorStatusKey }) {
  if (status === 'with_operator') return <Bot className="h-3.5 w-3.5" />;
  if (status === 'queued') return <Inbox className="h-3.5 w-3.5" />;
  if (status === 'pending') return <Hourglass className="h-3.5 w-3.5" />;
  if (status === 'active') return <UserCheck className="h-3.5 w-3.5" />;
  if (status === 'snoozed') return <AlarmClock className="h-3.5 w-3.5" />;
  return <CheckCheck className="h-3.5 w-3.5" />;
}

export function MonitorWorkgroupsTab() {
  const { t } = useTranslation();
  const [showGroupsInfo, setShowGroupsInfo] = useState(false);

  const wgSearch = useMonitorStore((s) => s.wgSearch);
  const wgMedia = useMonitorStore((s) => s.wgMedia);
  const workgroups = useMonitorStore((s) => s.workgroups);
  const workgroupsTotal = useMonitorStore((s) => s.workgroupsTotal);
  const workgroupsLoading = useMonitorStore((s) => s.workgroupsLoading);
  // Subscribe to nowMs so durations tick every second
  useMonitorStore((s) => s.nowMs);
  const elapsedSince = useMonitorStore((s) => s.elapsedSince);

  function applyFilters(e: FormEvent): void {
    e.preventDefault();
    void useMonitorStore.getState().fetchWorkgroups();
  }

  return (
    <div data-testid="monitor-workgroups-tab" className="space-y-4">
      <form className="flex flex-wrap items-center gap-3" onSubmit={applyFilters}>
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-[#6B7280] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={wgSearch}
            onChange={(e) => useMonitorStore.getState().setWgSearch(e.target.value)}
            type="search"
            data-testid="wg-filter-search"
            placeholder={t('monitor.filters.searchGroup')}
            className="w-full h-10 ps-9 pe-3 rounded-lg border border-[#D1D5DB] bg-white text-[13px] text-[#1A1D24] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[var(--omni-primary)]"
          />
        </div>

        <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden w-full sm:w-[260px]">
          <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
            <LayoutGrid className="h-4 w-4" />
          </span>
          <select
            value={wgMedia}
            onChange={(e) => useMonitorStore.getState().setWgMedia(e.target.value)}
            data-testid="wg-filter-media"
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

        <button
          type="submit"
          data-testid="wg-filter-apply"
          className="h-10 px-6 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold transition-colors cursor-pointer min-w-[118px]"
        >
          {t('monitor.filters.apply')}
        </button>

        <button
          type="button"
          data-testid="wg-filter-clear"
          className="h-10 px-6 rounded-lg border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] text-[13px] font-medium transition-colors cursor-pointer min-w-[118px]"
          onClick={() => void useMonitorStore.getState().clearWorkgroupFilters()}
        >
          {t('monitor.filters.clear')}
        </button>
      </form>

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse min-w-[1040px]">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                <th className="py-3 px-4 text-start min-w-[165px]">
                  <div className="inline-flex items-center gap-1.5 relative">
                    <button
                      type="button"
                      data-testid="wg-sort-name"
                      className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                      onClick={() => void useMonitorStore.getState().toggleWorkgroupSort('name')}
                    >
                      <span>{t('monitor.workgroupsTable.groupsCol', { count: workgroupsTotal })}</span>
                      <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151]" />
                    </button>
                    <button
                      type="button"
                      data-testid="wg-groups-info-btn"
                      aria-label={t('monitor.workgroupsTable.workgroupSumNote')}
                      className="text-[#6B7280] hover:text-[var(--omni-primary)] cursor-pointer inline-flex items-center"
                      onMouseEnter={() => setShowGroupsInfo(true)}
                      onMouseLeave={() => setShowGroupsInfo(false)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowGroupsInfo((prev) => !prev);
                      }}
                    >
                      <Info className="h-3.5 w-3.5" />
                    </button>
                    {showGroupsInfo && (
                      <div
                        data-testid="wg-groups-info-tooltip"
                        className="absolute start-0 top-full mt-2 w-72 rounded-lg bg-[#111827] text-white text-[11px] leading-relaxed font-normal px-3 py-2 shadow-lg z-30 text-start whitespace-normal"
                      >
                        {t('monitor.workgroupsTable.workgroupSumNote')}
                      </div>
                    )}
                  </div>
                </th>
                {SORT_COLS.map((col) => (
                  <th key={col.key} className="py-3 px-2.5 text-center">
                    <button
                      type="button"
                      data-testid={`wg-sort-${col.key}`}
                      className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                      onClick={() => void useMonitorStore.getState().toggleWorkgroupSort(col.key)}
                    >
                      <span>{t(col.labelKey)}</span>
                      <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151] shrink-0" />
                    </button>
                  </th>
                ))}
                <th className="py-3 px-3 text-center">{t('monitor.workgroupsTable.manage')}</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
              {workgroupsLoading && workgroups.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-[#6B7280]">
                    {t('common.loading')}
                  </td>
                </tr>
              ) : workgroups.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-[#6B7280]">
                    {t('monitor.workgroupsTable.empty')}
                  </td>
                </tr>
              ) : (
                workgroups.map((row) => (
                  <tr
                    key={row.id}
                    data-testid={`monitor-wg-row-${row.id}`}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2.5 font-medium">
                        <Users className="h-4 w-4 text-[var(--omni-primary)] shrink-0" />
                        <span className="truncate max-w-[180px]" title={row.name}>
                          {row.name}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 px-2.5 text-center tabular-nums font-medium">
                      {row.ready_members} / {row.total_members}
                    </td>

                    {MONITOR_STATUS_ORDER.map((st) => (
                      <td key={st} className="py-3.5 px-2.5 text-center">
                        <button
                          type="button"
                          data-testid={`wg-badge-${row.id}-${st}`}
                          className={clsx(
                            'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums cursor-pointer hover:opacity-85',
                            STATUS_VISUAL_STYLES[st].badgeBg,
                            STATUS_VISUAL_STYLES[st].badgeText
                          )}
                          onClick={() =>
                            void useMonitorStore
                              .getState()
                              .openInteractionsWithFilter({ workgroupId: row.id, status: st })
                          }
                        >
                          <StatusBadgeIcon status={st} />
                          <span>{row[st]}</span>
                        </button>
                      </td>
                    ))}

                    <td className="py-3.5 px-2.5 text-center tabular-nums text-[#374151]">
                      {formatDurationHms(
                        elapsedSince(row.longest_handle_since, row.longest_handle_sec)
                      )}
                    </td>

                    <td className="py-3.5 px-2.5 text-center tabular-nums text-[#374151]">
                      {formatDurationHms(elapsedSince(row.longest_wait_since, row.longest_wait_sec))}
                    </td>

                    <td className="py-3.5 px-3">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`wg-action-members-${row.id}`}
                          title={t('monitor.workgroupsTable.viewMembers')}
                          aria-label={t('monitor.workgroupsTable.viewMembers')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() =>
                            void useMonitorStore.getState().openMembersForWorkgroup(row.id)
                          }
                        >
                          <Users className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`wg-action-interactions-${row.id}`}
                          title={t('monitor.workgroupsTable.viewInteractions')}
                          aria-label={t('monitor.workgroupsTable.viewInteractions')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() =>
                            void useMonitorStore
                              .getState()
                              .openInteractionsWithFilter({ workgroupId: row.id })
                          }
                        >
                          <MessagesSquare className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
