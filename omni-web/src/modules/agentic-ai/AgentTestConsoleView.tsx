import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { AlertCircle, ArrowUp, Bot, Check, Loader2, RotateCcw, Square, Users, Wrench, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, newTestSessionKey, type AiAgent, type TestConsoleEvent } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { InfoTip, LINK_BUTTON_SECONDARY } from './AgenticAiParts';
import { LIMITS, routeId } from './format';
import { PENDING_APPROVAL } from './serverMessages';
import { useProductName } from './useProductName';
import {
  applyConsoleEvent,
  formatArguments,
  pendingApproval,
  type OutcomeStatus,
  type TranscriptItem,
} from './transcript';


const OUTCOME_TONE: Record<OutcomeStatus, 'success' | 'warning' | 'danger' | 'neutral'> = {
  replied: 'success',
  handover: 'warning',
  failed: 'danger',
  stopped: 'neutral',
  awaiting_approval: 'warning',
};


/** A HITL call waiting for a reviewer: the tool, its server, its arguments, [Approve] [Reject]. */
function ApprovalCard({
  item,
  product,
  busy,
  onDecide,
}: {
  item: Extract<TranscriptItem, { kind: 'approval' }>;
  product: string;
  busy: boolean;
  onDecide: (decision: 'approve' | 'reject') => void;
}) {
  const { t } = useTranslation();
  const args = formatArguments(item.args);
  const status =
    item.decision === null
      ? { tone: 'warning' as const, label: t('agenticAi.testConsole.approval.pending') }
      : item.decision === 'approve'
        ? { tone: 'success' as const, label: t('agenticAi.testConsole.approval.approved') }
        : { tone: 'danger' as const, label: t('agenticAi.testConsole.approval.rejected') };
  return (
    <div
      data-testid="console-approval"
      role="group"
      aria-label={`${t('agenticAi.testConsole.toolCall')} ${item.tool}`}
      className="w-full max-w-[85%] rounded-[10px] border border-[#FEC84B] bg-[#FFFCF5] px-4 py-3"
    >
      <ToolCallHeader name={item.tool}>
        <span className="text-[12px] text-[var(--omni-text-secondary)]" dir="auto">
          {item.server ?? product}
        </span>
        <OmniBadge tone={status.tone}>{status.label}</OmniBadge>
      </ToolCallHeader>
      {args && <PreBlock label={t('agenticAi.testConsole.arguments')} text={args} dir="ltr" />}
      {item.decision === null && (
        <div className="mt-3 flex flex-wrap gap-2">
          <OmniButton disabled={busy} onClick={() => onDecide('approve')}>
            <Check className="h-4 w-4" aria-hidden="true" />
            <span>{t('agenticAi.testConsole.approval.approve')}</span>
          </OmniButton>
          <OmniButton variant="secondary" disabled={busy} onClick={() => onDecide('reject')}>
            <X className="h-4 w-4" aria-hidden="true" />
            <span>{t('agenticAi.testConsole.approval.reject')}</span>
          </OmniButton>
        </div>
      )}
    </div>
  );
}

