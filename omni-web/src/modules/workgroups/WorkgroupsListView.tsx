import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ArrowUpDown,
  ArrowUpRight,
  ChevronsUp,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { Tooltip } from '@/components/shared/Tooltip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ApiError, type RoutingRuleItem, type WorkgroupSummary } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';


/** Waiting-conversation count of a refused delete (422), or null. */
function queuedConversationsCount(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  const body = error.body as { error?: string; queued_count?: unknown } | undefined;
  if (body?.error !== 'workgroup_has_queued_conversations') return null;
  return typeof body.queued_count === 'number' ? body.queued_count : 0;
}

export function WorkgroupsListView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [workgroups, setWorkgroups] = useState<WorkgroupSummary[]>([]);
  const [filteredByAssigned, setFilteredByAssigned] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [sortBy, setSortBy] = useState<'priority' | 'members'>('priority');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [deleteTarget, setDeleteTarget] = useState<WorkgroupSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [routingModalOpen, setRoutingModalOpen] = useState(false);
  const [routingRules, setRoutingRules] = useState<RoutingRuleItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function loadWorkgroups(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.listWorkgroups({
          sort: 'priority',
          dir: 'asc',
        });
        if (cancelled) return;
        setWorkgroups(res.workgroups);
        setFilteredByAssigned(res.filtered_by_assigned);
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('workgroups.saveFailedToast') });
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadWorkgroups();
    return () => {
      cancelled = true;
    };
  }, [pushToast, t]);

  const visibleWorkgroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = workgroups.filter((wg) => {
      const matchName = !q || wg.name.toLowerCase().includes(q);
      const matchPriority = !priorityFilter || wg.priority === Number(priorityFilter);
      return matchName && matchPriority;
    });

    const dir = sortDir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortBy === 'members') {
        return dir * (a.members_count - b.members_count) || a.name.localeCompare(b.name);
      }
      return dir * (a.priority - b.priority) || a.name.localeCompare(b.name);
    });
  }, [workgroups, searchQuery, priorityFilter, sortBy, sortDir]);

  function toggleSort(column: 'priority' | 'members'): void {
    if (sortBy === column) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir('asc');
    }
  }

  async function openRoutingRules(): Promise<void> {
    setRoutingModalOpen(true);
    try {
      const res = await useAuthStore.getState().api.listRoutingRules();
      setRoutingRules(res.rules);
    } catch {
      setRoutingRules([]);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await useAuthStore.getState().api.deleteWorkgroup(deleteTarget.id);
      const deletedId = deleteTarget.id;
      setWorkgroups((prev) => prev.filter((g) => g.id !== deletedId));
      pushToast({ type: 'success', title: t('workgroups.deletedToast') });
      setDeleteTarget(null);
    } catch (err) {
      const queuedCount = queuedConversationsCount(err);
      if (queuedCount !== null) {
        pushToast({
          type: 'error',
          title: t('workgroups.deleteBlockedQueuedToast', { count: queuedCount }),
        });
        setDeleteTarget(null);
        return;
      }
      pushToast({ type: 'error', title: t('workgroups.saveFailedToast') });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5" data-testid="workgroups-page">
      {/* Top Breadcrumb Header matching [05] */}
      <OmniBreadcrumbCard
        items={[{ label: t('workgroups.title') }]}
        actions={
          <>
            <OmniButton
              variant="secondary"
              data-testid="routing-flows-btn"
              onClick={() => void openRoutingRules()}
            >
              <ArrowUpRight className="h-4 w-4" />
              <span>{t('workgroups.routingFlows')}</span>
            </OmniButton>
            <OmniButton
              variant="primary"
              data-testid="create-workgroup-btn"
              onClick={() => void navigate('/supervisor/workgroups/new')}
            >
              <Plus className="h-4 w-4" />
              <span>{t('workgroups.createNew')}</span>
            </OmniButton>
          </>
        }
      />

      {filteredByAssigned && (
        <div
          data-testid="workgroups-filtered-banner"
          className="rounded-[10px] border border-sky-200 bg-[var(--omni-badge-info-bg)] px-4 py-2.5 text-xs font-medium text-[var(--omni-primary)]"
        >
          {t('workgroups.filteredByAssignedNotice')}
        </div>
      )}

      {/* Toolbar Row matching [05] */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-[16px] font-bold text-[var(--omni-text-primary)]">
            {t('workgroups.currentGroups')}
          </h2>
          <span
            data-testid="workgroups-count"
            className="text-[15px] font-medium text-[var(--omni-text-secondary)]"
          >
            {visibleWorkgroups.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-[var(--omni-text-secondary)]">
            {t('workgroups.filterBy')}
          </span>

          <div className="relative inline-flex items-center rounded-[8px] border border-[var(--omni-border)] bg-white h-10 overflow-hidden">
            <span className="px-2.5 text-[var(--omni-text-muted)] border-e border-[var(--omni-border)]">
              <ChevronsUp className="h-4 w-4" />
            </span>
            <select
              value={priorityFilter}
              data-testid="workgroups-priority-filter"
              className="h-full bg-white ps-3 pe-8 text-sm text-[var(--omni-text-primary)] focus:outline-none cursor-pointer"
              onChange={(e) => setPriorityFilter(e.target.value)}
            >
              <option value="">{t('workgroups.priorityAll')}</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                <option key={n} value={String(n)}>
                  {t('workgroups.priorityLevel', { n })}
                </option>
              ))}
            </select>
          </div>

          <div className="relative w-64">
            <Search className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              value={searchQuery}
              data-testid="workgroups-search"
              type="text"
              placeholder={t('workgroups.searchPlaceholder')}
              className="w-full h-10 ps-9 pe-3 rounded-[8px] border border-[var(--omni-border)] bg-white text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Workgroups Table matching [05] */}
      {!loading && visibleWorkgroups.length === 0 ? (
        <div className="rounded-[12px] bg-white border border-[var(--omni-border)] p-8">
          <OmniEmptyState
            title={t('workgroups.emptyTitle')}
            subtitle={t('workgroups.emptySubtitle')}
            action={
              <OmniButton
                variant="primary"
                onClick={() => void navigate('/supervisor/workgroups/new')}
              >
                <Plus className="h-4 w-4" />
                <span>{t('workgroups.createNew')}</span>
              </OmniButton>
            }
          />
        </div>
      ) : (
        <div className="rounded-[12px] bg-white border border-[var(--omni-border)] overflow-hidden shadow-xs">
          <table className="w-full text-sm border-collapse" data-testid="workgroups-table">
            <thead>
              <tr className="bg-[var(--omni-table-header)] text-[var(--omni-text-primary)] text-[13.5px] font-semibold">
                <th className="text-start py-3.5 px-5 w-[42%]">{t('workgroups.colName')}</th>
                <th className="text-center py-3.5 px-4 w-[20%]">
                  <span className="inline-flex items-center justify-center gap-1.5">
                    <Tooltip content={t('workgroups.priorityTooltip')} />
                    <button
                      type="button"
                      data-testid="sort-priority-btn"
                      className="inline-flex items-center justify-center gap-1.5 font-semibold hover:text-[var(--omni-primary)] cursor-pointer"
                      title={t('workgroups.priorityTooltip')}
                      onClick={() => toggleSort('priority')}
                    >
                      <span>{t('workgroups.colPriority')}</span>
                      <ArrowUpDown className="h-3.5 w-3.5 text-[var(--omni-text-secondary)]" />
                    </button>
                  </span>
                </th>
                <th className="text-center py-3.5 px-4 w-[18%]">
                  <button
                    type="button"
                    data-testid="sort-members-btn"
                    className="inline-flex items-center justify-center gap-1.5 font-semibold hover:text-[var(--omni-primary)] cursor-pointer"
                    onClick={() => toggleSort('members')}
                  >
                    <span>{t('workgroups.colMembers')}</span>
                    <ArrowUpDown className="h-3.5 w-3.5 text-[var(--omni-text-secondary)]" />
                  </button>
                </th>
                <th className="text-center py-3.5 px-4 w-[20%]">{t('workgroups.colActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--omni-border)]">
              {visibleWorkgroups.map((wg) => (
                <tr
                  key={wg.id}
                  data-testid={`workgroup-row-${wg.id}`}
                  className="hover:bg-[#F9FAFB] transition-colors"
                >
                  <td className="py-4 px-5">
                    <div className="flex items-center gap-3">
                      <Users className="h-4 w-4 text-[var(--omni-primary)] shrink-0" />
                      <span className="font-medium text-[var(--omni-text-primary)]">
                        {wg.name}
                      </span>
                    </div>
                  </td>
                  <td
                    className="py-4 px-4 text-center font-medium text-[var(--omni-text-primary)]"
                    data-testid="wg-priority-cell"
                  >
                    {wg.priority}
                  </td>
                  <td
                    className="py-4 px-4 text-center font-medium text-[var(--omni-text-primary)]"
                    data-testid="wg-members-cell"
                  >
                    {wg.members_count}
                  </td>
                  <td className="py-4 px-4">
                    <div className="flex items-center justify-center gap-4">
                      <button
                        type="button"
                        data-testid={`edit-workgroup-${wg.id}`}
                        className="text-[var(--omni-primary)] hover:opacity-75 cursor-pointer"
                        aria-label={t('workgroups.editTitle')}
                        onClick={() => void navigate(`/supervisor/workgroups/${wg.id}/edit`)}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        data-testid={`delete-workgroup-${wg.id}`}
                        className="text-[var(--omni-danger)] hover:opacity-75 cursor-pointer"
                        aria-label={t('workgroups.deleteAction')}
                        onClick={() => setDeleteTarget(wg)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        testId="delete-workgroup-modal"
        ariaLabel={t('workgroups.deleteConfirmTitle')}
        panelClassName="w-full max-w-md rounded-[12px] bg-white p-6 shadow-xl border border-[var(--omni-border)] space-y-4"
      >
        {deleteTarget && (
          <>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[var(--omni-text-primary)]">
                {t('workgroups.deleteConfirmTitle')}
              </h3>
              <button
                type="button"
                className="text-[var(--omni-text-muted)] cursor-pointer"
                onClick={() => setDeleteTarget(null)}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-sm text-[var(--omni-text-secondary)]">
              {t('workgroups.deleteConfirmBody', { name: deleteTarget.name })}
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <OmniButton variant="secondary" onClick={() => setDeleteTarget(null)}>
                {t('app.cancel')}
              </OmniButton>
              <OmniButton
                variant="danger"
                data-testid="confirm-delete-workgroup-btn"
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {t('workgroups.deleteAction')}
              </OmniButton>
            </div>
          </>
        )}
      </Modal>

      {/* Routing Rules Quick Modal */}
      <Modal
        open={routingModalOpen}
        onClose={() => setRoutingModalOpen(false)}
        testId="routing-rules-modal"
        ariaLabel={t('workgroups.routingRulesModalTitle')}
        panelClassName="w-full max-w-lg rounded-[12px] bg-white p-6 shadow-xl border border-[var(--omni-border)] space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-[var(--omni-text-primary)]">
            {t('workgroups.routingRulesModalTitle')}
          </h3>
          <button
            type="button"
            className="text-[var(--omni-text-muted)] cursor-pointer"
            onClick={() => setRoutingModalOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {routingRules.length === 0 ? (
          <div className="text-sm text-[var(--omni-text-secondary)] py-4">
            {t('workgroups.routingRulesEmpty')}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--omni-border)] max-h-72 overflow-y-auto">
            {routingRules.map((rule) => (
              <li
                key={rule.id}
                className="py-3 flex items-center justify-between gap-3 text-sm"
              >
                <div>
                  <p className="font-medium text-[var(--omni-text-primary)]">{rule.name}</p>
                  <p className="text-xs text-[var(--omni-text-secondary)]">
                    {rule.inbox_name || `#${rule.inbox_id}`} → {rule.workgroup_name}
                  </p>
                </div>
                <span className="rounded-full bg-[var(--omni-badge-teal-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--omni-primary)]">
                  P{rule.effective_priority ?? rule.priority_override ?? 5}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end pt-2">
          <OmniButton variant="secondary" onClick={() => setRoutingModalOpen(false)}>
            {t('app.close')}
          </OmniButton>
        </div>
      </Modal>
    </div>
  );
}
