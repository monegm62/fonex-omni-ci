import { useEffect, useState } from 'react';
import { Clock, Users, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { AgentStateLogItem, MonitorMemberRow } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';
import {
  formatDurationHms,
  memberPresenceDotClass,
} from './monitorFormatters';
import { FullCapacityChip } from './FullCapacityChip';
import { formatDateTime } from '@/lib/dates';

export interface MemberDetailsDrawerProps {
  member: MonitorMemberRow;
  onClose: () => void;
}

function stateLabelKey(st: string): string {
  if (st === 'ready') return 'agentState.ready';
  if (st === 'not_ready') return 'agentState.notReady';
  if (st === 'disconnected') return 'agentState.disconnected';
  return 'agentState.offline';
}

export function MemberDetailsDrawer({ member, onClose }: MemberDetailsDrawerProps) {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<AgentStateLogItem[]>([]);
  const [loading, setLoading] = useState(false);

  useMonitorStore((s) => s.nowMs);
  const elapsedSince = useMonitorStore((s) => s.elapsedSince);

  useEffect(() => {
    let cancelled = false;
    async function loadLogs(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore
          .getState()
          .api.listAgentStateLogs({ user_id: member.user_id });
        if (!cancelled) setLogs(res.logs);
      } catch {
        if (!cancelled) setLogs([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadLogs();
    return () => {
      cancelled = true;
    };
  }, [member.user_id]);

  return (
    <Modal
      open
      onClose={onClose}
      variant="drawer"
      testId="member-details-drawer"
      ariaLabel={member.name}
      overlayClassName="bg-black/40"
      panelClassName="w-full max-w-md bg-white h-full shadow-2xl border-s border-[#E5E7EB] flex flex-col"
    >
      <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <span className="relative h-10 w-10 rounded-full border border-[#86EFAC] bg-[#F0FDF4] text-[#15803D] text-xs font-bold inline-flex items-center justify-center shrink-0">
            {member.initials}
            <span
              className={clsx(
                'absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white',
                memberPresenceDotClass(member.state)
              )}
            />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-[#1A1D24] truncate">{member.name}</h3>
            <p className="text-xs text-[#6B7280] truncate">{member.email}</p>
          </div>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          data-testid="drawer-close-btn"
          className="p-1.5 rounded-md text-[#6B7280] hover:bg-gray-100 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-[#E5E7EB] p-3 bg-[#F9FAFB]">
            <div className="text-[11px] font-medium text-[#6B7280] mb-1">
              {t('monitor.drawer.currentState')}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#1A1D24]">
              <span className={clsx('h-2.5 w-2.5 rounded-full', memberPresenceDotClass(member.state))} />
              <span>{t(stateLabelKey(member.state))}</span>
              <FullCapacityChip member={member} />
            </div>
            {member.not_ready_reason_name && (
              <div className="text-xs text-[#B45309] mt-1">{member.not_ready_reason_name}</div>
            )}
          </div>

          <div className="rounded-lg border border-[#E5E7EB] p-3 bg-[#F9FAFB]">
            <div className="text-[11px] font-medium text-[#6B7280] mb-1">
              {t('monitor.drawer.statusDuration')}
            </div>
            <div className="flex items-center gap-1.5 text-sm font-semibold text-[#1A1D24] tabular-nums">
              <Clock className="h-4 w-4 text-[var(--omni-primary)]" />
              <span>{formatDurationHms(elapsedSince(member.state_since, member.status_duration_sec))}</span>
            </div>
          </div>
        </div>

        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[#6B7280] mb-2 flex items-center gap-1.5">
            <Users className="h-3.5 w-3.5" />
            <span>
              {t('monitor.drawer.assignedGroups')} ({member.assigned_groups.length})
            </span>
          </h4>
          {member.assigned_groups.length === 0 ? (
            <p className="text-xs text-[#9CA3AF]">{t('monitor.membersTable.noGroupsAssigned')}</p>
          ) : (
            <ul className="space-y-1.5">
              {member.assigned_groups.map((wg) => (
                <li
                  key={wg.id}
                  className="flex items-center justify-between px-3 py-2 rounded-lg border border-[#E5E7EB] text-xs"
                >
                  <span className="font-medium text-[#1A1D24]">{wg.name}</span>
                  <span
                    className={clsx(
                      'px-2 py-0.5 rounded-full text-[11px] font-medium',
                      wg.agent_ready ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#FEF3C7] text-[#B45309]'
                    )}
                  >
                    {wg.agent_ready ? t('monitor.drawer.readyBadge') : t('monitor.drawer.pausedBadge')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-[#6B7280] mb-2">
            {t('monitor.drawer.recentLogs')}
          </h4>
          {loading ? (
            <p className="text-xs text-[#6B7280]">{t('monitor.drawer.loadingLogs')}</p>
          ) : logs.length === 0 ? (
            <p className="text-xs text-[#9CA3AF]">{t('monitor.drawer.noLogs')}</p>
          ) : (
            <ol className="space-y-2">
              {logs.map((entry) => (
                <li
                  key={entry.id}
                  data-testid={`state-log-row-${entry.id}`}
                  className="rounded-lg border border-[#E5E7EB] p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#1A1D24]">
                      {t(stateLabelKey(entry.state))}
                      {entry.reason_name && (
                        <span className="font-normal text-[#B45309]"> ({entry.reason_name})</span>
                      )}
                    </span>
                    <span className="text-[11px] text-[#6B7280] tabular-nums">
                      {formatDateTime(entry.started_at)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                    <span>{t('monitor.drawer.sourceLabel', { source: entry.source })}</span>
                    {entry.duration_sec !== null && (
                      <span className="tabular-nums">{formatDurationHms(entry.duration_sec)}</span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Modal>
  );
}
