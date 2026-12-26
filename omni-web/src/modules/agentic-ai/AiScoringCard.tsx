import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiQualitySettings, type AiScoreStats } from '@/app/aiApi';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { FIELD_CLASS, InfoTip, LABEL_CLASS, SwitchField } from './AgenticAiParts';

const INPUT = `${FIELD_CLASS} h-11 w-32 border-[var(--omni-border-input)]`;

/**
 * AI Analytics: how the AI Agents' conversations were scored, and (admin) the sampling.
 * "Got the answer" and "stopped writing" are two numbers: silence is never a success.
 */
export function AiScoringCard({ from, to, agentId }: { from: string; to: string; agentId?: number }) {
  const { t } = useTranslation();
  const isAdmin = useAuthStore((s) => s.role) === 'admin';
  const pushToast = useUiStore((s) => s.pushToast);
  const percentId = useId();
  const maxId = useId();
  const [stats, setStats] = useState<AiScoreStats | null>(null);
  const [failed, setFailed] = useState(false);
  const [settings, setSettings] = useState<AiQualitySettings | null>(null);
  const [percent, setPercent] = useState('');
  const [dailyMax, setDailyMax] = useState('');
  const [saving, setSaving] = useState(false);

  const apply = (next: AiQualitySettings) => {
    setSettings(next);
    setPercent(String(next.sample_percent));
    setDailyMax(String(next.daily_max));
  };

  useEffect(() => {
    if (!isAdmin) return undefined;
    const controller = new AbortController();
    getAiApi()
      .getAiQualitySettings(controller.signal)
      .then((res) => {
        if (typeof res.sample_percent === 'number') apply(res);
      })
      .catch(() => {
        // The figures below still load; without the settings there is nothing to change.
      });
    return () => controller.abort();
  }, [isAdmin]);

  useEffect(() => {
    const controller = new AbortController();
    setStats(null);
    setFailed(false);
    getAiApi()
      .getAiScoreStats(from, to, agentId, controller.signal)
      .then((res) => {
        if (Array.isArray(res.by_agent)) setStats(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [from, to, agentId]);

  async function save(input: Partial<AiQualitySettings>): Promise<void> {
    setSaving(true);
    try {
      apply(await getAiApi().updateAiQualitySettings(input));
      pushToast({ type: 'success', title: t('aiQuality.saved') });
    } catch {
      pushToast({ type: 'error', title: t('aiQuality.saveFailed') });
    } finally {
      setSaving(false);
    }
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    void save({ sample_percent: Number(percent), daily_max: Number(dailyMax) });
  }

  if (!settings && !stats && !failed) return null;
  const score = (value: number | null) => (value === null ? '—' : `${value}%`);
  const figures = stats
    ? [
        { id: 'scored', label: t('aiQuality.scored'), value: String(stats.scored) },
        { id: 'answered', label: t('aiQuality.resolution.answered'), value: String(stats.answered) },
        { id: 'no-answer', label: t('aiQuality.resolution.no_answer'), value: String(stats.no_answer) },
        { id: 'handed-over', label: t('aiQuality.resolution.handed_over'), value: String(stats.handed_over) },
        {
          id: 'score',
          label: t('evaluations.score'),
          value: stats.calibrated ? score(stats.average_score) : t('evaluations.calibration.hiddenUntilCalibrated'),
        },
      ]
    : [];

  return (
    <OmniCard data-testid="ai-scoring-card">
      <div className="mb-4 flex items-center gap-1.5">
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('evaluations.title')}</h2>
        <InfoTip text={t('aiQuality.info')} />
        <Link
          to="/service-desk/evaluations?subject=ai"
          className="ms-auto text-sm text-[var(--omni-primary)] underline"
        >
          {t('aiQuality.review')}
        </Link>
      </div>

      {settings && (
        <form onSubmit={submit} className="mb-5 flex flex-wrap items-end gap-4">
          <SwitchField
            label={t('aiQuality.enabled')}
            info={t('aiQuality.enabledInfo')}
            testId="ai-scoring-enabled"
            checked={settings.scoring_enabled}
            disabled={saving}
            onChange={(next) => void save({ scoring_enabled: next })}
          />
          <div>
            <label htmlFor={percentId} className={LABEL_CLASS}>
              {t('aiQuality.samplePercent')}
            </label>
            <input
              id={percentId}
              type="number"
              min={1}
              max={100}
              required
              value={percent}
              data-testid="ai-scoring-percent"
              onChange={(e) => setPercent(e.target.value)}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor={maxId} className={LABEL_CLASS}>
              {t('aiQuality.dailyMax')}
            </label>
            <input
              id={maxId}
              type="number"
              min={1}
              max={2000}
              required
              value={dailyMax}
              data-testid="ai-scoring-max"
              onChange={(e) => setDailyMax(e.target.value)}
              className={INPUT}
            />
          </div>
          <OmniButton type="submit" variant="secondary" disabled={saving} data-testid="ai-scoring-save">
            {t('aiQuality.save')}
          </OmniButton>
        </form>
      )}

      {failed && (
        <p data-testid="ai-scoring-load-failed" className="text-sm text-[var(--omni-danger-dark)]">
          {t('evaluations.loadError')}
        </p>
      )}

      {stats && (
        <>
          <dl className="grid gap-3 sm:grid-cols-5">
            {figures.map((figure) => (
              <div key={figure.id} className="rounded-lg border border-[var(--omni-border)] p-3">
                <dt className="text-xs text-[var(--omni-text-secondary)]">{figure.label}</dt>
                <dd data-testid={`ai-scoring-${figure.id}`} className="mt-1 text-lg font-semibold tabular-nums">
                  {figure.value}
                </dd>
              </div>
            ))}
          </dl>
          {(['agent', 'day'] as const).map((kind) => {
            const rows =
              kind === 'agent'
                ? stats.by_agent.map((a) => ({ ...a, key: String(a.agent_id), name: a.name ?? `#${a.agent_id}` }))
                : stats.by_day.map((d) => ({ ...d, key: d.day, name: d.day }));
            if (rows.length === 0) return null;
            return (
              <table key={kind} data-testid={`ai-scoring-by-${kind}`} className="mt-4 w-full text-sm">
                <thead className="text-[var(--omni-text-secondary)]">
                  <tr>
                    {[
                      t(kind === 'agent' ? 'aiQuality.aiAgent' : 'aiQuality.day'),
                      t('evaluations.score'),
                      t('aiQuality.scored'),
                      t('aiQuality.resolution.answered'),
                      t('aiQuality.resolution.no_answer'),
                    ].map((head) => (
                      <th key={head} className="py-1 pe-4 text-start font-medium">
                        {head}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.key}>
                      <td dir="auto" className="py-1 pe-4">
                        {row.name}
                      </td>
                      <td className="py-1 pe-4 tabular-nums">{score(row.average_score)}</td>
                      <td className="py-1 pe-4 tabular-nums">{row.count}</td>
                      <td className="py-1 pe-4 tabular-nums">{row.answered}</td>
                      <td className="py-1 tabular-nums">{row.no_answer}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          })}
        </>
      )}
    </OmniCard>
  );
}
