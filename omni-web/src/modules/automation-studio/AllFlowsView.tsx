import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link2, List, Search, ToggleLeft, type LucideIcon } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import type { AutomationCategory, AutomationFlow } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ActionsMenu, ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { CreateNewMenu } from './CreateNewMenu';
import { FLOW_CHANNELS, channelLabelKey, downloadJson, type FlowChannel } from './automationFormat';
import { ActivationSwitch, inputClass } from './automationUi';
import { formatDate } from '@/lib/dates';

interface Filters {
  status: 'active' | 'inactive' | '';
  categoryId: string;
  channel: FlowChannel | '';
  q: string;
}

const EMPTY_FILTERS: Filters = { status: '', categoryId: '', channel: '', q: '' };

/** A filter control with its leading icon. */
function FilterIcon({ icon: Icon, width, children }: { icon: LucideIcon; width: string; children: ReactNode }) {
  return (
    <div className={`relative ${width}`}>
      <Icon
        size={16}
        aria-hidden="true"
        className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)]"
      />
      {children}
    </div>
  );
}

export function AllFlowsView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialCategory = searchParams.get('category') ?? '';
  const [categories, setCategories] = useState<AutomationCategory[]>([]);
  const [flows, setFlows] = useState<AutomationFlow[]>([]);
  const [total, setTotal] = useState(0);
  const [perPage, setPerPage] = useState(20);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState<Filters>({ ...EMPTY_FILTERS, categoryId: initialCategory });
  const [applied, setApplied] = useState<Filters>({ ...EMPTY_FILTERS, categoryId: initialCategory });
  const isAdmin = hasRole(useAuthStore((s) => s.role), 'admin');
  const [busy, setBusy] = useState<number | null>(null);
  const latest = useRef(0);
  const [deleteTarget, setDeleteTarget] = useState<AutomationFlow | null>(null);

  const load = useCallback(async (filters: Filters, p: number) => {
    const request = ++latest.current;
    try {
      const res = await useAuthStore.getState().api.listAutomationFlows({
        status: filters.status || undefined,
        category_id: filters.categoryId ? Number(filters.categoryId) : undefined,
        type: filters.channel || undefined,
        q: filters.q.trim() || undefined,
        page: p,
      });
      if (request !== latest.current) return;
      setFlows(res.items);
      setTotal(res.total);
      setPerPage(res.per_page);
      setError(false);
    } catch {
      if (request === latest.current) setError(true);
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(applied, page);
  }, [load, applied, page]);

  useEffect(() => {
    void useAuthStore
      .getState()
      .api.listAutomationCategories()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, []);

  const categoryName = (id: number) => categories.find((c) => c.id === id)?.name ?? '—';
  const breadcrumbCategory = initialCategory
    ? categories.find((c) => String(c.id) === initialCategory)?.name
    : undefined;
  const hasFilters =
    applied.status !== '' || applied.channel !== '' || applied.q.trim() !== '' ||
    (applied.categoryId !== '' && applied.categoryId !== initialCategory);
  const totalPages = Math.max(1, Math.ceil(total / perPage));

  function applyFilters() {
    setPage(1);
    setApplied(draft);
  }

  function resetFilters() {
    const reset = { ...EMPTY_FILTERS, categoryId: initialCategory };
    setDraft(reset);
    setPage(1);
    setApplied(reset);
  }

  const setActive = (id: number, active: boolean) =>
    setFlows((prev) => prev.map((f) => (f.id === id ? { ...f, active } : f)));

  async function toggleActive(flow: AutomationFlow) {
    setBusy(flow.id);
    setActive(flow.id, !flow.active);
    try {
      await useAuthStore.getState().api.setAutomationFlowActivation(flow.id, !flow.active);
    } catch (err) {
      setActive(flow.id, flow.active);
      const key = err instanceof ApiError && err.status === 409 ? 'noPublishedVersion' : 'updateFlowError';
      useUiStore.getState().pushToast({ type: 'error', title: t(`automation.${key}`) });
    } finally {
      setBusy(null);
    }
  }

  async function exportFlow(flow: AutomationFlow) {
    try {
      const data = await useAuthStore.getState().api.exportAutomationFlow(flow.id);
      downloadJson(`${flow.name}.json`, data);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('automation.exportFlowError') });
    }
  }

  async function deleteFlow() {
    if (!deleteTarget) return;
    const pushToast = useUiStore.getState().pushToast;
    setBusy(deleteTarget.id);
    try {
      await useAuthStore.getState().api.deleteAutomationFlow(deleteTarget.id);
      pushToast({ type: 'success', title: t('automation.deletedSuccessfully') });
      // The last row of a later page: go back one.
      if (flows.length === 1 && page > 1) setPage(page - 1);
      else await load(applied, page);
    } catch (err) {
      const key = err instanceof ApiError && err.status === 409 ? 'runsWaiting' : 'deleteFlowError';
      pushToast({ type: 'error', title: t(`automation.${key}`) });
    } finally {
      setDeleteTarget(null);
      setBusy(null);
    }
  }

  return (
    <div data-testid="automation-all-flows">
      <OmniBreadcrumbCard
        items={[
          { label: t('automation.dashboard'), to: '/setup/automation' },
          { label: breadcrumbCategory ?? t('automation.all') },
        ]}
      />

      <div>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilterIcon icon={ToggleLeft} width="w-40">
            <select
              aria-label={t('automation.selectFlowStatus')}
              className={`${inputClass} ps-9`}
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value as Filters['status'] })}
            >
              <option value="">{t('automation.status')}</option>
              <option value="active">{t('automation.active')}</option>
              <option value="inactive">{t('automation.inactive')}</option>
            </select>
          </FilterIcon>
          <FilterIcon icon={List} width="w-48">
            <select
              aria-label={t('automation.selectCategory')}
              className={`${inputClass} ps-9`}
              value={draft.categoryId}
              onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
            >
              <option value="">{t('automation.selectCategory')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </FilterIcon>
          <FilterIcon icon={Link2} width="w-40">
            <select
              aria-label={t('automation.channel')}
              className={`${inputClass} ps-9`}
              value={draft.channel}
              onChange={(e) => setDraft({ ...draft, channel: e.target.value as Filters['channel'] })}
            >
              <option value="">{t('automation.channel')}</option>
              {FLOW_CHANNELS.map((c) => (
                <option key={c.value} value={c.value}>
                  {t(c.labelKey)}
                </option>
              ))}
            </select>
          </FilterIcon>
          <FilterIcon icon={Search} width="w-56">
            <input
              aria-label={t('automation.searchFlowNames')}
              className={`${inputClass} ps-9`}
              placeholder={t('automation.searchFlowNames')}
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </FilterIcon>
          <div className="ms-auto flex gap-2">
            <OmniButton variant="ghost" onClick={resetFilters}>
              {t('automation.reset')}
            </OmniButton>
            <OmniButton onClick={applyFilters}>{t('automation.apply')}</OmniButton>
          </div>
        </div>

        {loading ? (
          <p role="status">{t('automation.loading')}</p>
        ) : error ? (
          <div>
            <p className="mb-3 text-sm text-red-600">{t('automation.loadFlowsError')}</p>
            <OmniButton
              variant="secondary"
              onClick={() => {
                setLoading(true);
                void load(applied, page);
              }}
            >
              {t('automation.tryAgain')}
            </OmniButton>
          </div>
        ) : flows.length === 0 ? (
          hasFilters ? (
            <OmniEmptyState title={t('automation.noMatch')} subtitle={t('automation.adjustFilters')} />
          ) : (
            <OmniEmptyState
              title={t('automation.noFlowsYet')}
              subtitle={t('automation.noFlowsSubtitle')}
              action={isAdmin ? <CreateNewMenu onImported={() => void load(applied, page)} /> : undefined}
            />
          )
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-start">
                <thead>
                  <tr className="bg-[var(--omni-tint-strong)]">
                    <th className="p-3 text-start">{t('automation.flowName')}</th>
                    <th className="p-3 text-start">{t('automation.category')}</th>
                    <th className="p-3 text-start">{t('automation.channel')}</th>
                    <th className="p-3 text-start">{t('automation.version')}</th>
                    <th className="p-3 text-start">{t('automation.created')}</th>
                    <th className="p-3 text-start">{t('automation.status')}</th>
                    <th className="p-3 text-start">{t('automation.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {flows.map((flow) => (
                    <tr key={flow.id} className="border-t">
                      <td className="p-3">
                        <button
                          dir="auto"
                          type="button"
                          className="cursor-pointer font-medium text-[var(--omni-primary)] hover:underline"
                          onClick={() => navigate(`/setup/automation/flows/${flow.id}`)}
                        >
                          {flow.name}
                        </button>
                      </td>
                      <td className="p-3">{categoryName(flow.category_id)}</td>
                      <td className="p-3">
                        <OmniBadge tone="info">{t(channelLabelKey(flow.type))}</OmniBadge>
                      </td>
                      <td className="p-3">{flow.version_label}</td>
                      <td className="p-3">{formatDate(flow.created_at)}</td>
                      <td className="p-3">
                        <span className="flex items-center gap-2">
                          {isAdmin && (
                            <ActivationSwitch
                              checked={flow.active}
                              disabled={busy === flow.id}
                              label={`${t('automation.activation')} ${flow.name}`}
                              onToggle={() => void toggleActive(flow)}
                            />
                          )}
                          <span className="text-sm">
                            {flow.active ? t('automation.active') : t('automation.inactive')}
                          </span>
                        </span>
                      </td>
                      <td className="p-3">
                        <ActionsMenu
                          label={`${t('common.moreActions')} ${flow.name}`}
                          items={[
                            {
                              id: 'details',
                              label: t('automation.flowDetails'),
                              onSelect: () => navigate(`/setup/automation/flows/${flow.id}`),
                            },
                            {
                              id: 'canvas',
                              label: t('flowEditor.goToCanvas'),
                              onSelect: () => navigate(`/setup/automation/flows/${flow.id}/canvas`),
                            },
                            ...(isAdmin
                              ? [
                                  { id: 'export', label: t('automation.export'), onSelect: () => void exportFlow(flow) },
                                  {
                                    id: 'delete',
                                    label: t('automation.deleteFlow'),
                                    danger: true,
                                    onSelect: () => setDeleteTarget(flow),
                                  },
                                ]
                              : []),
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {total > perPage && (
              <div className="mt-4 flex items-center gap-2">
                <OmniButton
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage(page - 1)}
                >
                  {t('automation.previous')}
                </OmniButton>
                <span className="text-sm text-[var(--omni-text-secondary)]">
                  {t('automation.pageSummary', { page, totalPages, total })}
                </span>
                <OmniButton
                  variant="secondary"
                  disabled={page >= totalPages}
                  onClick={() => setPage(page + 1)}
                >
                  {t('automation.next')}
                </OmniButton>
              </div>
            )}
          </>
        )}
      </div>

      {deleteTarget && (
        <ConfirmDialog
          title={t('automation.deleteFlow')}
          confirmLabel={t('automation.delete')}
          busy={busy !== null}
          onConfirm={() => void deleteFlow()}
          onCancel={() => setDeleteTarget(null)}
        >
          <p>{t('automation.deleteFlowConfirm', { name: deleteTarget.name })}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
