import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getAiApi,
  type AssistEventInput,
  type AssistMode,
  type AssistSuggestion,
  type WebSearchResult,
} from '@/app/aiApi';
import type { WebSearchNotice } from '@/modules/inbox/WebSearchCard';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';

/**
 * Agent Assist (Phase 7 add-on, wayfinder #26). Owner rules:
 * - the first-reply draft is asked for when the assigned agent opens (or joins) the conversation;
 * - after the first agent reply only the on-demand "Suggest reply" button;
 * - (2026-12-23) with "Auto-suggestions" On for the conversation (Off by default) every new
 *   customer message gets one suggestion, after a short pause for bursts, without "no source";
 * - a draft never covers text the agent typed: it is held, and the button shows it;
 * - nothing is inserted until the agent clicks Insert; nothing is ever sent by Assist.
 * A failing status check means "no Assist" (the composer works exactly as before); a failing
 * suggestion offers Retry.
 */

/** Why there is no draft to show. */
export type AssistNotice =
  | 'no_source'
  | 'no_kb_sources'
  | 'no_agent_desktop_sources'
  | 'transcript_pending'
  | 'unavailable'
  | 'error'
  | string;
const NO_SOURCE_REASONS = new Set(['no_kb_source', 'no_kb_sources', 'no_agent_desktop_sources']);
/** `unavailable` reasons another try can fix. */
const RETRYABLE = new Set(['provider_error', 'no_provider', 'busy']);

