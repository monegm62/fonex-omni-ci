import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ListFilter, RefreshCw, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationFlow, FlowRun, FlowRunFilters, FlowRunStatus } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useAuthStore } from '@/stores/auth.store';
import { inputClass } from '../automationUi';
import { InspectDrawer } from './InspectDrawer';
import { RUN_STATUSES, errorLabel, formatDuration, platformLabel } from './runFormat';
import { formatDateTime, fromDateField } from '@/lib/dates';

const EMPTY = { q: '', flowId: '', status: '' as FlowRunStatus | '', failed: false, from: '', to: '' };

/** Midnight of a chosen day, `days` later, on the clocks of the company: those of the list below. */
function instant(date: string, days = 0): string | undefined {
  if (!date) return undefined;
  const day = new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  return fromDateField(day) ?? undefined;
}

function toQuery(f: typeof EMPTY): FlowRunFilters {
  const query: FlowRunFilters = {
    q: f.q.trim() || undefined,
    flow_id: f.flowId ? Number(f.flowId) : undefined,
    status: f.failed ? undefined : f.status || undefined,
    failed: f.failed || undefined,
    from: instant(f.from),
    to: instant(f.to, 1),
  };
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
}

export function FlowsAuditView() {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(EMPTY);
  const [query, setQuery] = useState<FlowRunFilters>({});
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ items: FlowRun[]; total: number; per_page: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [flows, setFlows] = useState<AutomationFlow[] | null>(null);
  const [inspected, setInspected] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const res = await useAuthStore.getState().api.listFlowRuns({ ...query, page });
      if (request !== latest.current) return;
      setResult(res);
      setFailed(false);
    } catch {
      if (request === latest.current) setFailed(true);
    }
  }, [query, page]);

  useEffect(() => {
    void load();
  }, [load]);

  function openFilters() {
    setShowFilters((open) => !open);
    if (flows) return;
    void useAuthStore
      .getState()
      .api.listAllAutomationFlows()
      .then(setFlows)
      .catch(() => undefined);
  }

  function apply(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setQuery(toQuery(draft));
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.per_page)) : 1;
  const columns = ['flowName', 'flowId', 'conversationId', 'platform', 'executedSteps', 'duration', 'errors', 'timestamp'];

  return (
    <div data-testid="flows-audit">
      <OmniBreadcrumbCard
        items={[{ label: t('automation.dashboard'), to: '/setup/automation' }, { label: t('observe.auditTitle') }]}
      />

      <form onSubmit={apply}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative w-64">
            <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)]" />
            <input
              type="search"
              dir="auto"
              aria-label={t('observe.search')}
              placeholder={t('observe.search')}
              maxLength={120}
              className={`${inputClass} ps-9`}
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
            />
          </div>
          <OmniButton type="submit">{t('automation.apply')}</OmniButton>
          <div className="ms-auto flex gap-2">
            <OmniButton type="button" variant="secondary" aria-expanded={showFilters} onClick={openFilters}>
              <ListFilter size={16} aria-hidden="true" />
              {t('observe.filter')}
            </OmniButton>
            <OmniButton type="button" onClick={() => void load()}>
              <RefreshCw size={16} aria-hidden="true" />
              {t('observe.refresh')}
            </OmniButton>
          </div>
        </div>

        {showFilters && (
          <div className="omni-card mb-4 flex flex-wrap items-end gap-4 p-4">
            {(['from', 'to'] as const).map((key) => (
              <label key={key} className="flex flex-col gap-1 text-sm font-medium">
                {t(`observe.${key}`)}
                <input type="date" className={`${inputClass} w-44`} value={draft[key]} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
              </label>
            ))}
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t('observe.flowName')}
              <select className={`${inputClass} w-56`} value={draft.flowId} onChange={(e) => setDraft({ ...draft, flowId: e.target.value })}>
                <option value="">{t('automation.all')}</option>
                {flows?.map((flow) => (
                  <option key={flow.id} value={flow.id}>
                    {flow.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              {t('automation.selectFlowStatus')}
              <select
                className={`${inputClass} w-44`}
                disabled={draft.failed}
                value={draft.failed ? '' : draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value as FlowRunStatus | '' })}
              >
                <option value="">{t('automation.all')}</option>
                {RUN_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {t(`observe.status.${status}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex h-10 cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={draft.failed} onChange={(e) => setDraft({ ...draft, failed: e.target.checked })} />
              {t('observe.failedOnly')}
            </label>
          </div>
        )}
      </form>

      {failed ? (
        <div role="alert">
          <p className="mb-3 text-sm text-red-600">{t('observe.loadError')}</p>
          <OmniButton variant="secondary" onClick={() => void load()}>
            {t('automation.tryAgain')}
          </OmniButton>
        </div>
      ) : !result ? (
        <p role="status">{t('automation.loading')}</p>
      ) : result.items.length === 0 ? (
        <OmniEmptyState title={t('observe.empty')} subtitle={Object.keys(query).length ? undefined : t('observe.emptyHint')} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[var(--omni-tint-strong)]">
                  {columns.map((column) => (
                    <th key={column} scope="col" className="p-3 text-start">
                      {t(`observe.${column}`)}
                    </th>
                  ))}
                  <th scope="col" className="p-3">
                    <span className="sr-only">{t('automation.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((run) => (
                  <tr key={run.id} className="border-t">
                    <td className="p-3 font-medium">
                      <bdi>{run.flow_name}</bdi>
                    </td>
                    <td className="p-3 tabular-nums">{run.flow_id}</td>
                    <td className="p-3 tabular-nums">{run.conversation_id ?? '—'}</td>
                    <td className="p-3">{platformLabel(run.platform, t)}</td>
                    <td className="p-3 tabular-nums">{run.executed_steps}</td>
                    <td className="p-3 tabular-nums">{formatDuration(run.duration_ms, t)}</td>
                    <td className="p-3">
                      {run.error_type ? <span className="text-[var(--omni-danger-dark)]">{errorLabel(run.error_type, t)}</span> : '—'}
                    </td>
                    <td className="whitespace-nowrap p-3">
                      <bdi>{formatDateTime(run.started_at)}</bdi>
                    </td>
                    <td className="whitespace-nowrap p-3 text-end">
                      <OmniButton variant="ghost" aria-label={`${t('observe.inspect')} ${run.flow_name}`} onClick={() => setInspected(run.id)}>
                        {t('observe.inspect')}
                      </OmniButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="mt-4 flex items-center gap-2">
              <OmniButton variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t('automation.previous')}
              </OmniButton>
              <span className="text-sm text-[var(--omni-text-secondary)]">
                {t('automation.pageSummary', { page, totalPages, total: result.total })}
              </span>
              <OmniButton variant="secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
                {t('automation.next')}
              </OmniButton>
            </div>
          )}
        </>
      )}
      {inspected && <InspectDrawer runId={inspected} onClose={() => setInspected(null)} />}
    </div>
  );
}
