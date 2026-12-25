import { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiHeldCall } from '@/app/aiApi';
import { OmniButton } from '@/design-system/OmniButton';
import { useInboxStore } from '@/stores/inbox.store';
import { useUiStore } from '@/stores/ui.store';
import {
  APPROVAL_DECIDED,
  APPROVAL_EXPIRED,
  FLOW_APPROVAL_EXPIRED,
  APPROVAL_INACTIVE,
  APPROVAL_STUCK,
  APPROVAL_RUNNING,
  CONVERSATION_CLOSED,
} from '@/modules/agentic-ai/serverMessages';
import { humanize } from '@/modules/agentic-ai/format';

/** Somebody else's decision, or an expiry, reaches the screen this often. */
const REREAD_MS = 10_000;

const REFUSALS: [string, string][] = [
  [APPROVAL_DECIDED, 'decided'],
  [APPROVAL_EXPIRED, 'expired'],
  [FLOW_APPROVAL_EXPIRED, 'expired'],
  [APPROVAL_STUCK, 'unfinished'],
  [APPROVAL_RUNNING, 'running'],
  [CONVERSATION_CLOSED, 'closed'],
  [APPROVAL_INACTIVE, 'inactive'],
];

/** `items.1.id` → "Items › 1 › Id": the agent's technical names, as words. */
const label = (name: string): string => name.split('.').map(humanize).join(' › ');

/** A tool call an AI Agent holds in the open conversation: what waits, and for a supervisor, the decision. */
export function InboxApprovalPanel({ conversationId, readOnly = false }: { conversationId: number; readOnly?: boolean }) {
  const { t } = useTranslation();
  const [held, setHeld] = useState<AiHeldCall | null>(null);
  const [busy, setBusy] = useState(false);
  const deciding = useRef(false);
  const reads = useRef(0);
  // The agent's note that it waits, and what follows a decision, arrive as messages.
  const lastMessage = useInboxStore((s) => s.messages.at(-1)?.id);

  const read = useCallback(async (): Promise<void> => {
    const turn = ++reads.current;
    try {
      const found = await getAiApi().getConversationApproval(conversationId);
      if (turn === reads.current) setHeld(found);
    } catch {
      // What is on the screen stays; the next read tries again.
    }
  }, [conversationId]);

  useEffect(() => {
    void read();
  }, [read, lastMessage]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void read();
    }, REREAD_MS);
    return () => clearInterval(timer);
  }, [read]);

  async function decide(decision: 'approve' | 'reject'): Promise<void> {
    if (!held || deciding.current) return;
    deciding.current = true;
    setBusy(true);
    const toast = useUiStore.getState().pushToast;
    try {
      const out = await getAiApi().decideConversationApproval(held.id, decision);
      // A second held call has nothing to deliver yet.
      if (out.delivered === false && out.status !== 'awaiting_approval') toast({ type: 'error', title: t('inbox.approval.notDelivered') });
    } catch (err) {
      const detail = err instanceof Error ? err.message : '';
      const reason = REFUSALS.find(([message]) => detail.startsWith(message))?.[1] ?? 'failed';
      toast({ type: 'error', title: t(`inbox.approval.${reason}`) });
    }
    await read();
    deciding.current = false;
    setBusy(false);
  }

  const waiting = held
    ? held.agent_name
      ? t('inbox.approval.waiting', { name: held.agent_name })
      : t('inbox.approval.waitingUnnamed')
    : '';

  return (
    <>
      {/* Always present, so that a screen reader hears it appear. */}
      <p role="status" className="sr-only">
        {waiting}
      </p>
      {held && (
        <section
          aria-label={t('inbox.approval.title')}
          data-testid="inbox-approval"
          className="shrink-0 border-t border-[#FEDF89] bg-[#FFFAEB] px-4 py-3"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#B54708]" aria-hidden="true" />
            <p className="text-sm font-semibold text-[var(--omni-text-primary)]">
              {waiting}
            </p>
            <bdi className="rounded bg-white px-1.5 py-0.5 text-xs">{label(held.tool_name)}</bdi>
            {held.can_decide && !readOnly && (
              <span className="ms-auto flex gap-2">
                <OmniButton disabled={busy} onClick={() => void decide('approve')}>
                  {t('agenticAi.testConsole.approval.approve')}
                </OmniButton>
                <OmniButton variant="secondary" disabled={busy} onClick={() => void decide('reject')}>
                  {t('agenticAi.testConsole.approval.reject')}
                </OmniButton>
              </span>
            )}
          </div>
          {held.arguments && held.arguments.length > 0 && (
            <dl className="mt-2 grid max-h-40 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1 overflow-y-auto text-xs">
              {held.arguments.map((argument) => (
                <div key={argument.name} className="contents">
                  {/* <bdi>: each reads in its own direction while the columns follow the page's. */}
                  <dt className="truncate text-[var(--omni-text-secondary)]">
                    <bdi dir="ltr">{label(argument.name)}</bdi>
                  </dt>
                  <dd className="whitespace-pre-wrap break-words text-[var(--omni-text-primary)]">
                    <bdi>{argument.value}</bdi>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}
    </>
  );
}