/** Customers often send several messages in a row: wait for the last one. */
const AUTO_DEBOUNCE_MS = 1500;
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
  noticeSourceId: number | null;
  noticeQuiet: boolean;
  /** "Auto-suggestions" for this conversation; null until it is read. */
  auto: boolean | null;
  toggleAuto: () => void;
  retry: () => void;
  feedback: 'up' | 'down' | null;
  requestOnDemand: () => void;
  dismiss: () => void;
  /** Returns the text to insert and records the insert. */
  insert: () => string | null;
  giveFeedback: (value: 'up' | 'down') => void;
  /** Call with the sent text after a Messages-tab send. */
  reportSent: (text: string) => void;
  /** Q2 web search state and actions. */
  webSearch: {
    available: boolean;
    open: boolean;
    query: string;
    preparing: boolean;
    searching: boolean;
    result: WebSearchResult | null;
    notice: WebSearchNotice | null;
    openEditor: () => void;
    setQuery: (value: string) => void;
    submit: () => void;
    dismiss: () => void;
  };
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
  const [noticeSourceId, setNoticeSourceId] = useState<number | null>(null);
  const [noticeQuiet, setNoticeQuiet] = useState(false);
  // Kept with its suggestion: the same cached draft coming back keeps the thumb.
  const [rated, setRated] = useState<{ id: number; value: 'up' | 'down' | null } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const shownIds = useRef(new Set<number>());
  const insertedId = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastMode = useRef<AssistMode>('first_reply');
  const askedFirst = useRef(false);
  const [auto, setAuto] = useState<boolean | null>(null);
  const autoRef = useRef(auto);
  autoRef.current = auto;
  /** A save of the switch is under way: clicks and reads wait for it. */
  const saving = useRef(false);
  /** Counts saves: a read that started before one is out of date. */
  const saves = useRef(0);
  /** The customer message an automatic suggestion was asked (or cancelled) for. */
  const askedAuto = useRef(0);
  /** "Still transcribing": the transcripts as they were when asked, to ask again once they change. */
  const [early, setEarly] = useState<{ at: string } | null>(null);
  const transcripts = messages
    .map((m) => (m.content_attributes?.omni_transcript as { status?: string } | undefined)?.status ?? '')
    .join();
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;
  const again = early !== null && early.at !== transcripts;
  const autoFlight = useRef(false);
  /** The request in flight is automatic: no loading card, it may well end in no card at all. */
  const [quiet, setQuiet] = useState(false);
  const [webSearchAvailable, setWebSearchAvailable] = useState(false);
  const [autoWebSearchAvailable, setAutoWebSearchAvailable] = useState(false);
  const autoWebSearchRef = useRef(false);
  autoWebSearchRef.current = autoWebSearchAvailable;
  const autoSearchedMsg = useRef(0);
  const [webOpen, setWebOpen] = useState(false);
  const [webQuery, setWebQuery] = useState('');
  const [webPreparing, setWebPreparing] = useState(false);
  const [webSearching, setWebSearching] = useState(false);
  const [webResult, setWebResult] = useState<WebSearchResult | null>(null);
  const [webNotice, setWebNotice] = useState<WebSearchNotice | null>(null);
  const webAbortRef = useRef<AbortController | null>(null);

  const conversationId = conv?.id ?? null;
  const canReply = Boolean(conv && conv.is_assignee && conv.can_write && conv.can_reply && !conv.investigate_mode);
  const humanReplied = humanHasReplied(messages);
  const available = enabled && canReply;
  const lastCustomerId = messages.reduce((id, m) => (m.message_type === 'incoming' ? m.id : id), 0);
  const lastReplyId = messages.reduce((id, m) => (humanHasReplied([m]) ? m.id : id), 0);
  const lastCustomerRef = useRef(lastCustomerId);
  lastCustomerRef.current = lastCustomerId;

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
  useEffect(() => () => webAbortRef.current?.abort(), []);

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    getAiApi()
      .webSearchStatus(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setWebSearchAvailable(Boolean(res.enabled && res.supported));
          setAutoWebSearchAvailable(Boolean(res.enabled && res.supported && res.auto_enabled));
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [available, workspaceKey]);

  const openWebEditor = useCallback(() => {
    if (conversationId === null) return;
    webAbortRef.current?.abort();
    const controller = new AbortController();
    webAbortRef.current = controller;
    setWebOpen(true);
    setWebResult(null);
    setWebNotice(null);
    setWebPreparing(true);
    getAiApi()
      .prepareWebSearch(conversationId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.status === 'ready') setWebQuery(res.query);
        else setWebQuery('');
      })
      .catch(() => {
        if (!controller.signal.aborted) setWebQuery('');
      })
      .finally(() => {
        if (!controller.signal.aborted) setWebPreparing(false);
      });
  }, [conversationId]);

  const submitWebSearch = useCallback(() => {
    const trimmed = webQuery.trim();
    if (conversationId === null || !trimmed) return;
    webAbortRef.current?.abort();
    const controller = new AbortController();
    webAbortRef.current = controller;
    setWebSearching(true);
    setWebNotice(null);
    getAiApi()
      .runWebSearch(conversationId, trimmed, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.status === 'ready') {
          setWebResult(res.result);
          setWebOpen(false);
        } else if (res.status === 'no_source') {
          setWebNotice('no_source');
        } else if (res.status === 'unavailable' && res.reason === 'cost_cap') {
          setWebNotice('cost_cap');
        } else {
          setWebNotice('unavailable');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setWebNotice('error');
      })
      .finally(() => {
        if (!controller.signal.aborted) setWebSearching(false);
      });
  }, [conversationId, webQuery]);

  const dismissWebSearch = useCallback(() => {
    webAbortRef.current?.abort();
    setWebOpen(false);
    setWebPreparing(false);
    setWebSearching(false);
    setWebResult(null);
    setWebNotice(null);
  }, []);

  const ask = useCallback(
    (mode: AssistMode, clicked = mode === 'on_demand', automatic = false) => {
      if (conversationId === null) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      lastMode.current = mode;
      autoFlight.current = automatic;
      setQuiet(automatic);
      setEarly(null);
      const askedAt = transcriptsRef.current;
      setLoading(true);
      setNotice(null);
      setNoticeSourceId(null);
      setNoticeQuiet(false);
      // The automatic first reply never puts a message over what the agent is typing.
      const tell = (next: AssistNotice, sourceId: number | null = null, isQuiet = false) => {
        if (clicked || draftRef.current.trim() === '') {
          setNotice(next);
          setNoticeSourceId(sourceId);
          setNoticeQuiet(isQuiet);
        }
      };
      getAiApi()
        .suggestReply(conversationId, mode, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (res.status === 'off') {
            setEnabled(false);
            return;
          }
          // C4: transcript_pending auto-retries when transcript arrives (both on click and auto).
          if (res.status === 'skipped' && res.reason === 'transcript_pending') {
            setEarly({ at: askedAt });
            tell('transcript_pending', null, automatic);
            return;
          }
          if (res.status !== 'ready') {
            if (NO_SOURCE_REASONS.has(res.reason)) {
              const mapped = res.reason === 'no_kb_source' ? 'no_source' : res.reason;
              tell(mapped, res.first_source_id ?? null, automatic);
              // C5: if automatic web search is On, run once per customer message without a click.
              if (
                automatic &&
                autoWebSearchRef.current &&
                autoSearchedMsg.current !== lastCustomerRef.current
              ) {
                autoSearchedMsg.current = lastCustomerRef.current;
                webAbortRef.current?.abort();
                const wCtrl = new AbortController();
                webAbortRef.current = wCtrl;
                setWebSearching(true);
                void getAiApi()
                  .prepareWebSearch(conversationId, wCtrl.signal)
                  .then((prep) => {
                    if (wCtrl.signal.aborted || prep.status !== 'ready' || !prep.query.trim()) {
                      return null;
                    }
                    return getAiApi().runWebSearch(conversationId, prep.query.trim(), wCtrl.signal, true);
                  })
                  .then((wRes) => {
                    if (!wRes || wCtrl.signal.aborted) return;
                    if (wRes.status === 'ready') setWebResult(wRes.result);
                  })
                  .catch(() => undefined)
                  .finally(() => {
                    if (!wCtrl.signal.aborted) setWebSearching(false);
                  });
              }
            } else if (RETRYABLE.has(res.reason)) {
              tell(res.reason);
            } else if (clicked) {
              setNotice(res.reason || 'unavailable');
              setNoticeSourceId(res.first_source_id ?? null);
              setNoticeQuiet(false);
            }
            return;
          }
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
  useEffect(() => {
    // Waits for the switch: On, the automatic suggestion below takes this draft's place.
    if (!available || auto === null || humanReplied || (askedFirst.current && !again)) return;
    askedFirst.current = true;
    if (!auto) ask('first_reply');
  }, [available, auto, humanReplied, again, ask]);

  /** Reads the stored switch and says whether it is On (what is shown, when it cannot tell). */
  const readAuto = useCallback(async (): Promise<boolean> => {
    if (conversationId !== null && !saving.current) {
      const at = saves.current;
      try {
        const res = await getAiApi().assistAuto(conversationId);
        if (at === saves.current) {
          setAuto(res.on === true);
          return res.on === true;
        }
      } catch {
        setAuto((was) => was ?? false);
      }
    }
    return autoRef.current === true;
  }, [conversationId]);

  // Read on opening and on return to the tab (another tab or device may change it).
  useEffect(() => {
    if (!available) return;
    const load = () => void readAuto();
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [available, readAuto]);

  // Off (here or elsewhere): an automatic request still being written is not wanted.
  useEffect(() => {
    if (auto !== false || !autoFlight.current) return;
    abortRef.current?.abort();
    setLoading(false);
  }, [auto]);

  // One suggestion for the newest unanswered customer message. The server keeps it per
  // message, so asking again (reopening the conversation) costs nothing.
  useEffect(() => {
    if (!available || auto !== true || lastCustomerId <= lastReplyId) return;
    const asked = () => askedAuto.current === lastCustomerId && !again;
    if (asked()) return;
    let stale = false;
    const timer = setTimeout(() => {
      // Turned Off on another device meanwhile? Then nothing is asked.
      void readAuto().then((on) => {
        if (stale || !on || asked()) return;
        askedAuto.current = lastCustomerId;
        ask('on_demand', false, true);
      });
    }, AUTO_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [available, auto, lastCustomerId, lastReplyId, ask, readAuto, again, transcripts]);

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
    // A first draft by what was asked (a reused on-demand one) or by what it is (brought back
    // by the button).
    const first = lastMode.current === 'first_reply';
    setVisible((v) => (first || v?.mode === 'first_reply' ? null : v));
  }, [humanReplied, dropFirstDraft]);

  useEffect(() => {
    if (onScreen && visible && !shownIds.current.has(visible.id)) {
      shownIds.current.add(visible.id);
      send(visible.id, { type: 'shown' });
    }
  }, [onScreen, visible, send]);

  const requestOnDemand = useCallback(() => {
    askedAuto.current = lastCustomerRef.current;
    if (held) {
      setVisible(held);
      setHeld(null);
      return;
    }
    ask('on_demand');
  }, [held, ask]);

  const clear = useCallback(() => {
    // Closing while a draft is being written cancels it: the card must not come back.
    abortRef.current?.abort();
    setLoading(false);
    setVisible(null);
    setNotice(null);
    setNoticeSourceId(null);
    setNoticeQuiet(false);
    setEarly(null);
  }, []);

  const dismiss = useCallback(() => {
    askedAuto.current = lastCustomerRef.current;
    clear();
  }, [clear]);

  const seen = useRef({ customer: lastCustomerId, reply: lastReplyId });
  useEffect(() => {
    const before = seen.current;
    seen.current = { customer: lastCustomerId, reply: lastReplyId };
    // 0 before the messages have loaded: their arrival is not a new message.
    if (before.customer === 0) return;
    const written = before.customer !== lastCustomerId;
    const replied = before.reply !== lastReplyId;
    if (written || replied) {
      // H8b: any running or finished web search belongs to the previous turn — abort and clear.
      dismissWebSearch();
    }
    if (autoRef.current && (written || replied)) {
      // With the switch On, whatever was drafted before is out of date.
      setHeld(null);
      clear();
    } else if (written) dropFirstDraft();
  }, [lastCustomerId, lastReplyId, clear, dropFirstDraft, dismissWebSearch]);

  const toggleAuto = useCallback(() => {
    // One save at a time: an Off overtaking a slow On would leave the row On.
    if (conversationId === null || auto === null || saving.current) return;
    const next = !auto;
    saving.current = true;
    saves.current += 1;
    if (next) askedAuto.current = 0;
    setAuto(next);
    getAiApi()
      .setAssistAuto(conversationId, next)
      .catch(() => setAuto(!next))
      .finally(() => {
        saving.current = false;
      });
  }, [conversationId, auto]);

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
      const next = rated?.id === visible.id && rated.value === value ? null : value;
      setRated({ id: visible.id, value: next });
      send(visible.id, { type: 'feedback', value: next });
    },
    [visible, rated, send]
  );

  const reportSent = useCallback(
    (text: string) => {
      // The agent has answered: any draft or web search, held or still running, is out of date.
      dismiss();
      dismissWebSearch();
      setHeld(null);
      const id = insertedId.current;
      if (id === null) return;
      insertedId.current = null;
      send(id, { type: 'sent', text });
    },
    [send, dismiss, dismissWebSearch]
  );

  return {
    available,
    visible: available ? visible : null,
    loading: loading && !quiet,
    notice,
    noticeSourceId,
    noticeQuiet,
    auto,
    toggleAuto,
    retry,
    feedback: visible && rated?.id === visible.id ? rated.value : null,
    requestOnDemand,
    dismiss,
    insert,
    giveFeedback,
    reportSent,
    webSearch: {
      available: available && webSearchAvailable,
      open: webOpen,
      query: webQuery,
      preparing: webPreparing,
      searching: webSearching,
      result: webResult,
      notice: webNotice,
      openEditor: openWebEditor,
      setQuery: setWebQuery,
      submit: submitWebSearch,
      dismiss: dismissWebSearch,
    },
  };
}
