import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiAgent, type AiAnalytics } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { formatDateTime } from '@/modules/reports/components/reportFormat';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import { useAuthStore } from '@/stores/auth.store';
import { FIELD_CLASS, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { AiScoringCard } from './AiScoringCard';
import { workspaceDateRange } from './analyticsRange';
import { humanize } from './format';

/** `omni-ai/app/analytics.py::MAX_DAYS`. */
const MAX_RANGE_DAYS = 92;

function rangeDays(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
}

/** Latin digits in both languages, like the other screens; the rest follows the UI language. */
function numberLocale(language: string): string {
  return language === 'ar' ? 'ar-EG-u-nu-latn' : 'en';
}

/** One row of a single-series magnitude chart: the figures are text, the bar only compares them. */
function BarRow({ label, value, max, children }: { label: ReactNode; value: number; max: number; children: ReactNode }) {
  return (
    <li>
      <div className="flex items-center justify-between gap-4">
        {label}
        <span className="tabular-nums font-medium">{children}</span>
      </div>
      <div aria-hidden="true" className="mt-1 h-2">
        <div
          data-bar
          className="h-full rounded-e-[4px] bg-[var(--omni-primary)]"
          style={{ width: `${max > 0 ? Number(((value / max) * 100).toFixed(3)) : 0}%` }}
        />
      </div>
    </li>
  );
}

/**
 * `/agentic-ai/analytics` (supervisor+): handled/contained/handed-over, handover
 * reasons, unanswered questions and cost. Per-tool cost is never shown.
 */
export function AiAnalyticsView() {
  const { t, i18n } = useTranslation();
  const workspaceZone = useAuthStore((s) => s.activeWorkspace?.timezone);
  const fromId = useId();
  const toId = useId();
  const agentIdField = useId();

  // The zone the days are counted in: the workspace's, then the one the backend names.
  const [zone, setZone] = useState(resolveWorkspaceTimezone(workspaceZone));
  // Null until someone picks dates: the default range follows the zone.
  const [customRange, setCustomRange] = useState<{ from: string; to: string } | null>(null);
  const [agentFilter, setAgentFilter] = useState('');
  const [agents, setAgents] = useState<AiAgent[]>([]);
  const [data, setData] = useState<AiAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (workspaceZone) setZone(workspaceZone);
  }, [workspaceZone]);

  const defaultRange = useMemo(() => workspaceDateRange(zone), [zone]);
  const range = customRange ?? defaultRange;
  const invalidRange =
    !range.from ||
    !range.to ||
    rangeDays(range.from, range.to) < 1 ||
    rangeDays(range.from, range.to) > MAX_RANGE_DAYS;

  const numbers = useMemo(() => new Intl.NumberFormat(numberLocale(i18n.language)), [i18n.language]);
  const dollars = useMemo(
    () => new Intl.NumberFormat(numberLocale(i18n.language), { style: 'currency', currency: 'USD' }),
    [i18n.language]
  );
  /** omni-ai prices runs in US cents (`app/runtime/costs.py`). */
  const money = (cents: number): string => dollars.format(cents / 100);
  const count = (value: number): string => numbers.format(value);

  useEffect(() => {
    let cancelled = false;
    getAiApi()
      .listAgents()
      .then((res) => {
        if (!cancelled) setAgents(res.items);
      })
      .catch(() => {
        // The filter is optional; analytics still load without agent names.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (invalidRange) return undefined;
    const controller = new AbortController();
    // Numbers of the previous filter must not stand under the new one.
    setData(null);
    setLoading(true);
    setLoadFailed(false);
    getAiApi()
      .getAiAnalytics(range.from, range.to, agentFilter ? Number(agentFilter) : undefined, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res);
        setLoading(false);
        // The backend names the zone it counted in; the default days follow it.
        if (res.timezone && res.timezone !== zone) setZone(res.timezone);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setData(null);
        setLoadFailed(true);
        setLoading(false);
      });
    return () => controller.abort();
    // `zone` is read for the comparison only; a new zone reaches here through `range`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.from, range.to, agentFilter, invalidRange, reloadKey]);

  const reasonLabel = (code: string): string =>
    t(`agenticAi.analytics.handoverReasonCodes.${code}`, { defaultValue: humanize(code) });
  const kindLabel = (kind: string): string =>
    t(`agenticAi.analytics.unansweredKinds.${kind}`, { defaultValue: humanize(kind) });

  const cards = data
    ? [
        {
          testId: 'ai-analytics-handled',
          label: t('agenticAi.analytics.handled'),
          info: t('agenticAi.analytics.handledInfo'),
          value: data.conversations.handled,
        },
        {
          testId: 'ai-analytics-contained',
          label: t('agenticAi.analytics.contained'),
          info: t('agenticAi.analytics.containedInfo'),
          value: data.conversations.contained,
        },
        {
          testId: 'ai-analytics-handed-over',
          label: t('agenticAi.analytics.handedOver'),
          info: t('agenticAi.analytics.handedOverInfo'),
          value: data.conversations.handed_over,
        },
      ]
    : [];

  return (
    <div data-testid="ai-analytics-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('nav.agenticAi') }, { label: t('agenticAi.analytics.title') }]}
        badge={<InfoTip text={t('agenticAi.analytics.info')} />}
      />

      <OmniCard>
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor={fromId} className={LABEL_CLASS}>
              {t('agenticAi.analytics.from')}
            </label>
            <input
              id={fromId}
              type="date"
              value={range.from}
              data-testid="ai-analytics-from"
              onChange={(e) => setCustomRange({ ...range, from: e.target.value })}
              className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
            />
          </div>
          <div>
            <label htmlFor={toId} className={LABEL_CLASS}>
              {t('agenticAi.analytics.to')}
            </label>
            <input
              id={toId}
              type="date"
              value={range.to}
              data-testid="ai-analytics-to"
              onChange={(e) => setCustomRange({ ...range, to: e.target.value })}
              className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
            />
          </div>
          <div>
            <label htmlFor={agentIdField} className={LABEL_CLASS}>
              {t('agenticAi.analytics.agent')}
            </label>
            <select
              id={agentIdField}
              value={agentFilter}
              data-testid="ai-analytics-agent"
              onChange={(e) => setAgentFilter(e.target.value)}
              className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
            >
              <option value="">{t('agenticAi.analytics.allAgents')}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {invalidRange && (
          <p role="alert" data-testid="ai-analytics-invalid-range" className="mt-3 text-sm text-[var(--omni-danger-dark)]">
            {t('agenticAi.analytics.invalidRange')}
          </p>
        )}
      </OmniCard>

      {!invalidRange && (
        <AiScoringCard from={range.from} to={range.to} agentId={agentFilter ? Number(agentFilter) : undefined} />
      )}

      {invalidRange ? null : loading ? (
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : loadFailed ? (
        <OmniCard data-testid="ai-analytics-load-failed">
          <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
            {t('agenticAi.analytics.loadFailed')}
          </p>
          <OmniButton variant="secondary" className="mt-4" onClick={() => setReloadKey((k) => k + 1)}>
            {t('agenticAi.common.retry')}
          </OmniButton>
        </OmniCard>
      ) : data ? (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            {cards.map((card) => (
              <OmniCard key={card.testId} data-testid={card.testId}>
                <div className="flex items-center gap-1.5">
                  <h2 className="text-sm font-medium text-[var(--omni-text-secondary)]">{card.label}</h2>
                  <InfoTip text={card.info} />
                </div>
                <p className="mt-2 text-3xl font-semibold tabular-nums text-[var(--omni-text-primary)]">
                  {count(card.value)}
                </p>
              </OmniCard>
            ))}
          </div>

          <OmniCard data-testid="ai-analytics-handover-reasons">
            <div className="mb-4 flex items-center gap-1.5">
              <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.analytics.handoverReasons')}
              </h2>
              <InfoTip text={t('agenticAi.analytics.handoverReasonsInfo')} />
            </div>
            {data.handover_reasons.length === 0 ? (
              <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.analytics.empty')}</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {data.handover_reasons.map((reason) => (
                  <BarRow
                    key={reason.code}
                    label={<span>{reasonLabel(reason.code)}</span>}
                    value={reason.count}
                    max={Math.max(...data.handover_reasons.map((r) => r.count))}
                  >
                    {count(reason.count)}
                  </BarRow>
                ))}
              </ul>
            )}
          </OmniCard>

          <OmniCard data-testid="ai-analytics-unanswered">
            <div className="mb-4 flex items-center gap-1.5">
              <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.analytics.unanswered')}
              </h2>
              <InfoTip text={t('agenticAi.analytics.unansweredInfo')} />
              <span className="ms-auto text-sm text-[var(--omni-text-secondary)]">
                {t('agenticAi.analytics.unansweredTotal', { total: count(data.unanswered.total) })}
              </span>
            </div>
            {data.unanswered.items.length === 0 ? (
              <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.analytics.empty')}</p>
            ) : (
              <ul className="space-y-3 text-sm">
                {data.unanswered.items.map((item) => (
                  <li key={item.run_id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    {item.question ? (
                      <span dir="auto" className="font-medium text-[var(--omni-text-primary)]">
                        {item.question}
                      </span>
                    ) : (
                      <span className="italic text-[var(--omni-text-secondary)]">
                        {t('agenticAi.analytics.questionPurged')}
                      </span>
                    )}
                    <span className="text-[var(--omni-text-secondary)]">{kindLabel(item.kind)}</span>
                    {item.conversation_id != null && (
                      <Link
                        to={`/service-desk/inbox?conversation=${item.conversation_id}`}
                        className="text-[var(--omni-primary)] underline"
                      >
                        {t('agenticAi.analytics.conversationRef', { id: item.conversation_id })}
                      </Link>
                    )}
                    {item.at && (
                      <span className="text-[var(--omni-text-secondary)] tabular-nums">
                        {formatDateTime(item.at, data.timezone)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </OmniCard>

          <OmniCard>
            <div className="mb-4 flex items-center gap-1.5">
              <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
                {t('agenticAi.analytics.cost')}
              </h2>
              <InfoTip text={t('agenticAi.analytics.costInfo')} />
              <span data-testid="ai-analytics-total-cost" className="ms-auto text-sm font-medium tabular-nums">
                {t('agenticAi.analytics.totalCost')}: {money(data.cost.total_cents)}
              </span>
            </div>

            <h3 className="mb-2 text-sm font-semibold">{t('agenticAi.analytics.byAgent')}</h3>
            <ul data-testid="ai-analytics-cost-by-agent" className="mb-5 space-y-2 text-sm">
              {data.cost.by_agent.map((row) => (
                <BarRow
                  key={`agent-${row.agent_id ?? 'none'}`}
                  label={
                    <span dir="auto">
                      {row.agent_name ??
                        t(`agenticAi.analytics.${row.agent_id === null ? 'noAgent' : 'deletedAgent'}`)}
                    </span>
                  }
                  value={row.cost_cents}
                  max={Math.max(...data.cost.by_agent.map((r) => r.cost_cents))}
                >
                  {count(row.runs)} {t('agenticAi.analytics.runs')} · {money(row.cost_cents)}
                </BarRow>
              ))}
            </ul>

            <h3 className="mb-2 text-sm font-semibold">{t('agenticAi.analytics.byChannel')}</h3>
            <ul data-testid="ai-analytics-cost-by-channel" className="mb-5 space-y-2 text-sm">
              {data.cost.by_channel.map((row) => (
                <BarRow
                  key={row.inbox_id}
                  // The API names the inbox by id only.
                  label={<span>{t('agenticAi.analytics.channel', { id: row.inbox_id })}</span>}
                  value={row.cost_cents}
                  max={Math.max(...data.cost.by_channel.map((r) => r.cost_cents))}
                >
                  {count(row.runs)} {t('agenticAi.analytics.runs')} · {money(row.cost_cents)}
                </BarRow>
              ))}
            </ul>

            <div className="mb-2 flex items-center gap-1.5">
              <h3 className="text-sm font-semibold">{t('agenticAi.analytics.byTool')}</h3>
              <InfoTip text={t('agenticAi.analytics.byToolInfo')} />
            </div>
            <table data-testid="ai-analytics-tools" className="w-full text-sm">
              <thead>
                <tr className="text-start text-[var(--omni-text-secondary)]">
                  <th className="py-1 pe-4 text-start font-medium">{t('agenticAi.analytics.tool')}</th>
                  <th className="py-1 pe-4 text-start font-medium">{t('agenticAi.analytics.calls')}</th>
                  <th className="py-1 text-start font-medium">{t('agenticAi.analytics.failures')}</th>
                </tr>
              </thead>
              <tbody>
                {data.cost.by_tool.map((row) => (
                  <tr key={row.tool}>
                    <td dir="ltr" className="py-1 pe-4 text-start font-mono text-[13px]">
                      {row.tool}
                    </td>
                    <td className="py-1 pe-4 tabular-nums">{count(row.calls)}</td>
                    <td className="py-1 tabular-nums">{count(row.failures)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </OmniCard>
        </>
      ) : null}
    </div>
  );
}
