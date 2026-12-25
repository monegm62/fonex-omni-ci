/**
 * The Debug Console and "Test on <channel>": a run of the saved draft, its replies in a preview
 * chat and, for Debug, its steps as they happen. Nothing is sent to a real channel.
 */
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationFlow, FlowMessageItem, FlowRunStep, FlowSessionEnd } from '@/app/api';
import { readSse } from '@/app/sse';
import { CodeField } from '@/components/shared/CodeField';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { channelLabelKey } from '../automationFormat';
import { STATUS_TONE, errorText } from './runFormat';
import { SessionChat, type ChatEntry } from './SessionChat';
import { StepTimeline } from './StepTimeline';

interface Session {
  phase: 'idle' | 'connecting' | 'live' | 'over';
  runId: string | null;
  chat: ChatEntry[];
  steps: FlowRunStep[];
  end: FlowSessionEnd | null;
  /** A translation key. */
  error: string | null;
}

const IDLE: Session = { phase: 'idle', runId: null, chat: [], steps: [], end: null, error: null };

/** The event data as an object; null when empty, undefined when it is something else. */
function parseEvent(text: string): Record<string, unknown> | null | undefined {
  if (!text.trim()) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The session after one event of its stream. */
function after(session: Session, type: string, data: unknown): Session {
  if (type === 'run') return { ...session, phase: 'live', runId: (data as { run_id: string }).run_id };
  if (type === 'message') {
    const items = (data as { items: FlowMessageItem[] }).items;
    return { ...session, chat: [...session.chat, ...items.map((item): ChatEntry => ({ from: 'bot', item }))] };
  }
  if (type === 'end') return { ...session, phase: 'over', end: data as FlowSessionEnd };
  return session;
}

interface SessionPanelProps {
  mode: 'debug' | 'test';
  flowId: number;
  channel: AutomationFlow['type'];
  /** Saves what is on screen; false keeps the session from starting. */
  beforeStart: () => Promise<boolean>;
  /** The editor is saving: starting would save over it. */
  saving?: boolean;
  /** The server refused to run the draft. */
  onRefused: (error: unknown) => void;
  onClose: () => void;
}

export function SessionPanel({ mode, flowId, channel, beforeStart, saving, onRefused, onClose }: SessionPanelProps) {
  const { t } = useTranslation();
  const [session, setSession] = useState<Session>(IDLE);
  const [event, setEvent] = useState('');
  const [eventError, setEventError] = useState(false);
  const current = useRef<AbortController | null>(null);

  // Leaving the panel ends the session.
  useEffect(() => () => current.current?.abort(), []);

  // Focus moves into the panel, and back to the button that opened it unless it was moved elsewhere.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => {
      if (document.activeElement === document.body) opener?.focus();
    };
  }, []);

  // The message box goes with the session: its focus stays here.
  useEffect(() => {
    if (session.phase === 'over' && document.activeElement === document.body) panel.current?.focus();
  }, [session.phase]);

  async function start() {
    const data = mode === 'debug' ? parseEvent(event) : null;
    setEventError(data === undefined);
    if (data === undefined) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const live = () => current.current === controller && !controller.signal.aborted;
    setSession({ ...IDLE, phase: 'connecting' });
    // Start is disabled meanwhile, and a disabled button loses the focus to the page.
    panel.current?.focus();
    if (!(await beforeStart())) {
      if (live()) setSession(IDLE);
      return;
    }
    if (!live()) return;
    let connected = false;
    let ended = false;
    // Step rows come by the hundred: they are shown in batches.
    let queued: FlowRunStep[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!queued.length || !live()) return;
      const rows = queued;
      queued = [];
      setSession((s) => ({ ...s, steps: s.steps.concat(rows) }));
    };
    try {
      const stream = await useAuthStore.getState().api.startFlowSession(flowId, { mode, event: data }, controller.signal);
      connected = true;
      await readSse(stream, (type, text) => {
        if (!live()) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        if (type === 'step') {
          queued.push(parsed as FlowRunStep);
          timer ??= setTimeout(flush, 100);
          return;
        }
        flush();
        ended ||= type === 'end';
        setSession((s) => after(s, type, parsed));
      });
    } catch (err) {
      // Told below, unless this session was dropped on purpose.
      if (!connected && live()) onRefused(err);
    }
    flush();
    if (live() && !ended) {
      setSession((s) => ({ ...s, phase: 'over', error: connected ? 'observe.interrupted' : 'observe.startFailed' }));
    }
  }

  function send(text: string, payload: string | null) {
    const { runId } = session;
    if (!runId) return;
    setSession((s) => ({ ...s, error: null, chat: [...s.chat, { from: 'user', text }] }));
    useAuthStore
      .getState()
      .api.sendFlowSessionMessage(runId, { text, payload })
      .catch(() => setSession((s) => (s.runId === runId ? { ...s, error: 'observe.sendFailed' } : s)));
  }

  const title =
    mode === 'debug'
      ? t('observe.console')
      : t('observe.testOn', { channel: t(channelLabelKey(channel === 'general' ? 'web_chat' : channel)) });
  const { phase, end } = session;

  return (
    <aside
      ref={panel}
      aria-label={title}
      // Focusable, so a click on an empty spot keeps the keys here.
      tabIndex={-1}
      // `nokey`: the flow beside it must not delete or undo on keys pressed here.
      // Past the canvas's end, in the room the editor leaves for it.
      className="nokey absolute inset-y-0 start-full z-20 flex w-[400px] flex-col border-s border-[var(--omni-border)] bg-white"
      onKeyDown={(e) => {
        // In a field or the code editor, Escape is theirs.
        const typing = (e.target as Element).closest('input, textarea, select, [contenteditable]');
        if (e.key === 'Escape' && !e.defaultPrevented && !typing) onClose();
      }}
    >
      <div className="flex items-center justify-between border-b border-[var(--omni-border)] px-4 py-3">
        <div className="flex items-center gap-1.5">
          <h2 className="font-semibold text-[var(--omni-text-primary)]">{title}</h2>
          <InfoTip text={mode === 'debug' ? `${t('observe.consoleInfo')} ${t('observe.realCalls')}` : t('observe.realCalls')} />
        </div>
        <button type="button" aria-label={t('common.close')} onClick={onClose} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-gray-100">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {mode === 'debug' && (
          <div>
            <p className="mb-1 text-sm font-medium">{t('observe.eventData')}</p>
            {/* The editor scrolls inside its own border. */}
            <div className="[&_.cm-editor]:!min-h-40 [&_.cm-editor]:max-h-48">
              <CodeField label={t('observe.eventData')} value={event} onChange={setEvent} />
            </div>
            <FieldError id="session-event-error" message={eventError ? t('observe.eventInvalid') : null} />
          </div>
        )}
        <OmniButton disabled={saving || phase === 'connecting'} aria-busy={phase === 'connecting' || undefined} onClick={() => void start()}>
          {t('observe.start')}
        </OmniButton>
        {(session.chat.length > 0 || phase === 'live') && <SessionChat entries={session.chat} onSend={phase === 'live' && session.runId ? send : null} />}
        {end && (
          <div role="status" data-testid="session-end" className="flex flex-wrap items-center gap-2 text-sm">
            <OmniBadge tone={STATUS_TONE[end.status]}>{t(`observe.status.${end.status}`)}</OmniBadge>
            {end.reason === 'expired' && <span>{t('observe.expired')}</span>}
            {end.reason === 'aborted' && <span>{t('observe.aborted')}</span>}
            {end.status === 'failed' && end.error_message && (
              <bdi className="text-[var(--omni-danger-dark)]">{errorText(end.error_message, t)}</bdi>
            )}
          </div>
        )}
        {session.error && (
          <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
            {t(session.error)}
          </p>
        )}
        {mode === 'debug' && <StepTimeline rows={session.steps} status={phase === 'over' ? (end?.status ?? 'cancelled') : undefined} />}
      </div>
    </aside>
  );
}
