import { useCallback, useEffect, useRef, useState } from 'react';
import { getAiApi, type AssistEventInput, type AssistMode, type AssistSuggestion } from '@/app/aiApi';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';

/**
 * Agent Assist (Phase 7 add-on, wayfinder #26). Owner rules:
 * - the first-reply draft is asked for when the assigned agent opens (or joins) the conversation;
 * - after the first agent reply only the on-demand "Suggest reply" button;
 * - a draft never covers text the agent typed: it is held, and the button shows it;
 * - nothing is inserted until the agent clicks Insert; nothing is ever sent by Assist.
 * A failing status check means "no Assist" (the composer works exactly as before); a failing
 * suggestion offers Retry.
 */

/** Why there is no draft to show. */
export type AssistNotice = 'no_source' | 'unavailable' | 'error';
/** `unavailable` reasons another try can fix. */
const RETRYABLE = new Set(['provider_error', 'no_provider', 'busy']);

const STATUS_TTL_MS = 60_000;
const statusCache = new Map<number, { enabled: boolean; at: number }>();

/** Tests and sign-out start without a remembered switch. */
export function resetAssistStatusCache(): void {
  statusCache.clear();
}

async function assistEnabled(workspaceKey: number, signal: AbortSignal): Promise<boolean> {
  const cached = statusCache.get(workspaceKey);
  if (cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.enabled;
  const { enabled } = await getAiApi().assistStatus(signal);
  statusCache.set(workspaceKey, { enabled: enabled === true, at: Date.now() });
  return enabled === true;
}

/** A public reply a person (not the AI Agent) sent in the conversation. */
export function humanHasReplied(messages: InboxMessageItem[]): boolean {
  return messages.some((m) => m.message_type === 'outgoing' && !m.private && m.sender_type === 'User');
}

export interface AgentAssist {
  /** The workspace switch is On and this agent may reply here. */
  available: boolean;
  /** The suggestion the card shows, or null. */
  visible: AssistSuggestion | null;
  loading: boolean;
  notice: AssistNotice | null;
  retry: () => void;
  feedback: 'up' | 'down' | null;
  requestOnDemand: () => void;
  dismiss: () => void;
  /** Returns the text to insert and records the insert. */
  insert: () => string | null;
  giveFeedback: (value: 'up' | 'down') => void;
  /** Call with the sent text after a Messages-tab send. */
  reportSent: (text: string) => void;
}

export function useAgentAssist(params: {
  conv: InboxConversationDetail | null;
  messages: InboxMessageItem[];
  workspaceKey: number;
  draft: string;
  /** The card's tab is open: only then is a draft counted as shown. */
  onScreen: boolean;
}): AgentAssist {
  const { conv, messages, workspaceKey, draft, onScreen } = params;
  const [enabled, setEnabled] = useState(false);
  const [held, setHeld] = useState<AssistSuggestion | null>(null);
  const [visible, setVisible] = useState<AssistSuggestion | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<AssistNotice | null>(null);
  const [feedback, setFeedback] = useState<'up' | 'down' | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const shownIds = useRef(new Set<number>());
  const insertedId = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastMode = useRef<AssistMode>('first_reply');
  const askedFirst = useRef(false);

  const conversationId = conv?.id ?? null;
  const canReply = Boolean(conv && conv.is_assignee && conv.can_write && conv.can_reply && !conv.investigate_mode);
  const humanReplied = humanHasReplied(messages);
  const available = enabled && canReply;

  const send = useCallback((id: number, event: AssistEventInput) => {
    getAiApi()
      .assistEvent(id, event)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    assistEnabled(workspaceKey, controller.signal)
      .then((on) => {
        if (!controller.signal.aborted) setEnabled(on);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspaceKey]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const ask = useCallback(
    (mode: AssistMode, clicked = mode === 'on_demand') => {
      if (conversationId === null) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      lastMode.current = mode;
      setLoading(true);
      setNotice(null);
      // The automatic first reply never puts a message over what the agent is typing.
      const tell = (next: AssistNotice) => {
        if (clicked || draftRef.current.trim() === '') setNotice(next);
      };
      getAiApi()
        .suggestReply(conversationId, mode, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (res.status === 'off') {
            setEnabled(false);
            return;
          }
          // The first draft was asked too early: it is asked again when a transcript changes.
          if (mode === 'first_reply' && res.status === 'skipped' && res.reason === 'transcript_pending') {
            askedFirst.current = false;
          }
          if (res.status !== 'ready') {
            if (res.reason === 'no_kb_source') tell('no_source');
            else if (RETRYABLE.has(res.reason)) tell('error');
            else if (clicked) setNotice('unavailable');
            return;
          }
          setFeedback(null);
          // The agent asked (button) or nothing is typed yet: show it; otherwise hold it.
          if (clicked || draftRef.current.trim() === '') setVisible(res.suggestion);
          else setHeld(res.suggestion);
        })
        .catch(() => {
          if (!controller.signal.aborted) tell('error');
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    },
    [conversationId]
  );

  // The first-reply draft: once per conversation when the assigned agent has it open.
  const transcripts = messages
    .map((m) => (m.content_attributes?.omni_transcript as { status?: string } | undefined)?.status ?? '')
    .join();
  useEffect(() => {
    if (!available || humanReplied || askedFirst.current) return;
    askedFirst.current = true;
    ask('first_reply');
  }, [available, humanReplied, ask, transcripts]);

  // A first draft held or still being written is out of date once the customer writes again
  // or somebody replies. An on-demand request the agent clicked is left to finish.
  const dropFirstDraft = useCallback(() => {
    setHeld(null);
    if (lastMode.current !== 'first_reply') return;
    abortRef.current?.abort();
    setLoading(false);
  }, []);

  // After a reply (from any tab) only the button is offered.
  useEffect(() => {
    if (!humanReplied) return;
    dropFirstDraft();
    setVisible((v) => (v?.mode === 'first_reply' ? null : v));
  }, [humanReplied, dropFirstDraft]);

  useEffect(() => {
    if (onScreen && visible && !shownIds.current.has(visible.id)) {
      shownIds.current.add(visible.id);
      send(visible.id, { type: 'shown' });
    }
  }, [onScreen, visible, send]);

  const requestOnDemand = useCallback(() => {
    if (held) {
      setVisible(held);
      setHeld(null);
      return;
    }
    ask('on_demand');
  }, [held, ask]);

  const dismiss = useCallback(() => {
    // Closing while a draft is being written cancels it: the card must not come back.
    abortRef.current?.abort();
    setLoading(false);
    setVisible(null);
    setNotice(null);
  }, []);

  const lastCustomerId = messages.reduce((id, m) => (m.message_type === 'incoming' ? m.id : id), 0);
  const seenCustomerId = useRef(lastCustomerId);
  useEffect(() => {
    // 0 before the messages have loaded: their arrival is not a new message.
    if (seenCustomerId.current !== 0 && seenCustomerId.current !== lastCustomerId) dropFirstDraft();
    seenCustomerId.current = lastCustomerId;
  }, [lastCustomerId, dropFirstDraft]);

  const retry = useCallback(() => ask(lastMode.current, true), [ask]);

  const insert = useCallback((): string | null => {
    if (!visible) return null;
    insertedId.current = visible.id;
    send(visible.id, { type: 'inserted' });
    setVisible(null);
    return visible.text;
  }, [visible, send]);

  const giveFeedback = useCallback(
    (value: 'up' | 'down') => {
      if (!visible) return;
      const next = feedback === value ? null : value;
      setFeedback(next);
      send(visible.id, { type: 'feedback', value: next });
    },
    [visible, feedback, send]
  );

  const reportSent = useCallback(
    (text: string) => {
      // The agent has answered: any draft, held or still being written, is out of date.
      dismiss();
      setHeld(null);
      const id = insertedId.current;
      if (id === null) return;
      insertedId.current = null;
      send(id, { type: 'sent', text });
    },
    [send, dismiss]
  );

  return {
    available,
    visible: available ? visible : null,
    loading,
    notice,
    retry,
    feedback,
    requestOnDemand,
    dismiss,
    insert,
    giveFeedback,
    reportSent,
  };
}
