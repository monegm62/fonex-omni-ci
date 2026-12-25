import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AlertTriangle, CheckCircle2, ClipboardCheck, ExternalLink, Scale } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  getAiApi,
  type EvaluationListItem,
  type EvaluationSummary,
} from '@/app/aiApi';
import type { WorkspaceMemberOption } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

type FilterTab = 'all' | 'pending_review' | 'released' | 'disputed';

const FILTER_SELECT_CLASS =
  'h-9 w-48 rounded-[8px] border border-[var(--omni-border-input)] bg-white px-2.5 text-xs text-[var(--omni-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25 focus:border-[var(--omni-primary)]';

export function EvaluationsListView() {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const currentUser = useAuthStore((s) => s.user);
  const isSupervisor = role === 'supervisor' || role === 'admin';
  const pushToast = useUiStore((s) => s.pushToast);
  const [params, setParams] = useSearchParams();
  const ai = isSupervisor && params.get('subject') === 'ai';
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const [tab, setTab] = useState<FilterTab>(isSupervisor ? 'pending_review' : 'released');
  const [agentFilter, setAgentFilter] = useState<string>('');
  const [members, setMembers] = useState<WorkspaceMemberOption[]>([]);
  const [items, setItems] = useState<EvaluationListItem[]>([]);
  const [summary, setSummary] = useState<EvaluationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  // E7/B0: resolve employee names from /workspace-members for Supervisors+; agents use their own profile.
  useEffect(() => {
    if (!isSupervisor) return undefined;
    let cancelled = false;
    useAuthStore
      .getState()
      .api.listWorkspaceMembers()
      .then((res) => {
        if (!cancelled) setMembers(res.members ?? []);
      })
      .catch(() => {
        // Fallback to user ID label when members endpoint is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [isSupervisor]);

  const memberNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const m of members) map.set(m.user_id, m.name || m.email);
    return map;
  }, [members]);

  const employeeName = (userId: number, isOwn?: boolean) => {
    if (isOwn || !isSupervisor || currentUser?.id === userId) {
      return (
        currentUser?.name ||
        currentUser?.email ||
        t('evaluations.employeeFallback', { id: userId })
      );
    }
    return memberNames.get(userId) ?? t('evaluations.employeeFallback', { id: userId });
  };

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);

    setNextBefore(null);

    const reqs: Promise<unknown>[] = [
      getAiApi()
        .listEvaluations(isSupervisor ? query() : {}, controller.signal)
        .then((res) => {
          setItems(res.items);
          setNextBefore(res.next_before_id ?? null);
        }),
    ];
    if (isSupervisor) {
      reqs.push(
        getAiApi()
          .evaluationSummary(controller.signal, ai ? 'ai' : undefined)
          .then((res) => setSummary(res))
      );
    }
    Promise.all(reqs)
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
    // `query` reads only what is listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSupervisor, tab, agentFilter, ai]);

  function query() {
    if (ai) {
      // AI Agent scores have no employee, so no dispute either.
      return { subject: 'ai' as const, status: tab === 'all' || tab === 'disputed' ? undefined : tab };
    }
    const agentId = agentFilter ? Number(agentFilter) : undefined;
    if (tab === 'disputed') return { disputed: true, agent_user_id: agentId };
    if (tab === 'all') return { agent_user_id: agentId };
    return { status: tab, agent_user_id: agentId };
  }

  async function loadMore(): Promise<void> {
    if (nextBefore === null) return;
    setLoadingMore(true);
    try {
      const res = await getAiApi().listEvaluations({ ...query(), before_id: nextBefore });
      setItems((prev) => [...prev, ...res.items]);
      setNextBefore(res.next_before_id ?? null);
    } catch {
      pushToast({ type: 'error', title: t('evaluations.loadError') });
    } finally {
      setLoadingMore(false);
    }
  }

  const tabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'pending_review', label: t('evaluations.tabs.pendingReview') },
    { id: 'released', label: t('evaluations.tabs.released') },
    { id: 'disputed', label: t('evaluations.tabs.disputed') },
    { id: 'all', label: t('evaluations.tabs.all') },
  ].filter((item) => !ai || item.id !== 'disputed') as Array<{ id: FilterTab; label: string }>;

  return (
    <div className="space-y-5" data-testid="evaluations-list-view">
      <OmniBreadcrumbCard items={[{ label: t('evaluations.title') }]} />

      {isSupervisor && (
        <div className="flex gap-2" role="tablist" aria-label={t('evaluations.title')}>
          {([false, true] as const).map((forAi) => (
            <OmniButton
              key={String(forAi)}
              role="tab"
              aria-selected={ai === forAi}
              variant={ai === forAi ? 'primary' : 'secondary'}
              data-testid={`evaluations-subject-${forAi ? 'ai' : 'agents'}`}
              onClick={() => {
                setItems([]);
                setSummary(null);
                setTab('pending_review');
                setParams(forAi ? { subject: 'ai' } : {});
              }}
            >
              {t(forAi ? 'aiQuality.aiAgents' : 'aiQuality.humanAgents')}
            </OmniButton>
          ))}
        </div>
      )}

      {isSupervisor && summary && (
        <OmniCard data-testid="evaluations-calibration-card">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('evaluations.calibration.title')}
              </h2>
              <InfoTip
                text={t('evaluations.calibration.info')}
                testId="evaluations-calibration-info"
              />
            </div>
            <OmniBadge tone={summary.calibrated ? 'success' : 'warning'}>
              {summary.calibrated
                ? t('evaluations.calibration.ready')
                : t('evaluations.calibration.inProgress')}
            </OmniBadge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-lg border border-[var(--omni-border)] p-3">
              <div className="text-xs text-[var(--omni-text-secondary)]">
                {t('evaluations.calibration.reviewedProgress')}
              </div>
              <div
                className="mt-1 text-lg font-semibold text-[var(--omni-text-primary)]"
                data-testid="calibration-reviewed-count"
              >
                {summary.human_reviewed_count} / {summary.required_reviewed_count}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--omni-border)] p-3">
              <div className="text-xs text-[var(--omni-text-secondary)]">
                {t('evaluations.calibration.agreement')}
              </div>
              <div
                className="mt-1 text-lg font-semibold text-[var(--omni-text-primary)]"
                data-testid="calibration-agreement-pct"
              >
                {summary.agreement_pct !== null ? `${summary.agreement_pct}%` : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--omni-border)] p-3">
              <div className="text-xs text-[var(--omni-text-secondary)]">
                {t('evaluations.calibration.averageScore')}
              </div>
              <div
                className="mt-1 text-lg font-semibold text-[var(--omni-text-primary)]"
                data-testid="calibration-average-score"
              >
                {summary.scores_hidden
                  ? t('evaluations.calibration.hiddenUntilCalibrated')
                  : summary.average_score !== null
                    ? `${summary.average_score}%`
                    : '—'}
              </div>
            </div>
          </div>

          {/* E12: show criterion & employee breakdown tables once calibrated */}
          {summary.calibrated && !summary.scores_hidden && (
            <div
              className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-5"
              data-testid="calibration-breakdown-tables"
            >
              <div className="overflow-x-auto rounded-lg border border-[var(--omni-border)]">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[var(--omni-text-secondary)]">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">
                        {t('evaluations.criteriaTitle')}
                      </th>
                      <th className="px-3 py-2 text-end font-medium">{t('evaluations.score')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.by_criterion.map((c) => (
                      <tr key={c.id}>
                        <td className="px-3 py-2 text-[var(--omni-text-primary)]">
                          {t(`evaluations.criteria.${c.id}`, c.id)}
                        </td>
                        <td className="px-3 py-2 text-end font-medium text-[var(--omni-text-primary)]">
                          {c.average_pct !== null ? `${c.average_pct}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[var(--omni-border)]">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[var(--omni-text-secondary)]">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">
                        {t('evaluations.employeeColumn')}
                      </th>
                      <th className="px-3 py-2 text-end font-medium">{t('evaluations.score')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.by_agent.map((a) => (
                      <tr key={a.agent_user_id}>
                        <td className="px-3 py-2 text-[var(--omni-text-primary)]">
                          {employeeName(a.agent_user_id)}
                        </td>
                        <td className="px-3 py-2 text-end font-medium text-[var(--omni-text-primary)]">
                          {a.average_score}% ({a.count})
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </OmniCard>
      )}

      <OmniCard>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {isSupervisor
                ? t('evaluations.listTitleSupervisor')
                : t('evaluations.listTitleAgent')}
            </h2>
          </div>

          {isSupervisor && (
            <div className="flex flex-wrap items-center gap-2">
              {!ai && (
              <select
                aria-label={t('evaluations.filterByEmployee')}
                data-testid="evaluations-agent-filter"
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className={FILTER_SELECT_CLASS}
              >
                <option value="">{t('evaluations.allEmployees')}</option>
                {members.map((m) => (
                  <option key={m.user_id} value={String(m.user_id)}>
                    {m.name || m.email}
                  </option>
                ))}
              </select>
              )}

              <div className="flex flex-wrap gap-2" role="tablist">
                {tabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    data-testid={`evaluations-tab-${item.id}`}
                    onClick={() => setTab(item.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                      tab === item.id
                        ? 'bg-[var(--omni-primary)] text-white'
                        : 'bg-slate-100 text-[var(--omni-text-secondary)] hover:bg-slate-200'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {loading ? (
          <p className="py-8 text-center text-sm text-[var(--omni-text-secondary)]">
            {t('app.loading')}
          </p>
        ) : error ? (
          <p className="py-8 text-center text-sm text-[var(--omni-danger)]" role="alert">
            {t('evaluations.loadError')}
          </p>
        ) : items.length === 0 ? (
          <p
            className="py-8 text-center text-sm text-[var(--omni-text-secondary)]"
            data-testid="evaluations-empty"
          >
            {t('evaluations.empty')}
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((item) => (
              <div
                key={item.id}
                data-testid={`evaluation-row-${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3 px-2 rounded-lg hover:bg-slate-50 transition-colors"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/service-desk/evaluations/${item.id}`}
                      data-testid={`evaluation-open-${item.id}`}
                      className="text-sm font-semibold text-[var(--omni-text-primary)] hover:text-[var(--omni-primary)] hover:underline"
                    >
                      {item.ai_agent_id
                        ? (item.ai_agent_name ?? t('aiQuality.aiAgent'))
                        : employeeName(item.agent_user_id, item.is_own)}
                    </Link>
                    <Link
                      to={`/service-desk/inbox?conversation=${item.conversation_id}`}
                      data-testid={`evaluation-conv-link-${item.id}`}
                      className="inline-flex items-center gap-1 text-xs text-[var(--omni-primary)] hover:underline"
                    >
                      #{item.display_id ?? item.conversation_id}
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Link>
                    <OmniBadge
                      tone={
                        item.status === 'released'
                          ? 'success'
                          : item.status === 'pending_review'
                            ? 'warning'
                            : 'neutral'
                      }
                    >
                      {t(`evaluations.status.${item.status}`)}
                    </OmniBadge>
                    {item.resolution && (
                      <OmniBadge tone={item.resolution === 'answered' ? 'success' : 'neutral'}>
                        {t(`aiQuality.resolution.${item.resolution}`)}
                      </OmniBadge>
                    )}
                    {item.has_pending_critical && (
                      <OmniBadge tone="danger">
                        <AlertTriangle className="h-3 w-3 inline me-1" aria-hidden="true" />
                        {t('evaluations.criticalPending')}
                      </OmniBadge>
                    )}
                    {item.dispute_status === 'open' && (
                      <OmniBadge tone="warning">{t('evaluations.disputeOpen')}</OmniBadge>
                    )}
                    {item.human_reviewed && (
                      <CheckCircle2
                        className="h-3.5 w-3.5 text-emerald-600"
                        aria-label={t('evaluations.reviewed')}
                      />
                    )}
                  </div>
                  <div className="text-xs text-[var(--omni-text-secondary)]">
                    {t('evaluations.rubricLabel', { version: item.rubric_version })}
                  </div>
                </div>

                <div className="text-end shrink-0">
                  <Link
                    to={`/service-desk/evaluations/${item.id}`}
                    className="text-sm font-bold text-[var(--omni-text-primary)] hover:text-[var(--omni-primary)]"
                  >
                    {item.blind_review
                      ? t('evaluations.blindScoreHidden')
                      : item.effective_score !== null
                        ? `${item.effective_score}%`
                        : t('evaluations.notEnoughInfo')}
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
        {!loading && !error && nextBefore !== null && (
          <div className="mt-3 text-center">
            <OmniButton
              variant="secondary"
              disabled={loadingMore}
              data-testid="evaluations-load-more"
              onClick={() => void loadMore()}
            >
              {t('aiQuality.loadMore')}
            </OmniButton>
          </div>
        )}
      </OmniCard>
    </div>
  );
}
