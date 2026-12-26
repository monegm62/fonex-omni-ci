import type { FormEvent } from 'react';
import {
  ChevronsUpDown,
  Hourglass,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  Search,
  Settings,
  UserCheck,
  Users,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { MonitorMemberRow } from '@/app/api';
import { useMonitorStore } from '@/stores/monitor.store';
import {
  MEDIA_KIND_OPTIONS,
  STATUS_VISUAL_STYLES,
  formatDurationHms,
  memberPresenceDotClass,
} from './monitorFormatters';
import { FullCapacityChip } from './FullCapacityChip';
import { LoadFailedRow } from '@/design-system/LoadFailed';

export interface MonitorMembersTabProps {
  onOpenDetails: (member: MonitorMemberRow) => void;
  onRequestSetOffline: (member: MonitorMemberRow) => void;
}

const SORT_COLS = [
  { key: 'status_duration_sec', labelKey: 'monitor.membersTable.statusDuration' },
  { key: 'assigned_groups_count', labelKey: 'monitor.membersTable.assignedGroups' },
  { key: 'pending', labelKey: 'monitor.membersTable.pending' },
  { key: 'active', labelKey: 'monitor.membersTable.active' },
  { key: 'longest_handle_sec', labelKey: 'monitor.membersTable.longestHandle' },
  { key: 'longest_wait_sec', labelKey: 'monitor.membersTable.longestWait' },
] as const;

function groupsTooltip(member: MonitorMemberRow): string {
  if (!member.assigned_groups.length) return '';
  return member.assigned_groups.map((g) => g.name).join(', ');
}

export function MonitorMembersTab({
  onOpenDetails,
  onRequestSetOffline,
}: MonitorMembersTabProps) {
  const { t } = useTranslation();

  const memberSearch = useMonitorStore((s) => s.memberSearch);
  const memberMedia = useMonitorStore((s) => s.memberMedia);
  const memberGroupId = useMonitorStore((s) => s.memberGroupId);
  const catalogWorkgroups = useMonitorStore((s) => s.catalogWorkgroups);
  const members = useMonitorStore((s) => s.members);
  const membersTotal = useMonitorStore((s) => s.membersTotal);
  const membersLoading = useMonitorStore((s) => s.membersLoading);
  const failed = useMonitorStore((s) => s.failed.members);
  // Subscribe to nowMs for 1s live duration updates
  useMonitorStore((s) => s.nowMs);
  const elapsedSince = useMonitorStore((s) => s.elapsedSince);

  function applyFilters(e: FormEvent): void {
    e.preventDefault();
    void useMonitorStore.getState().fetchMembers();
  }

  return (
    <div data-testid="monitor-members-tab" className="space-y-4">
      <form className="space-y-2.5" onSubmit={applyFilters}>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="relative">
            <Search className="h-4 w-4 text-[#6B7280] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              aria-label={t('monitor.filters.searchMember')}
              value={memberSearch}
              onChange={(e) => useMonitorStore.getState().setMemberSearch(e.target.value)}
              type="search"
              data-testid="member-filter-search"
              placeholder={t('monitor.filters.searchMember')}
              className="w-full h-10 ps-9 pe-3 rounded-lg border border-[#D1D5DB] bg-white text-[13px] text-[#1A1D24] focus:outline-none focus:border-[var(--omni-primary)]"
            />
          </div>

          <div className="flex items-center h-10 rounded-lg border border-[#D1D5DB] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
            <span className="h-full px-2.5 inline-flex items-center justify-center border-e border-[#E5E7EB] text-[#6B7280] bg-[#F9FAFB]">
              <LayoutGrid className="h-4 w-4" />
            </span>
            <select
              value={memberMedia}
              onChange={(e) => useMonitorStore.getState().setMemberMedia(e.target.value)}
              data-testid="member-filter-media"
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
              <Users className="h-4 w-4" />
            </span>
            <select
              value={memberGroupId}
              onChange={(e) => useMonitorStore.getState().setMemberGroupId(e.target.value)}
              data-testid="member-filter-group"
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
        </div>

        <div className="flex justify-end gap-3">
          <button
            type="button"
            data-testid="member-filter-clear"
            className="h-10 px-6 rounded-lg border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] text-[13px] font-medium transition-colors cursor-pointer min-w-[140px]"
            onClick={() => void useMonitorStore.getState().clearMemberFilters()}
          >
            {t('monitor.filters.clear')}
          </button>
          <button
            type="submit"
            data-testid="member-filter-apply"
            className="h-10 px-6 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold transition-colors cursor-pointer min-w-[140px]"
          >
            {t('monitor.filters.apply')}
          </button>
        </div>
      </form>

      <div className="bg-white rounded-[10px] border border-[#E5E7EB] overflow-hidden shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse min-w-[920px]">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)] text-[#1A1D24] text-[12px] font-semibold">
                <th className="py-3 px-4 text-start min-w-[220px]">
                  <button
                    type="button"
                    data-testid="member-sort-name"
                    className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                    onClick={() => void useMonitorStore.getState().toggleMemberSort('name')}
                  >
                    <span>{t('monitor.membersTable.membersCol', { count: membersTotal })}</span>
                    <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151]" />
                  </button>
                </th>
                {SORT_COLS.map((col) => (
                  <th key={col.key} className="py-3 px-3 text-center">
                    <button
                      type="button"
                      data-testid={`member-sort-${col.key}`}
                      className="inline-flex items-center gap-1 cursor-pointer hover:text-[var(--omni-primary)]"
                      onClick={() => void useMonitorStore.getState().toggleMemberSort(col.key)}
                    >
                      <span>{t(col.labelKey)}</span>
                      <ChevronsUpDown className="h-3.5 w-3.5 text-[#374151] shrink-0" />
                    </button>
                  </th>
                ))}
                <th className="py-3 px-4 text-center">{t('monitor.membersTable.manage')}</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F5F9] text-[13px] text-[#1A1D24]">
              {failed ? (
                <LoadFailedRow columns={8} onRetry={() => void useMonitorStore.getState().fetchMembers()} />
              ) : membersLoading && members.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-[#6B7280]">
                    {t('common.loading')}
                  </td>
                </tr>
              ) : members.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-[#6B7280]">
                    {t('monitor.membersTable.empty')}
                  </td>
                </tr>
              ) : (
                members.map((member) => (
                  <tr
                    key={member.user_id}
                    data-testid={`monitor-member-row-${member.user_id}`}
                    className="hover:bg-[#F9FAFB] transition-colors"
                  >
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <span
                          className="relative h-9 w-9 rounded-full border border-[#86EFAC] bg-[#F0FDF4] text-[#15803D] text-xs font-bold inline-flex items-center justify-center shrink-0"
                          title={
                            member.not_ready_reason_name
                              ? `${member.state} (${member.not_ready_reason_name})`
                              : member.state
                          }
                        >
                          {member.initials}
                          <span
                            data-testid={`member-status-dot-${member.user_id}`}
                            data-state={member.state}
                            className={clsx(
                              'absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white',
                              memberPresenceDotClass(member.state)
                            )}
                          />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[#1A1D24] truncate">{member.name}</span>
                            <FullCapacityChip member={member} />
                          </div>
                          {member.state === 'not_ready' && member.not_ready_reason_name && (
                            <div className="text-[11px] text-[#B45309] truncate">
                              {t('agentState.notReady')} · {member.not_ready_reason_name}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    <td
                      data-testid={`member-duration-${member.user_id}`}
                      className="py-3.5 px-3 text-center tabular-nums text-[#374151]"
                    >
                      {formatDurationHms(elapsedSince(member.state_since, member.status_duration_sec))}
                    </td>

                    <td className="py-3.5 px-3 text-center">
                      <span
                        className="inline-block px-2 py-0.5 rounded text-xs font-medium text-[#374151]"
                        title={groupsTooltip(member) || t('monitor.membersTable.noGroupsAssigned')}
                      >
                        {member.assigned_groups_count}
                      </span>
                    </td>

                    <td className="py-3.5 px-3 text-center">
                      <button
                        type="button"
                        data-testid={`member-badge-${member.user_id}-pending`}
                        className={clsx(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums cursor-pointer hover:opacity-85',
                          STATUS_VISUAL_STYLES.pending.badgeBg,
                          STATUS_VISUAL_STYLES.pending.badgeText
                        )}
                        onClick={() =>
                          void useMonitorStore
                            .getState()
                            .openInteractionsWithFilter({ assigneeId: member.user_id, status: 'pending' })
                        }
                      >
                        <Hourglass className="h-3.5 w-3.5" />
                        <span>{member.pending}</span>
                      </button>
                    </td>

                    <td className="py-3.5 px-3 text-center">
                      <button
                        type="button"
                        data-testid={`member-badge-${member.user_id}-active`}
                        className={clsx(
                          'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold tabular-nums cursor-pointer hover:opacity-85',
                          STATUS_VISUAL_STYLES.active.badgeBg,
                          STATUS_VISUAL_STYLES.active.badgeText
                        )}
                        onClick={() =>
                          void useMonitorStore
                            .getState()
                            .openInteractionsWithFilter({ assigneeId: member.user_id, status: 'active' })
                        }
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                        <span>{member.active}</span>
                      </button>
                    </td>

                    <td className="py-3.5 px-3 text-center tabular-nums text-[#374151]">
                      {formatDurationHms(
                        elapsedSince(member.longest_handle_since, member.longest_handle_sec)
                      )}
                    </td>

                    <td className="py-3.5 px-3 text-center tabular-nums text-[#374151]">
                      {formatDurationHms(
                        elapsedSince(member.longest_wait_since, member.longest_wait_sec)
                      )}
                    </td>

                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`member-action-details-${member.user_id}`}
                          title={t('monitor.membersTable.memberDetails')}
                          aria-label={t('monitor.membersTable.memberDetails')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => onOpenDetails(member)}
                        >
                          <Settings className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`member-action-interactions-${member.user_id}`}
                          title={t('monitor.membersTable.memberInteractions')}
                          aria-label={t('monitor.membersTable.memberInteractions')}
                          className="p-1.5 rounded-md text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() =>
                            void useMonitorStore
                              .getState()
                              .openInteractionsWithFilter({ assigneeId: member.user_id })
                          }
                        >
                          <MessagesSquare className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          data-testid={`member-action-offline-${member.user_id}`}
                          disabled={member.state === 'offline'}
                          title={t('monitor.membersTable.setOffline')}
                          aria-label={t('monitor.membersTable.setOffline')}
                          className="p-1.5 rounded-md text-[var(--omni-danger)] hover:bg-red-50 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                          onClick={() => onRequestSetOffline(member)}
                        >
                          <LogOut className="h-4 w-4" />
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
