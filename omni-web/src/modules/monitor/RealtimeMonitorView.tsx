import { useEffect, useMemo, useRef, useState } from 'react';
import { MessagesSquare, ShieldAlert, UserCog, Users } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Modal } from '@/components/shared/Modal';
import { Tooltip } from '@/components/shared/Tooltip';
import type { MonitorInteractionRow, MonitorMemberRow, MonitorStatusKey } from '@/app/api';
import { useMonitorStore, type MonitorTab } from '@/stores/monitor.store';
import { useUiStore } from '@/stores/ui.store';
import { MonitorOverviewCards } from './MonitorOverviewCards';
import { MonitorWorkgroupsTab } from './MonitorWorkgroupsTab';
import { MonitorMembersTab } from './MonitorMembersTab';
import { MonitorInteractionsTab } from './MonitorInteractionsTab';
import { MemberDetailsDrawer } from './MemberDetailsDrawer';
import { MonitorTransferModal } from './MonitorTransferModal';
import { useMonitorSubscription } from './useMonitorSubscription';
import { formatDateTime } from '@/lib/dates';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';

function parseTabQuery(raw: string | null): MonitorTab {
  if (raw === 'members' || raw === 'interactions') return raw;
  return 'workgroups';
}

export function RealtimeMonitorView() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useTranslation();

  const initialTabRef = useRef<MonitorTab>(parseTabQuery(searchParams.get('tab')));
  useMonitorSubscription(initialTabRef.current);

  const activeTab = useMonitorStore((s) => s.activeTab);
  const overview = useMonitorStore((s) => s.overview);
  const overviewFailed = useMonitorStore((s) => s.failed.overview);
  const cadence = useMonitorStore((s) => s.cadence);
  const filteredByAssigned = useMonitorStore((s) => s.filteredByAssigned);
  const wsConnected = useMonitorStore((s) => s.wsConnected);
  const lastUpdatedAt = useMonitorStore((s) => s.lastUpdatedAt);
  const intStatus = useMonitorStore((s) => s.intStatus);
  const catalogWorkgroups = useMonitorStore((s) => s.catalogWorkgroups);
  const catalogMembers = useMonitorStore((s) => s.catalogMembers);

  const [drawerMember, setDrawerMember] = useState<MonitorMemberRow | null>(null);
  const [offlineTarget, setOfflineTarget] = useState<MonitorMemberRow | null>(null);
  const [resolveTarget, setResolveTarget] = useState<MonitorInteractionRow | null>(null);
  const [transferTarget, setTransferTarget] = useState<MonitorInteractionRow | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const sweeperSummaryLines = useMemo(() => {
    const sweepers = cadence?.sweepers || {};
    return Object.entries(sweepers)
      .filter(([, st]) => st.sample_count > 0)
      .map(([name, st]) =>
        t('monitor.cadenceSweeperLine', {
          name,
          samples: st.sample_count,
          min: st.min_gap_sec ?? 0,
          avg: st.avg_gap_sec ?? 0,
          max: st.max_gap_sec ?? 0,
        })
      );
  }, [cadence, t]);

  useEffect(() => {
    const currentTab = searchParams.get('tab');
    if (currentTab !== activeTab) {
      const next = new URLSearchParams(searchParams);
      next.set('tab', activeTab);
      setSearchParams(next, { replace: true });
    }
  }, [activeTab, searchParams, setSearchParams]);

  function selectTab(tab: MonitorTab): void {
    const store = useMonitorStore.getState();
    store.setActiveTab(tab);
    if (searchParams.get('tab') !== tab) {
      const next = new URLSearchParams(searchParams);
      next.set('tab', tab);
      setSearchParams(next, { replace: true });
    }
    void store.fetchActiveTab();
  }

  function handleOverviewSelect(status: MonitorStatusKey | ''): void {
    if (searchParams.get('tab') !== 'interactions') {
      const next = new URLSearchParams(searchParams);
      next.set('tab', 'interactions');
      setSearchParams(next, { replace: true });
    }
    void useMonitorStore.getState().openInteractionsWithFilter({ status });
  }

  async function confirmSetOffline(): Promise<void> {
    if (!offlineTarget) return;
    const target = offlineTarget;
    setActionBusy(true);
    try {
      await useMonitorStore.getState().setMemberOffline(target.user_id);
      useUiStore.getState().pushToast({
        type: 'success',
        title: t('monitor.modals.setOfflineSuccess', { name: target.name }),
      });
      setOfflineTarget(null);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('monitor.modals.setOfflineFailed') });
    } finally {
      setActionBusy(false);
    }
  }

  async function confirmResolve(): Promise<void> {
    if (!resolveTarget) return;
    const target = resolveTarget;
    setActionBusy(true);
    try {
      await useMonitorStore.getState().resolveInteraction(target.id);
      useUiStore.getState().pushToast({
        type: 'success',
        title: t('monitor.modals.resolveSuccess', { displayId: target.display_id }),
      });
      setResolveTarget(null);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('monitor.modals.resolveFailed') });
    } finally {
      setActionBusy(false);
    }
  }

  async function submitTransfer(payload: {
    target_type: 'agent' | 'workgroup';
    target_id: number;
    note: string;
  }): Promise<void> {
    if (!transferTarget) return;
    const target = transferTarget;
    setActionBusy(true);
    try {
      await useMonitorStore.getState().transferInteraction(target.id, payload);
      useUiStore.getState().pushToast({
        type: 'success',
        title: t('monitor.modals.transferSuccess', { displayId: target.display_id }),
      });
      setTransferTarget(null);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('monitor.modals.transferFailed') });
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <div data-testid="realtime-monitor-view" className="space-y-5">
      <OmniBreadcrumbCard
        items={[{ label: t('monitor.title') }]}
        badge={filteredByAssigned && (
            <span
              data-testid="monitor-restricted-badge"
              className="inline-flex items-center gap-1 rounded-full bg-[var(--omni-tint-strong)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--omni-primary)]"
            >
              <ShieldAlert className="h-3 w-3" />
              {t('monitor.restrictedScopeBadge')}
            </span>
          )}
        actions={
          <Tooltip
            tooltipTestId="monitor-live-tooltip"
            panelClassName="absolute end-0 top-[calc(100%+6px)] z-30 w-72 rounded-lg bg-[#1A1D24] text-white text-[11.5px] leading-relaxed p-3 shadow-lg space-y-1 pointer-events-none block"
            content={
              <>
                <div>
                  {t('monitor.lastUpdatedTooltip', {
                    time: formatDateTime(lastUpdatedAt),
                  })}
                </div>
                {cadence && (
                  <div className="text-white/80">
                    {t('monitor.cadenceQueueLabel', {
                      queue: cadence.sweeper_queue,
                      interval: cadence.cron_poll_interval_sec,
                    })}
                  </div>
                )}
                {sweeperSummaryLines.map((line) => (
                  <div key={line} className="text-white/75 text-[11px]">
                    {line}
                  </div>
                ))}
                {sweeperSummaryLines.length === 0 && (
                  <div className="text-white/65 text-[11px]">{t('monitor.cadenceNoRuns')}</div>
                )}
              </>
            }
          >
            <button
              type="button"
              data-testid="monitor-live-indicator"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4B5563] hover:text-[#1A1D24] cursor-pointer"
            >
              <span
                className={clsx(
                  'h-2 w-2 rounded-full',
                  wsConnected ? 'bg-[var(--omni-ready)] animate-pulse' : 'bg-[#F59E0B]'
                )}
              />
              <span>{wsConnected ? t('monitor.liveUpdated') : t('monitor.reconnecting')}</span>
            </button>
          </Tooltip>
        }
      />

      <section className="space-y-3">
        <h2 className="text-[15px] font-medium text-[#1A1D24]">{t('monitor.overview')}</h2>
        <MonitorOverviewCards
          overview={overview}
          failed={overviewFailed}
          activeStatus={activeTab === 'interactions' ? intStatus : ''}
          onSelectStatus={handleOverviewSelect}
        />
      </section>

      <div
        role="tablist"
        data-testid="monitor-tab-bar"
        className="flex flex-wrap items-center gap-2 pt-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'workgroups'}
          data-testid="monitor-tab-workgroups"
          className={clsx(
            'inline-flex items-center gap-2 px-4 py-2 rounded-[8px] text-[13.5px] font-medium transition-colors cursor-pointer',
            activeTab === 'workgroups'
              ? 'bg-[var(--omni-primary)] text-white shadow-2xs'
              : 'text-[#4B5563] hover:bg-white hover:text-[#1A1D24]'
          )}
          onClick={() => selectTab('workgroups')}
        >
          <Users className="h-4 w-4" />
          <span>{t('monitor.tabs.workgroups')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'members'}
          data-testid="monitor-tab-members"
          className={clsx(
            'inline-flex items-center gap-2 px-4 py-2 rounded-[8px] text-[13.5px] font-medium transition-colors cursor-pointer',
            activeTab === 'members'
              ? 'bg-[var(--omni-primary)] text-white shadow-2xs'
              : 'text-[#4B5563] hover:bg-white hover:text-[#1A1D24]'
          )}
          onClick={() => selectTab('members')}
        >
          <UserCog className="h-4 w-4" />
          <span>{t('monitor.tabs.members')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'interactions'}
          data-testid="monitor-tab-interactions"
          className={clsx(
            'inline-flex items-center gap-2 px-4 py-2 rounded-[8px] text-[13.5px] font-medium transition-colors cursor-pointer',
            activeTab === 'interactions'
              ? 'bg-[var(--omni-primary)] text-white shadow-2xs'
              : 'text-[#4B5563] hover:bg-white hover:text-[#1A1D24]'
          )}
          onClick={() => selectTab('interactions')}
        >
          <MessagesSquare className="h-4 w-4" />
          <span>{t('monitor.tabs.interactions')}</span>
        </button>
      </div>

      {activeTab === 'workgroups' && <MonitorWorkgroupsTab />}
      {activeTab === 'members' && (
        <MonitorMembersTab
          onOpenDetails={(member) => setDrawerMember(member)}
          onRequestSetOffline={(member) => setOfflineTarget(member)}
        />
      )}
      {activeTab === 'interactions' && (
        <MonitorInteractionsTab
          onRequestResolve={(row) => setResolveTarget(row)}
          onRequestTransfer={(row) => setTransferTarget(row)}
        />
      )}

      {drawerMember && (
        <MemberDetailsDrawer member={drawerMember} onClose={() => setDrawerMember(null)} />
      )}

      {offlineTarget && (
        <Modal
          open
          onClose={() => setOfflineTarget(null)}
          testId="set-offline-confirm-modal"
          ariaLabel={t('monitor.modals.setOfflineTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[#E5E7EB]">
            <h3 className="text-sm font-bold text-[#1A1D24]">
              {t('monitor.modals.setOfflineTitle')}
            </h3>
          </div>
          <div className="p-5 text-sm text-[#4B5563] leading-relaxed">
            {t('monitor.modals.setOfflineBody', { name: offlineTarget.name })}
          </div>
          <div className="px-5 py-3 bg-[#F9FAFB] border-t border-[#E5E7EB] flex justify-end gap-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium cursor-pointer"
              onClick={() => setOfflineTarget(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-set-offline"
              disabled={actionBusy}
              className="h-9 px-4 rounded-lg bg-[var(--omni-danger)] hover:opacity-90 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              onClick={() => void confirmSetOffline()}
            >
              {t('monitor.modals.setOfflineConfirm')}
            </button>
          </div>
        </Modal>
      )}

      {resolveTarget && (
        <Modal
          open
          onClose={() => setResolveTarget(null)}
          testId="monitor-resolve-confirm-modal"
          ariaLabel={t('monitor.modals.resolveTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-[#E5E7EB]">
            <h3 className="text-sm font-bold text-[#1A1D24]">
              {t('monitor.modals.resolveTitle')}
            </h3>
          </div>
          <div className="p-5 text-sm text-[#4B5563] leading-relaxed">
            {t('monitor.modals.resolveBody', {
              displayId: resolveTarget.display_id,
              customer: resolveTarget.contact?.name || `#${resolveTarget.display_id}`,
            })}
          </div>
          <div className="px-5 py-3 bg-[#F9FAFB] border-t border-[#E5E7EB] flex justify-end gap-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium cursor-pointer"
              onClick={() => setResolveTarget(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-monitor-resolve"
              disabled={actionBusy}
              className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
              onClick={() => void confirmResolve()}
            >
              {t('monitor.modals.resolveConfirm')}
            </button>
          </div>
        </Modal>
      )}

      {transferTarget && (
        <MonitorTransferModal
          workgroups={catalogWorkgroups}
          members={catalogMembers}
          displayId={transferTarget.display_id}
          onClose={() => setTransferTarget(null)}
          onSubmit={(payload) => void submitTransfer(payload)}
        />
      )}
    </div>
  );
}
