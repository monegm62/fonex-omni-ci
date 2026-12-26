import { useCallback, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FlowRunSummary } from '@/app/api';
import { OmniBadge } from '@/design-system/OmniBadge';
import { useAuthStore } from '@/stores/auth.store';
import { RunDetails } from './RunDetails';
import { STATUS_TONE } from './runFormat';
import { formatDateTime } from '@/lib/dates';

function Run({ conversationId, run }: { conversationId: number; run: FlowRunSummary }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const load = useCallback(
    (page: number) => useAuthStore.getState().api.getConversationFlowRun(conversationId, run.id, page),
    [conversationId, run.id],
  );
  return (
    <li className="rounded-xl border border-[var(--omni-border)]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-2 p-3 text-start"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">
            <bdi>{run.flow_name}</bdi>
          </span>
          <span className="block text-[10.5px] text-[var(--omni-text-muted)]">
            <bdi>{formatDateTime(run.started_at)}</bdi>
          </span>
        </span>
        <OmniBadge tone={STATUS_TONE[run.status]}>{t(`observe.status.${run.status}`)}</OmniBadge>
        <ChevronDown className={`h-4 w-4 shrink-0 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div id={panelId} className="border-t border-[var(--omni-border)] p-3">
          <RunDetails load={load} />
        </div>
      )}
    </li>
  );
}

/** The conversation's flow runs in the Inbox. `null`: the server could not read them. */
export function ConversationRuns({ conversationId, runs }: { conversationId: number; runs: FlowRunSummary[] | null }) {
  const { t } = useTranslation();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-2">
      <h4 id={titleId} className="font-semibold text-[var(--omni-text-primary)]">
        {t('observe.flows')}
      </h4>
      {runs === null ? (
        <p role="alert" className="text-[var(--omni-danger-dark)]">
          {t('observe.loadError')}
        </p>
      ) : (
        <ul className="space-y-2">
          {runs.map((run) => (
            <Run key={run.id} conversationId={conversationId} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}
