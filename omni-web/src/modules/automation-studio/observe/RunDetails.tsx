import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FlowRunDetail } from '@/app/api';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { STATUS_TONE, errorText, formatDuration } from './runFormat';
import { StepTimeline } from './StepTimeline';

/** One run, its steps read page by page. `load` must be stable; key the component by run. */
export function RunDetails({ load }: { load: (page: number) => Promise<FlowRunDetail> }) {
  const { t } = useTranslation();
  const [run, setRun] = useState<FlowRunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const fetchPage = useCallback(
    async (page: number) => {
      setBusy(true);
      setFailed(false);
      try {
        const next = await load(page);
        setRun((current) => (page > 1 && current ? { ...next, steps: [...current.steps, ...next.steps] } : next));
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  useEffect(() => {
    void fetchPage(1);
  }, [fetchPage]);

  return (
    <div className="space-y-3">
      {run && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">
              <bdi>{run.flow_name}</bdi>
            </span>
            <OmniBadge tone={STATUS_TONE[run.status]}>{t(`observe.status.${run.status}`)}</OmniBadge>
            <span className="text-xs tabular-nums text-[var(--omni-text-secondary)]">{formatDuration(run.duration_ms, t)}</span>
          </div>
          {run.status === 'failed' && run.error_message && (
            <p className="text-xs text-[var(--omni-danger-dark)]">
              <bdi>{errorText(run.error_message, t)}</bdi>
            </p>
          )}
          {/* Steps not loaded yet may hold what a waiting one got. */}
          <StepTimeline rows={run.steps} status={run.steps.length >= run.steps_total ? run.status : undefined} />
          {run.steps.length < run.steps_total && !failed && (
            <OmniButton variant="secondary" disabled={busy} onClick={() => void fetchPage(run.steps_page + 1)}>
              {t('observe.loadMore')}
            </OmniButton>
          )}
        </>
      )}
      {failed ? (
        <div role="alert">
          <p className="mb-2 text-sm text-[var(--omni-danger-dark)]">{t('observe.loadError')}</p>
          <OmniButton variant="secondary" onClick={() => void fetchPage(run ? run.steps_page + 1 : 1)}>
            {t('automation.tryAgain')}
          </OmniButton>
        </div>
      ) : (
        !run && <p role="status">{t('automation.loading')}</p>
      )}
    </div>
  );
}
