import { memo, useId, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, CircleSlash, Clock, Loader2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FlowRunStatus, FlowRunStep } from '@/app/api';
import { errorLabel, errorText, formatDuration } from './runFormat';
import { groupSteps, type RunStep } from './runSteps';

const ICONS = {
  running: <Loader2 className="h-4 w-4 animate-spin text-[#026AA2] motion-reduce:animate-none" aria-hidden="true" />,
  waiting: <Clock className="h-4 w-4 text-[#B54708]" aria-hidden="true" />,
  stopped: <CircleSlash className="h-4 w-4 text-[var(--omni-text-secondary)]" aria-hidden="true" />,
  done: <CheckCircle2 className="h-4 w-4 text-[var(--omni-success)]" aria-hidden="true" />,
  error: <AlertCircle className="h-4 w-4 text-[var(--omni-danger-dark)]" aria-hidden="true" />,
};

/** Stored values, shown as they came: what the server masked stays masked. */
function Block({ label, value }: { label: string; value: unknown }) {
  // Written out once: rows arriving for other steps must not do it again.
  const text = useMemo(() => (typeof value === 'string' ? value : JSON.stringify(value, null, 2)), [value]);
  return (
    <div>
      <p className="text-xs font-medium text-[var(--omni-text-secondary)]">{label}</p>
      <pre dir="ltr" className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2 text-start font-mono text-xs">
        {text}
      </pre>
    </div>
  );
}

const Step = memo(StepCard, (a, b) => a.step.key === b.step.key && a.step.rows === b.step.rows && a.step.state === b.step.state);

function StepCard({ step }: { step: RunStep }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  // Went on, but with an error: not a clean success.
  const icon = step.state === 'done' && step.error ? <TriangleAlert className="h-4 w-4 text-[#B54708]" aria-hidden="true" /> : ICONS[step.state];
  const state = step.state === 'done' ? 'completed' : step.state === 'error' ? 'failed' : step.state;
  const details = step.input !== null || step.output !== null || step.logs.length > 0 || step.error !== null;
  // The palette's names; a type the screen does not know is just a step.
  const typeName = i18n.exists(`flowEditor.node.${step.type}`) ? t(`flowEditor.node.${step.type}`) : t('observe.step');
  const name = step.name || typeName;
  return (
    // Off-screen steps of a long run are not laid out.
    <li data-testid="run-step" className={`rounded-xl border p-3 [content-visibility:auto] [contain-intrinsic-size:auto_88px] ${step.state === 'error' ? 'border-red-300 bg-red-50' : 'border-[var(--omni-border)]'}`}>
      <div className="flex items-center gap-2">
        {icon}
        <span className="min-w-0 flex-1 truncate font-medium">
          <bdi>{name}</bdi>
        </span>
        <span className="text-xs tabular-nums text-[var(--omni-text-secondary)]">{formatDuration(step.duration, t)}</span>
      </div>
      <p className="mt-1 text-xs text-[var(--omni-text-secondary)]">
        {typeName} · {t(`observe.status.${state}`)}
      </p>
      {step.error && (
        <p className="mt-2 text-xs text-[var(--omni-danger-dark)]">
          <span className="font-medium">{errorLabel(step.error.type, t)}</span> · <bdi>{errorText(step.error.message, t)}</bdi>
        </p>
      )}
      {details && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-label={`${t('observe.details')} ${name}`}
            onClick={() => setOpen((v) => !v)}
            className="mt-2 flex cursor-pointer items-center gap-1 text-xs font-medium text-[var(--omni-primary)] hover:underline"
          >
            <ChevronDown className={`h-3.5 w-3.5 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
            {t('observe.details')}
          </button>
          {open && (
            <div id={panelId} className="mt-2 space-y-2">
              {step.error && <Block label={t('observe.errorCode')} value={step.error.type} />}
              {step.input !== null && <Block label={t('observe.input')} value={step.input} />}
              {step.output !== null && <Block label={t('observe.output')} value={step.output} />}
              {step.logs.length > 0 && <Block label={t('observe.log')} value={step.logs.join('\n')} />}
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function StepTimeline({ rows, status }: { rows: FlowRunStep[]; status?: FlowRunStatus }) {
  const steps = useMemo(() => groupSteps(rows, status), [rows, status]);
  return (
    <ol className="space-y-2 text-sm">
      {steps.map((step) => (
        <Step key={step.key} step={step} />
      ))}
    </ol>
  );
}