/** A `send_carousel` reply: a row of cards the customer would scroll. */
function CarouselCards({ item }: { item: Extract<TranscriptItem, { kind: 'carousel' }> }) {
  const { t } = useTranslation();
  return (
    // A horizontal scroller: focusable so the keyboard can scroll it.
    <ul
      data-testid="console-carousel"
      tabIndex={0}
      aria-label={t('agenticAi.testConsole.agentLabel')}
      className="flex max-w-full gap-3 overflow-x-auto pb-1 rounded-[10px] focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
    >
      {item.cards.map((card, i) => {
        // Only https images, like the API asks of the model; anything else is not loaded.
        const image = card.image_url && /^https:\/\//i.test(card.image_url) ? card.image_url : null;
        const link = card.url && /^https:\/\//i.test(card.url) ? card.url : null;
        return (
          // Read-only cards in the order the agent sent them.
          <li
            key={`${i}-${card.title}`}
            className="w-52 shrink-0 overflow-hidden rounded-[10px] border border-[var(--omni-border)] bg-white"
          >
            {image && (
              <img src={image} alt="" referrerPolicy="no-referrer" className="h-28 w-full object-cover" loading="lazy" />
            )}
            <div className="px-3 py-2">
              {link ? (
                <a
                  href={link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-semibold text-[var(--omni-primary)] hover:underline"
                  dir="auto"
                >
                  {card.title}
                </a>
              ) : (
                <p className="text-sm font-semibold text-[var(--omni-text-primary)]" dir="auto">
                  {card.title}
                </p>
              )}
              {card.subtitle && (
                <p className="mt-0.5 text-[12px] text-[var(--omni-text-secondary)]" dir="auto">
                  {card.subtitle}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const PRE_CLASS =
  'mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white border border-[var(--omni-border)] px-3 py-2 font-mono text-[12px] text-[var(--omni-text-primary)]';

/** "🔧 Tool call `name`" and what follows it (server, status): the head of tool and approval cards. */
function ToolCallHeader({ name, children }: { name: string; children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Wrench className="h-4 w-4 text-[var(--omni-text-secondary)]" aria-hidden="true" />
      <span className="text-[12px] font-medium text-[var(--omni-text-secondary)]">{t('agenticAi.testConsole.toolCall')}</span>
      <span className="rounded bg-[#F2F4F7] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--omni-text-primary)]" dir="ltr">
        {name}
      </span>
      {children}
    </div>
  );
}

/** A labelled block of pre-formatted text (arguments, result). */
function PreBlock({ label, text, dir }: { label: string; text: string; dir: 'ltr' | 'auto' }) {
  return (
    <div className="mt-2">
      <p className="text-[11.5px] font-medium text-[var(--omni-text-secondary)]">{label}</p>
      <pre dir={dir} className={PRE_CLASS}>
        {text}
      </pre>
    </div>
  );
}

function ToolCard({ item }: { item: Extract<TranscriptItem, { kind: 'tool' }> }) {
  const { t } = useTranslation();
  const args = formatArguments(item.args);
  return (
    <div
      data-testid={`console-tool-${item.id}`}
      className="w-full max-w-[85%] rounded-[10px] border border-[var(--omni-border)] bg-[#FCFCFD] px-4 py-3"
    >
      <ToolCallHeader name={item.name}>
        {item.result === null ? (
          <OmniBadge tone="info">
            <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {t('agenticAi.testConsole.toolRunning')}
          </OmniBadge>
        ) : item.result.ok ? (
          <OmniBadge tone="success">{t('agenticAi.testConsole.toolOk')}</OmniBadge>
        ) : (
          <OmniBadge tone="danger">{t('agenticAi.testConsole.toolFailed')}</OmniBadge>
        )}
      </ToolCallHeader>
      {args && <PreBlock label={t('agenticAi.testConsole.arguments')} text={args} dir="ltr" />}
      {item.result && item.result.excerpt && (
        <PreBlock label={t('agenticAi.testConsole.result')} text={item.result.excerpt} dir="auto" />
      )}
    </div>
  );
}

function OutcomeRow({ item }: { item: Extract<TranscriptItem, { kind: 'outcome' }> }) {
  const { t } = useTranslation();
  const hasTokens = item.inputTokens !== null && item.outputTokens !== null;
  return (
    <div
      data-testid="console-outcome"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--omni-text-secondary)]"
    >
      <OmniBadge tone={OUTCOME_TONE[item.status]}>{t(`agenticAi.testConsole.status.${item.status}`)}</OmniBadge>
      {item.workgroup && (
        <span
          data-testid="console-outcome-workgroup"
          className="inline-flex items-center gap-1 rounded-md border border-[var(--omni-border)] px-2 py-0.5 text-[var(--omni-text-primary)]"
          dir="auto"
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          {item.workgroup}
        </span>
      )}
      {item.error && (
        <span data-testid="console-outcome-error" className="text-[var(--omni-text-primary)]" dir="auto">
          {item.error}
        </span>
      )}
      {hasTokens && (
        <span data-testid="console-tokens" className="tabular-nums">
          {t('agenticAi.testConsole.tokens', {
            input: (item.inputTokens ?? 0).toLocaleString(),
            output: (item.outputTokens ?? 0).toLocaleString(),
          })}
        </span>
      )}
    </div>
  );
}

/**
 * `/agentic-ai/agents/:id/test`: talk to the saved agent in a throw-away session. Run events
 * stream in over SSE (tool calls as they happen, then the reply and the outcome).
 */
export function AgentTestConsoleView() {
  const { id } = useParams();
  // Keyed by the agent: another agent's console starts fresh and cancels a run still streaming.
  return <AgentTestConsole key={id} agentId={routeId(id)} />;
}

/** `agentId` is null when the URL's id is not a valid one: the page says "not found". */
function AgentTestConsole({ agentId }: { agentId: number | null }) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const composerId = useId();

  const [agent, setAgent] = useState<AiAgent | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>(
    agentId === null ? 'notFound' : 'loading'
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [items, setItems] = useState<TranscriptItem[]>([]);
  const [sessionKey, setSessionKey] = useState(newTestSessionKey);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /** Shown when a message is typed while a tool call waits for a decision. */
  const [pendingNotice, setPendingNotice] = useState(false);
  const product = useProductName();
  const waiting = pendingApproval(items);

  const abortRef = useRef<AbortController | null>(null);
  /** Bumped by "New conversation": late events of a discarded run are ignored. */
  const generationRef = useRef(0);
  const idRef = useRef(1);
  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (agentId === null) return undefined;
    let cancelled = false;
    async function load(id: number): Promise<void> {
      setLoadState('loading');
      try {
        const found = await getAiApi().getAgent(id);
        if (cancelled) return;
        setAgent(found);
        setLoadState('ready');
      } catch (err) {
        if (cancelled) return;
        setLoadState(err instanceof AiApiError && err.status === 404 ? 'notFound' : 'failed');
      }
    }
    void load(agentId);
    return () => {
      cancelled = true;
    };
  }, [agentId, reloadKey]);

  // A run still streaming when the page closes is cancelled.
  useEffect(() => {
    const runs = abortRef;
    return () => runs.current?.abort();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [items, running]);

  function nextId(): number {
    const id = idRef.current;
    idRef.current += 1;
    return id;
  }

  function appendOutcome(status: OutcomeStatus, error: string | null): void {
    setItems((prev) => [
      ...prev,
      { kind: 'outcome', id: nextId(), status, error, inputTokens: null, outputTokens: null },
    ]);
  }

  /**
   * Streams one run (a message, or the rest of a turn after a decision) into the transcript:
   * events in order, then the outcome; a stop, a cut connection or a refusal ends it.
   */
  async function streamRun(
    start: (onEvent: (event: TestConsoleEvent) => void, signal: AbortSignal) => Promise<void>
  ): Promise<void> {
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = generationRef.current;
    const current = (): boolean => generationRef.current === generation;
    let finished = false;
    try {
      await start((event) => {
        if (!current()) return;
        if (event.type === 'done') {
          finished = true;
          if (event.status === 'replied') {
            setAnnouncement(t('agenticAi.testConsole.announce.reply', { reply: event.reply }));
          } else if (event.status === 'handover') {
            setAnnouncement(t('agenticAi.testConsole.announce.handover', { error: event.error ?? '' }));
          } else if (event.status === 'awaiting_approval') {
            // Announced with the tool's name when the call paused (approval_required).
          } else {
            setAnnouncement(t('agenticAi.testConsole.announce.failed', { error: event.error ?? '' }));
          }
        }
        if (event.type === 'approval_required') {
          setAnnouncement(`${event.tool}: ${t('agenticAi.testConsole.approval.pendingFirst')}`);
        }
        setItems((prev) => applyConsoleEvent(prev, event, nextId));
      }, controller.signal);
      if (!finished && current()) {
        appendOutcome('failed', t('agenticAi.testConsole.connectionLost'));
        setAnnouncement(t('agenticAi.testConsole.connectionLost'));
      }
    } catch (err) {
      if (!current()) {
        // The conversation was reset while this run streamed; nothing to show.
      } else if (controller.signal.aborted) {
        if (!finished) {
          appendOutcome('stopped', null);
          setAnnouncement(t('agenticAi.testConsole.announce.stopped'));
        }
      } else {
        // The server's own sentence (omni-ai refused the run); a browser error is not shown raw.
        const message =
          err instanceof AiApiError && err.message === PENDING_APPROVAL
            ? t('agenticAi.testConsole.approval.pendingFirst')
            : err instanceof AiApiError && err.message
              ? err.message
              : t('agenticAi.testConsole.connectionLost');
        appendOutcome('failed', message);
        setAnnouncement(t('agenticAi.testConsole.announce.failed', { error: message }));
      }
    } finally {
      // Only the live run owns `running`: a run dropped by "New conversation" ends quietly.
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  }

  async function send(): Promise<void> {
    const text = draft.trim();
    // While "New conversation" forgets the old session, nothing new is sent.
    if (!text || running || resetting || !agent) return;
    // A tool call waits for a decision: the session takes no new message (the draft stays).
    if (waiting) {
      setPendingNotice(true);
      return;
    }
    setDraft('');
    setAnnouncement('');
    setItems((prev) => [...prev, { kind: 'user', id: nextId(), text }]);
    await streamRun((onEvent, signal) =>
      getAiApi().streamAgentTest(agent.id, { session_key: sessionKey, message: text }, onEvent, signal)
    );
  }

  /** Approve or reject the waiting call; the rest of the turn streams like a message. */
  async function decide(
    approval: Extract<TranscriptItem, { kind: 'approval' }>,
    decision: 'approve' | 'reject'
  ): Promise<void> {
    if (running) return;
    setPendingNotice(false);
    setAnnouncement('');
    // The card is decided once the decision's stream starts: a refusal, a cut stream, a Stop
    // before the first event, or a failure the server answers before deciding (a lone failed
    // `done`) leave the buttons in place. Asking again returns the stored outcome.
    let started = false;
    await streamRun((onEvent, signal) =>
      getAiApi().streamApproval(
        approval.sessionId,
        approval.approvalId,
        decision,
        (event) => {
          if (!started && !(event.type === 'done' && event.status === 'failed')) {
            started = true;
            setItems((prev) =>
              prev.map((item) => (item.id === approval.id && item.kind === 'approval' ? { ...item, decision } : item))
            );
          }
          onEvent(event);
        },
        signal
      )
    );
    composerRef.current?.focus();
  }

  function stop(): void {
    abortRef.current?.abort();
  }

  async function newConversation(): Promise<void> {
    if (!agent) return;
    const oldKey = sessionKey;
    generationRef.current += 1;
    const run = abortRef.current;
    abortRef.current = null;
    run?.abort();
    // The new conversation starts now; forgetting the old session on the server follows.
    setSessionKey(newTestSessionKey());
    setItems([]);
    setDraft('');
    setPendingNotice(false);
    setRunning(false);
    setAnnouncement(t('agenticAi.testConsole.announce.reset'));
    setResetting(true);
    try {
      await getAiApi().resetAgentTest(agent.id, oldKey);
    } catch {
      pushToast({ type: 'error', title: t('agenticAi.testConsole.resetFailed') });
    } finally {
      setResetting(false);
      composerRef.current?.focus();
    }
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  function onSubmit(e: FormEvent): void {
    e.preventDefault();
    void send();
  }

  // The reference header is one title, "Test Chat: {agent}", not a breadcrumb trail.
  const breadcrumbs = [
    {
      label: agent
        ? t('agenticAi.testConsole.pageTitle', { name: agent.name })
        : t('agenticAi.testConsole.title'),
    },
  ];

  if (loadState !== 'ready' || !agent) {
    return (
      <div className="space-y-4">
        <OmniBreadcrumbCard items={breadcrumbs} />
        {loadState === 'loading' ? (
          <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
            {t('common.loading')}
          </p>
        ) : (
          <OmniCard data-testid="console-load-failed">
            <OmniEmptyState
              title={loadState === 'notFound' ? t('agenticAi.agents.notFound') : t('agenticAi.common.loadFailed')}
              action={
                loadState === 'notFound' ? (
                  <Link to="/agentic-ai/agents" className={LINK_BUTTON_SECONDARY}>
                    {t('agenticAi.agents.backToList')}
                  </Link>
                ) : (
                  <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                    {t('agenticAi.common.retry')}
                  </OmniButton>
                )
              }
            />
          </OmniCard>
        )}
      </div>
    );
  }

  return (
    <div data-testid="agent-test-console" className="flex h-full min-h-[480px] flex-col gap-4">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        badge={
          <>
            <OmniBadge tone={agent.is_active ? 'success' : 'neutral'}>
              {agent.is_active ? t('common.active') : t('common.inactive')}
            </OmniBadge>
            <InfoTip text={t('agenticAi.testConsole.info')} />
          </>
        }
        actions={
          <OmniButton
            variant="secondary"
            data-testid="console-new-conversation"
            disabled={resetting}
            onClick={() => void newConversation()}
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>{t('agenticAi.testConsole.newConversation')}</span>
          </OmniButton>
        }
      />

      {/* Reference: no card around the chat; the transcript scrolls above a centred composer. */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-1 py-2">
          {items.length === 0 ? (
            <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center">
              <span className="mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)]">
                <Bot className="h-7 w-7" aria-hidden="true" />
              </span>
              <h2 className="text-base font-semibold text-[var(--omni-text-primary)]" dir="auto">
                {t('agenticAi.testConsole.emptyTitle', { name: agent.name })}
              </h2>
              <p className="mt-1 text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.testConsole.emptyBody')}</p>
            </div>
          ) : (
            <ol aria-label={t('agenticAi.testConsole.conversation')} className="flex flex-col gap-3" data-testid="console-transcript">
              {items.map((item) => (
                <li
                  key={item.id}
                  className={clsx('flex', item.kind === 'user' ? 'justify-end' : 'justify-start')}
                >
                  {item.kind === 'user' && (
                    <div
                      data-testid="console-user-message"
                      className="max-w-[80%] rounded-2xl rounded-ee-md bg-[var(--omni-primary)] px-4 py-2.5 text-sm text-white"
                    >
                      <span className="sr-only">{t('agenticAi.testConsole.you')}: </span>
                      <p className="whitespace-pre-wrap break-words" dir="auto">
                        {item.text}
                      </p>
                    </div>
                  )}
                  {item.kind === 'agent' && (
                    <div className="max-w-[80%]">
                      <p className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--omni-text-secondary)]">
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                        {t('agenticAi.testConsole.agentLabel')}
                      </p>
                      <div
                        data-testid="console-agent-reply"
                        className="rounded-2xl rounded-ss-md border border-[var(--omni-border)] bg-[#F9FAFB] px-4 py-2.5 text-sm text-[var(--omni-text-primary)]"
                      >
                        <p className="whitespace-pre-wrap break-words" dir="auto">
                          {item.text}
                        </p>
                      </div>
                    </div>
                  )}
                  {item.kind === 'tool' && <ToolCard item={item} />}
                  {item.kind === 'carousel' && <CarouselCards item={item} />}
                  {item.kind === 'approval' && (
                    <ApprovalCard
                      item={item}
                      product={product}
                      busy={running}
                      onDecide={(decision) => void decide(item, decision)}
                    />
                  )}
                  {item.kind === 'outcome' && <OutcomeRow item={item} />}
                </li>
              ))}
            </ol>
          )}
          {running && (
            <p
              data-testid="console-working"
              className="mt-3 flex items-center gap-2 text-[13px] text-[var(--omni-text-secondary)]"
            >
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {t('agenticAi.testConsole.working')}
            </p>
          )}
          <div ref={endRef} />
        </div>

        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="console-announcer">
          {announcement}
        </div>

        {pendingNotice && waiting && (
          <p
            role="alert"
            data-testid="console-pending"
            className="mx-4 mt-3 flex items-start gap-2 text-[13px] text-[#B54708]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{t('agenticAi.testConsole.approval.pendingFirst')}</span>
          </p>
        )}

        <form
          onSubmit={onSubmit}
          className="mx-auto mt-3 flex w-full max-w-3xl items-center gap-2 rounded-[10px] border border-[var(--omni-border)] bg-white py-1 ps-4 pe-1.5 shadow-xs focus-within:border-[var(--omni-primary)]"
          data-testid="console-composer"
        >
          <label htmlFor={composerId} className="sr-only">
            {t('agenticAi.testConsole.messageLabel')}
          </label>
          <textarea
            ref={composerRef}
            id={composerId}
            rows={1}
            value={draft}
            maxLength={LIMITS.message}
            placeholder={t('agenticAi.testConsole.messageLabel')}
            data-testid="console-input"
            dir="auto"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onComposerKeyDown}
            className="max-h-32 min-h-9 flex-1 resize-none [field-sizing:content] bg-transparent py-2 text-[13px] text-[var(--omni-text-primary)] placeholder:text-[#667085] focus:outline-none"
          />
          {running ? (
            <button
              type="button"
              data-testid="console-stop"
              aria-label={t('agenticAi.testConsole.stop')}
              onClick={stop}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--omni-border-input)] bg-white text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
            >
              <Square className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              data-testid="console-send"
              aria-label={t('agenticAi.testConsole.send')}
              disabled={!draft.trim() || resetting}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--omni-primary)]"
            >
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
