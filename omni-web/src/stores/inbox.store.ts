import { create } from 'zustand';
import {
  type CannedResponseItem,
  type ChannelSummary,
  type ConversationLabelItem,
  type ConversationSentiment,
  type InboxAttachmentItem,
  type InboxConversationDetail,
  type InboxConversationEventItem,
  type InboxConversationSummary,
  type InboxMessageItem,
  type InboxScopeCounts,
  type InboxSessionItem,
  type InboxTicketItem,
  type MentionableMember,
  type SentimentOverrideValue,
  type WorkgroupSummary,
  type TransferAgent,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useMentionsStore } from '@/stores/mentions.store';
import { i18n } from '@/app/i18n';
import { narrowScreen, PANEL_CLOSED_UP_TO } from '@/app/narrow';
import { usePushStore } from '@/stores/push.store';
import { registerStoreReset } from '@/stores/resetAllStores';
import { followRoom } from '@/stores/roomSubscription';
import { HELD_ROWS, joinRows, LIST_ROWS, LiveList, type ListRow, type LiveChange, type LiveEvent } from '@/stores/liveList';

export type InboxMode = 'live' | 'investigate' | 'ai_desktop';
export type InboxScope =
  | 'my_assigned'
  | 'all_assigned'
  | 'my_snoozed'
  | 'all_snoozed'
  | 'unassigned'
  | 'my_resolved'
  | 'all_resolved'
  | 'with_bot'
  | 'all';
export type InboxSort = 'oldest_assigned' | 'newest_assigned' | 'latest_message' | 'highest_priority' | 'sla_due';
export interface TypingPerson {
  id: number;
  name: string;
}
export type Customer360Tab = 'profile' | 'sessions' | 'attachments' | 'tickets';

const EMPTY_COUNTS: InboxScopeCounts = {
  all: 0,
  my_assigned: 0,
  all_assigned: 0,
  my_snoozed: 0,
  all_snoozed: 0,
  unassigned: 0,
  my_resolved: 0,
  all_resolved: 0,
  with_bot: 0,
};

let socket: WebSocket | null = null;
let room: ReturnType<typeof followRoom> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let listRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const typingTimers = new Map<number, ReturnType<typeof setTimeout>>();

const live = new LiveList();
let listRequest = 0;
let listedAt = 0;
/** The filters of the rows on screen. */
let listedFor = '';
/** Rows a reload reads again for a reader who scrolled down. */
const RELOAD_ROWS = 4 * HELD_ROWS;
/** The next reload of the list also reads the open conversation. */
let reloadChat = false;
/** Messages the open conversation got while it was being read. */
let arrived: InboxMessageItem[] = [];
const drafts = new Map<number, Draft>();

/**
 * Live events change the list by themselves (LiveList). The server is asked again only after a lost
 * connection or an event that does not carry enough, never by 200 people in the same second.
 */
export const LIST_RELOAD_MIN_MS = 1_000;
export const LIST_RELOAD_SPREAD_MS = 5_000;
/** Between two reloads that events ask for. */
const LIST_RELOAD_GAP_MS = 15_000;
/** Conversations also leave the history window with time alone. */
const LIST_TOO_OLD_MS = 5 * 60_000;

/** A little longer than the sender's repeat (TYPING_REPEAT_MS in useTypingSignal). */
export const TYPING_EXPIRES_MS = 7_000;

/** What a person has begun to answer in one conversation. */
export interface Draft {
  tab: 'message' | 'whisper' | 'note';
  text: string;
  files: File[];
  mentions: MentionableMember[];
}

export interface InboxState {
  mode: InboxMode;
  scope: InboxScope;
  sort: InboxSort;
  selectedLabel: string;
  selectedChannelId: string;
  fromAds: boolean;
  searchQuery: string;
  includeOlder: boolean;
  page: number;
  slaFilter: '' | 'late' | 'due_soon';
  /** The workspace switch, as the last list said. */
  slaEnabled: boolean;

  conversations: InboxConversationSummary[];
  total: number;
  scopeCounts: InboxScopeCounts;
  historyCutoffAt: string | null;
  showAllFilters: boolean;
  showMetadata: boolean;
  showAggregatedSessions: boolean;
  listLoading: boolean;
  listError: string | null;
  /** Rows on screen: more after scrolling down. */
  shownRows: number;
  moreLoading: boolean;
  moreFailed: boolean;

  selectedId: number | null;
  activeConversation: InboxConversationDetail | null;
  messages: InboxMessageItem[];
  events: InboxConversationEventItem[];
  detailLoading: boolean;
  detailError: string | null;

  panelCollapsed: boolean;
  active360Tab: Customer360Tab;
  sessions: InboxSessionItem[];
  attachments: InboxAttachmentItem[];
  attachmentFilter: string;
  tickets: InboxTicketItem[];
  tabLoading: boolean;

  labels: ConversationLabelItem[];
  channels: ChannelSummary[];
  workgroups: WorkgroupSummary[];
  transferAgents: TransferAgent[];
  cannedResponses: CannedResponseItem[];

  cableConnected: boolean;
  /** Colleagues writing in the open conversation right now. */
  typing: TypingPerson[];

  draftOf: (conversationId: number) => Draft | undefined;
  /** An empty one is forgotten. Drafts end with the page, on sign-out and with a change of company. */
  keepDraft: (conversationId: number, draft: Draft) => void;
  loadCatalogs: () => Promise<void>;
  loadTransferTargets: (conversationId: number) => Promise<void>;
  fetchConversations: (preserveSelection?: boolean) => Promise<void>;
  /** The reader is near the end of the list. */
  showMoreRows: () => void;
  /** The reader is at the top of the list. */
  showFirstRows: () => void;
  loadNextPage: () => Promise<void>;
  selectConversation: (id: number) => Promise<void>;
  load360TabData: (tab: Customer360Tab) => Promise<void>;
  setMode: (nextMode: InboxMode) => void;
  sendMessage: (payload: {
    mode: 'message' | 'whisper' | 'note';
    content: string;
    attachments?: File[];
  }) => Promise<InboxMessageItem | null>;
  sendTemplate: (payload: {
    template_name: string;
    language?: string;
    body_params?: string[];
  }) => Promise<InboxMessageItem | null>;
  joinActive: () => Promise<void>;
  transferActive: (payload: {
    target_type: 'agent' | 'workgroup';
    target_id: number;
    note?: string;
  }) => Promise<void>;
  snoozeActive: (snoozedUntilIso: string) => Promise<void>;
  unsnoozeActive: () => Promise<void>;
  resolveActive: (ticket?: {
    subject: string;
    description_html?: string;
    ticket_type?: string;
    priority?: string;
    category?: string;
    due_at?: string | null;
    tags?: string[];
    custom_attributes?: Record<string, unknown>;
    pending_blob_signed_ids?: string[];
    attachments?: File[];
  }) => Promise<InboxTicketItem | undefined>;
  reopenActive: () => Promise<void>;
  updateActiveLabels: (slugs: string[]) => Promise<void>;
  updateActiveSentiment: (value: SentimentOverrideValue) => Promise<void>;
  updateActiveContact: (payload: {
    name?: string;
    email?: string | null;
    phone_number?: string | null;
    gender?: string | null;
    age?: string | number | null;
    preferred_language?: string | null;
    country?: string | null;
    tags?: string[];
    custom_attributes?: Record<string, unknown>;
  }) => Promise<void>;
  handleCableEvent: (eventName: string, data: Record<string, unknown>) => void;
  connectCable: () => void;
  disconnectCable: () => void;
  reset: () => void;
}

export const useInboxStore = create<InboxState>((set, get) => {
  function applyUpdatedConversation(updated: InboxConversationDetail): void {
    set((s) => ({
      activeConversation: updated,
      conversations: s.conversations.map((c) =>
        c.id === updated.id
          ? {
              ...c,
              status: updated.status,
              snoozed_until: updated.snoozed_until,
              assignee: updated.assignee,
              workgroup: updated.workgroup,
              labels: updated.labels,
              can_reply: updated.can_reply,
              is_bot_handled: updated.is_bot_handled,
              sla: updated.sla,
            }
          : c
      ),
    }));
  }

  // Trailing throttle, not a debounce: a pending refetch is kept (it runs after
  // this event anyway), so a steady stream of events cannot postpone it forever.
  function scheduleListRefresh(gapMs = 0, spreadMs = LIST_RELOAD_SPREAD_MS): void {
    if (listRefreshTimer !== null) return;
    const delay = LIST_RELOAD_MIN_MS + Math.random() * spreadMs;
    listRefreshTimer = setTimeout(() => {
      listRefreshTimer = null;
      void get().fetchConversations(true);
      const active = get().activeConversation;
      if (reloadChat && active) void get().selectConversation(active.id);
      reloadChat = false;
    }, Math.max(delay, listedAt + gapMs - Date.now()));
  }

  function listParams() {
    const s = get();
    return {
      scope: s.mode === 'ai_desktop' ? 'with_bot' : s.scope,
      mode: s.mode,
      channel_id: s.selectedChannelId || undefined,
      label: s.selectedLabel !== 'all' ? s.selectedLabel : undefined,
      q: s.searchQuery.trim() || undefined,
      sort: s.sort,
      page: s.page,
      per_page: HELD_ROWS,
      include_older: s.includeOlder,
      from_ads: s.fromAds || undefined,
      sla: s.slaFilter || undefined,
    };
  }

  function applyLive(event: LiveEvent): void {
    const { conversations, total, scopeCounts } = get();
    const before = { conversations, total, scopeCounts };
    const { data, short, unsure } = live.apply(before, event);
    if (data !== before) set(data);
    if (short || unsure || Date.now() - listedAt > LIST_TOO_OLD_MS) scheduleListRefresh(LIST_RELOAD_GAP_MS);
  }

  function isListed(displayId: number): boolean {
    return get().conversations.some((item) => item.display_id === displayId);
  }

  function withMessage(messages: InboxMessageItem[], added: InboxMessageItem): InboxMessageItem[] {
    if (messages.some((item) => item.id === added.id)) return messages;
    // A campaign's message is written down later than the answer to it.
    const at = messages.findIndex((item) => item.created_at > added.created_at);
    return at === -1 ? [...messages, added] : [...messages.slice(0, at), added, ...messages.slice(at)];
  }

  /** The open conversation takes a message from the event. False: more than a message changed, so read it again. */
  function takeMessage(data: Record<string, unknown>, active: InboxConversationDetail): boolean {
    const row = data.row as ListRow | undefined;
    const message = data.message as InboxMessageItem | null | undefined;
    if (
      !row ||
      !message ||
      message.message_type === 'activity' ||
      row.channel.kind.endsWith('_comments') ||
      active.last_event_id === undefined ||
      active.last_event_id !== (data.last_event_id ?? null) ||
      active.status !== row.status ||
      active.is_bot_handled !== row.is_bot_handled ||
      active.assignee?.id !== row.assignee?.id ||
      active.workgroup?.id !== row.workgroup?.id
    ) {
      return false;
    }
    arrived.push(message);
    set((s) => ({
      messages: withMessage(s.messages, message),
      activeConversation: s.activeConversation && {
        ...s.activeConversation,
        can_reply: row.can_reply,
        waiting_since: row.waiting_since,
        last_activity_at: row.last_activity_at,
        labels: row.labels,
        sla: row.sla,
      },
    }));
    if (message.attachments.length > 0 && get().active360Tab === 'attachments') void get().load360TabData('attachments');
    return true;
  }

  /** The assignee has the conversation open and there were unread messages before this one. */
  function readNow(active: InboxConversationDetail): boolean {
    const unread = get().conversations.find((item) => item.id === active.id)?.unread_count ?? 0;
    if (active.read_only || !active.is_assignee || unread === 0) return false;
    void useAuthStore.getState().api.markConversationRead(active.id).catch(() => undefined);
    return true;
  }

  function cancelListRefresh(): void {
    if (listRefreshTimer !== null) {
      clearTimeout(listRefreshTimer);
      listRefreshTimer = null;
    }
  }

  function setTyping(person: TypingPerson, typing: boolean): void {
    const timer = typingTimers.get(person.id);
    if (timer) clearTimeout(timer);
    typingTimers.delete(person.id);
    const others = get().typing.filter((p) => p.id !== person.id);
    set({ typing: typing ? [...others, person] : others });
    // The "stopped" signal can get lost (a closed laptop): it ends by itself.
    if (typing) typingTimers.set(person.id, setTimeout(() => setTyping(person, false), TYPING_EXPIRES_MS));
  }

  function clearTyping(): void {
    typingTimers.forEach((timer) => clearTimeout(timer));
    typingTimers.clear();
    if (get().typing.length > 0) set({ typing: [] });
  }

  function disconnectCable(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempt = 99;
    room?.stop();
    room = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
    set({ cableConnected: false });
  }

  function connectCable(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    const auth = useAuthStore.getState();
    if (!auth.user?.pubsub_token || !auth.user.chatwoot_user_id || !auth.activeWorkspace?.id) return;
    if (
      socket &&
      (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    reconnectAttempt = 0;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const cableUrl =
      (import.meta.env.VITE_CABLE_URL as string | undefined) ||
      `${proto}//${window.location.host}/cable`;

    try {
      const ws = new WebSocket(cableUrl);
      socket = ws;
      const stream = followRoom(
        ws,
        (event, data) => get().handleCableEvent(event, data),
        (isLive) => {
          set({ cableConnected: isLive });
          if (!isLive) return;
          // Messages may have come before the stream ran.
          const { activeConversation: active, selectedId } = get();
          if (active) void get().selectConversation(active.id);
          else if (selectedId) stream.say('look', { conversation_id: selectedId });
          scheduleListRefresh();
        }
      );

      ws.onopen = () => {
        if (socket !== ws) return;
        reconnectAttempt = 0;
        stream.open();
      };

      ws.onmessage = (ev) => stream.receive(ev.data);

      room = stream;
      ws.onclose = () => {
        stream.stop();
        if (socket !== ws) return;
        set({ cableConnected: false });
        socket = null;
        if (reconnectAttempt < 5) {
          // Everybody lost the connection at the same moment.
          const delay = Math.min(30000, 1500 * 2 ** reconnectAttempt) * (1 + Math.random() * 0.3);
          reconnectAttempt += 1;
          reconnectTimer = setTimeout(() => connectCable(), delay);
        }
      };
    } catch {
      set({ cableConnected: false });
    }
  }

  return {
    mode: 'live',
    scope: 'my_assigned',
    sort: 'latest_message',
    selectedLabel: 'all',
    selectedChannelId: '',
    fromAds: false,
    searchQuery: '',
    includeOlder: false,
    page: 1,
    slaFilter: '',
    slaEnabled: false,

    conversations: [],
    total: 0,
    scopeCounts: { ...EMPTY_COUNTS },
    historyCutoffAt: null,
    showAllFilters: true,
    showMetadata: true,
    showAggregatedSessions: true,
    listLoading: false,
    listError: null,
    shownRows: LIST_ROWS,
    moreLoading: false,
    moreFailed: false,

    selectedId: null,
    activeConversation: null,
    messages: [],
    events: [],
    detailLoading: false,
    detailError: null,

    panelCollapsed: narrowScreen(PANEL_CLOSED_UP_TO),
    active360Tab: 'profile',
    sessions: [],
    attachments: [],
    attachmentFilter: 'all',
    tickets: [],
    tabLoading: false,

    labels: [],
    channels: [],
    workgroups: [],
    transferAgents: [],
    cannedResponses: [],

    cableConnected: false,
    typing: [],

    draftOf: (conversationId) => drafts.get(conversationId),
    keepDraft: (conversationId, draft) => {
      if (draft.text || draft.files.length > 0) drafts.set(conversationId, draft);
      else drafts.delete(conversationId);
    },

    loadCatalogs: async () => {
      const api = useAuthStore.getState().api;
      const [livechatRes, chRes, cannedRes] = await Promise.allSettled([
        api.getLivechatSettings(),
        api.listChannels({ per_page: 100 }),
        api.listCannedResponses(),
      ]);
      set((s) => ({
        labels: livechatRes.status === 'fulfilled' ? livechatRes.value.labels : s.labels,
        channels: chRes.status === 'fulfilled' ? chRes.value.channels : s.channels,
        cannedResponses:
          cannedRes.status === 'fulfilled' ? cannedRes.value.canned_responses : s.cannedResponses,
      }));
    },

    loadTransferTargets: async (conversationId) => {
      const api = useAuthStore.getState().api;
      set({ transferAgents: [] }); // the list belongs to one conversation
      const [wgRes, agentsRes] = await Promise.allSettled([
        api.listWorkgroups(),
        api.listTransferAgents(conversationId),
      ]);
      set((s) => ({
        workgroups: wgRes.status === 'fulfilled' ? wgRes.value.workgroups : s.workgroups,
        transferAgents: agentsRes.status === 'fulfilled' ? agentsRes.value.agents : [],
      }));
    },

    fetchConversations: async (preserveSelection = true) => {
      const s = get();
      const params = listParams();
      const filters = JSON.stringify(params);
      const again = filters === listedFor;
      const depth = again ? Math.min(s.shownRows, RELOAD_ROWS) : LIST_ROWS;
      set({ listLoading: true, listError: null, shownRows: depth, moreLoading: false, moreFailed: false });
      listRequest += 1;
      const request = listRequest;
      live.begin();
      try {
        const api = useAuthStore.getState().api;
        const res = await api.listInboxConversations(params);
        // The filter was changed meanwhile: the newer request answers for it.
        if (request !== listRequest) return;
        let rows = res.conversations;
        // The reader keeps the place in the list: the pages scrolled through are read again too.
        for (let last = rows; last.length >= HELD_ROWS && rows.length < depth; ) {
          const after = last[last.length - 1].cursor;
          if (!after) break;
          last = (await api.listInboxConversations({ ...params, after })).conversations;
          if (request !== listRequest) return;
          rows = joinRows(rows, last);
        }
        listedAt = Date.now();
        listedFor = filters;
        const list = live.loaded({ ...res, conversations: rows }, {
          me: useAuthStore.getState().user?.chatwoot_user_id ?? null,
          channelId: s.selectedChannelId,
          label: s.selectedLabel,
          query: s.searchQuery.trim(),
          fromAds: s.fromAds,
          sla: res.meta.sla_enabled ? s.slaFilter : '',
          sort: s.sort,
          includeOlder: s.includeOlder,
        });
        set((prev) => ({
          ...list,
          historyCutoffAt: res.meta.history_cutoff_at,
          showAllFilters: res.meta.show_all_filters,
          showMetadata: res.meta.show_metadata,
          showAggregatedSessions: res.meta.show_aggregated_sessions,
          slaEnabled: res.meta.sla_enabled === true,
          ...(!preserveSelection && res.conversations.length === 0
            ? { selectedId: null, activeConversation: null, messages: [], events: [] }
            : { selectedId: prev.selectedId }),
        }));
      } catch (err) {
        if (request !== listRequest) return;
        live.failed();
        // Rows of another filter would pass for the answer to this one.
        if (!again) {
          live.reset();
          listedFor = '';
        }
        set({
          ...(again ? {} : { conversations: [], total: 0 }),
          listError: err instanceof Error ? err.message : 'Failed to load conversations',
        });
      } finally {
        if (request === listRequest) set({ listLoading: false });
      }
    },

    showMoreRows: () => {
      const { conversations, shownRows, moreFailed } = get();
      const shown = conversations.length > shownRows ? shownRows + LIST_ROWS : shownRows;
      if (shown !== shownRows) set({ shownRows: shown });
      // One step ahead of the reader.
      if (!moreFailed && conversations.length < shown + LIST_ROWS) void get().loadNextPage();
    },

    showFirstRows: () => {
      const { conversations, total, scopeCounts, shownRows, moreLoading } = get();
      if (moreLoading || shownRows === LIST_ROWS) return;
      set({ ...live.onlyFirst({ conversations, total, scopeCounts }), shownRows: LIST_ROWS });
    },

    loadNextPage: async () => {
      const held = get();
      const after = held.conversations[held.conversations.length - 1]?.cursor;
      if (held.listLoading || held.listError || held.moreLoading || !live.more || !after) return;
      const request = listRequest;
      set({ moreLoading: true, moreFailed: false });
      live.beginPage();
      try {
        const res = await useAuthStore.getState().api.listInboxConversations({ ...listParams(), after });
        if (request !== listRequest) return;
        const { conversations, total, scopeCounts } = get();
        set({ ...live.page({ conversations, total, scopeCounts }, res.conversations), moreLoading: false });
      } catch {
        if (request !== listRequest) return;
        live.failed();
        set({ moreLoading: false, moreFailed: true });
      }
    },

    selectConversation: async (id: number) => {
      if (get().activeConversation?.id !== id) clearTyping();
      set({ selectedId: id, detailLoading: true, detailError: null });
      arrived = [];
      room?.say('look', { conversation_id: id });
      try {
        const api = useAuthStore.getState().api;
        const res = await api.getInboxConversation(id, { mode: get().mode });
        // Another conversation was opened meanwhile: this answer must not bring the old one back.
        if (get().selectedId !== id) return;
        const listItem = get().conversations.find((c) => c.id === id);
        const shouldMarkRead =
          !res.conversation.read_only &&
          res.conversation.is_assignee &&
          Boolean(listItem && listItem.unread_count > 0);

        set((s) => ({
          activeConversation: res.conversation,
          messages: arrived.filter((item) => item.conversation_id === id).reduce(withMessage, res.messages),
          events: res.events,
          conversations: shouldMarkRead
            ? s.conversations.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c))
            : s.conversations,
        }));

        if (shouldMarkRead) {
          void api.markConversationRead(id).catch(() => undefined);
        }

        if (get().active360Tab !== 'profile') {
          await get().load360TabData(get().active360Tab);
        }
      } catch (err) {
        set({
          detailError: err instanceof Error ? err.message : 'Failed to load conversation',
        });
      } finally {
        if (get().selectedId === id) set({ detailLoading: false });
      }
    },

    load360TabData: async (tab: Customer360Tab) => {
      set({ active360Tab: tab });
      const conv = get().activeConversation;
      if (!conv || tab === 'profile') return;

      set({ tabLoading: true });
      try {
        const api = useAuthStore.getState().api;
        if (tab === 'sessions') {
          const res = await api.listConversationSessions(conv.id);
          set({ sessions: res.sessions });
        } else if (tab === 'attachments') {
          const res = await api.listConversationAttachments(conv.id, get().attachmentFilter);
          set({ attachments: res.attachments });
        } else if (tab === 'tickets') {
          const contactId = conv.contact?.id;
          const res = await api.listTickets(
            contactId ? { contact_id: contactId } : { conversation_id: conv.id }
          );
          set({ tickets: res.tickets });
        }
      } finally {
        set({ tabLoading: false });
      }
    },

    setMode: (nextMode: InboxMode) => {
      set((s) => {
        let nextScope = s.scope;
        if (nextMode === 'ai_desktop') {
          nextScope = 'with_bot';
        } else if (nextMode === 'investigate' && s.scope === 'my_assigned') {
          nextScope = 'all_assigned';
        } else if (nextMode === 'live' && s.scope === 'with_bot') {
          nextScope = 'my_assigned';
        }
        return { mode: nextMode, scope: nextScope, page: 1 };
      });
    },

    sendMessage: async (payload) => {
      const conv = get().activeConversation;
      if (!conv) return null;
      const res = await useAuthStore.getState().api.sendInboxMessage(conv.id, payload);
      set((s) => ({
        messages: s.messages.some((m) => m.id === res.message.id)
          ? s.messages
          : [...s.messages, res.message],
        conversations: !res.message.private
          ? s.conversations.map((item) =>
              item.id === conv.id
                ? {
                    ...item,
                    last_message: {
                      id: res.message.id,
                      content: res.message.content,
                      has_attachment: res.message.attachments.length > 0,
                      message_type: res.message.message_type,
                      created_at: res.message.created_at,
                    },
                    last_activity_at: res.message.created_at,
                    waiting_since: null,
                  }
                : item
            )
          : s.conversations,
      }));
      return res.message;
    },

    sendTemplate: async (payload) => {
      const conv = get().activeConversation;
      if (!conv) return null;
      const res = await useAuthStore.getState().api.sendWhatsappTemplate(conv.id, payload);
      set((s) => ({
        messages: s.messages.some((m) => m.id === res.message.id)
          ? s.messages
          : [...s.messages, res.message],
      }));
      return res.message;
    },

    joinActive: async () => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.joinConversation(conv.id);
      applyUpdatedConversation(res.conversation);
      set((s) => ({ events: [...s.events, res.event] }));
      await get().fetchConversations(true);
    },

    transferActive: async (payload) => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.transferConversation(conv.id, payload);
      applyUpdatedConversation(res.conversation);
      set((s) => ({ events: [...s.events, res.event] }));
      await get().fetchConversations(true);
    },

    snoozeActive: async (snoozedUntilIso: string) => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.snoozeConversation(conv.id, snoozedUntilIso);
      applyUpdatedConversation(res.conversation);
      set((s) => ({ events: [...s.events, res.event] }));
      await get().fetchConversations(true);
    },

    unsnoozeActive: async () => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.unsnoozeConversation(conv.id);
      applyUpdatedConversation(res.conversation);
      await get().fetchConversations(true);
    },

    resolveActive: async (ticket) => {
      const conv = get().activeConversation;
      if (!conv) return undefined;
      const res = await useAuthStore.getState().api.resolveConversation(conv.id, ticket);
      applyUpdatedConversation(res.conversation);
      if (res.ticket) {
        set((s) => ({
          tickets: [res.ticket!, ...s.tickets.filter((item) => item.id !== res.ticket!.id)],
        }));
      }
      await get().fetchConversations(true);
      return res.ticket;
    },

    reopenActive: async () => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.reopenConversation(conv.id);
      applyUpdatedConversation(res.conversation);
      await get().fetchConversations(true);
    },

    updateActiveLabels: async (slugs: string[]) => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.updateConversationLabels(conv.id, slugs);
      applyUpdatedConversation(res.conversation);
    },

    updateActiveSentiment: async (value: SentimentOverrideValue) => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.updateConversationSentiment(conv.id, value);
      set((s) => ({
        activeConversation:
          s.activeConversation?.id === conv.id
            ? { ...s.activeConversation, sentiment: res.sentiment }
            : s.activeConversation,
        conversations: s.conversations.map((item) =>
          item.id === conv.id ? { ...item, sentiment: res.sentiment } : item
        ),
      }));
    },

    updateActiveContact: async (payload) => {
      const conv = get().activeConversation;
      if (!conv) return;
      const res = await useAuthStore.getState().api.updateConversationContact(conv.id, payload);
      set((s) => ({
        activeConversation: s.activeConversation
          ? { ...s.activeConversation, contact: res.contact }
          : null,
        conversations: s.conversations.map((item) =>
          item.id === conv.id
            ? {
                ...item,
                contact: {
                  id: res.contact.id,
                  name: res.contact.name,
                  email: res.contact.email,
                  phone_number: res.contact.phone_number,
                  initials: res.contact.initials,
                },
              }
            : item
        ),
      }));
    },

    handleCableEvent: (eventName: string, data: Record<string, unknown>) => {
      // The stream belongs to the person, who may work in several companies.
      const company = useAuthStore.getState().activeWorkspace?.id;
      if (data.account_id !== undefined && company !== undefined && Number(data.account_id) !== company) return;
      if (eventName === 'message.created') {
        // The cable's conversation_id is Chatwoot's display id.
        const convId = Number(data.conversation_id);
        const msgType = Number(data.message_type);
        const isIncoming = data.message_type === 'incoming' || msgType === 0;
        if (isIncoming) {
          const senderObj = data.sender as { name?: string } | undefined;
          usePushStore.getState().pushLiveNotification({
            title: senderObj?.name || 'New customer message',
            body: String(data.content || ''),
            displayId: Number.isFinite(convId) ? convId : undefined,
          });
        }
        const active = get().activeConversation;
        const isOpen = active?.display_id === convId;
        const row = data.row as ListRow | undefined;
        let read = false;
        const message = data.message as InboxMessageItem | null | undefined;
        // Its conversation is still loading while another one is shown.
        if (message && message.conversation_id === get().selectedId && !isOpen) arrived.push(message);
        if (active && isOpen) {
          if (takeMessage(data, active)) read = readNow(active);
          else void get().selectConversation(active.id);
        }
        if (row) applyLive({ row: read ? { ...row, unread_count: 0 } : row });
        else if (isListed(convId)) scheduleListRefresh();
      } else if (eventName === 'omni.conversation.changed') {
        // No content: a Collaborator gets only this note, and so does a person who may no longer open the conversation.
        const active = get().activeConversation;
        if (data.conversation_id === undefined) {
          // This person's rights changed, or many conversations did.
          reloadChat = true;
          scheduleListRefresh();
          return;
        }
        const displayId = Number(data.conversation_id);
        if (active && active.display_id === displayId) void get().selectConversation(active.id);
        if (data.open_only === true) return;
        // For a Collaborator every change is such a note: about as soon as before.
        if (useAuthStore.getState().role === 'collaborator') scheduleListRefresh(0, 2_000);
        else applyLive({ gone: displayId, at: data.at as number | undefined });
      } else if (eventName === 'message.updated') {
        // Phase 7 voice add-on: a voice note's transcript (or its pending /
        // failed state) arrives as an update of the open conversation's message.
        const convId = Number(data.conversation_id);
        const messageId = Number(data.id);
        const { activeConversation: active, selectedId, detailLoading, messages } = get();
        if (!active || active.display_id !== convId) return;
        const attrs =
          data.content_attributes && typeof data.content_attributes === 'object'
            ? (data.content_attributes as Record<string, unknown>)
            : null;
        set((state) => ({
          messages: state.messages.map((item) =>
            item.id === messageId
              ? {
                  ...item,
                  content: typeof data.content === 'string' ? data.content : item.content,
                  status: typeof data.status === 'string' ? data.status : item.status,
                  content_attributes: attrs ?? item.content_attributes,
                  external_error: attrs
                    ? typeof attrs.external_error === 'string'
                      ? attrs.external_error
                      : null
                    : item.external_error,
                }
              : item
          ),
        }));
        // A quick refusal can beat the send response, or be overwritten by a refetch in flight.
        if (
          data.status === 'failed' &&
          selectedId === active.id &&
          (detailLoading || messages.every((item) => item.id < messageId))
        ) {
          void get().selectConversation(active.id);
        }
      } else if (eventName === 'omni.conversation.sentiment_updated') {
        const displayId = Number(data.conversation_id);
        const convDbId = Number(data.id);
        const nextSentiment = (data.sentiment ?? null) as ConversationSentiment | null;
        set((s) => ({
          activeConversation:
            s.activeConversation &&
            (s.activeConversation.display_id === displayId ||
              (Number.isFinite(convDbId) && s.activeConversation.id === convDbId))
              ? { ...s.activeConversation, sentiment: nextSentiment }
              : s.activeConversation,
          conversations: s.conversations.map((item) =>
            item.display_id === displayId || (Number.isFinite(convDbId) && item.id === convDbId)
              ? { ...item, sentiment: nextSentiment }
              : item
          ),
        }));
      } else if (eventName === 'omni.conversation.typing') {
        const person = data.user as TypingPerson | undefined;
        if (person && get().activeConversation?.id === Number(data.id)) {
          setTyping({ id: person.id, name: person.name }, data.typing === true);
        }
      } else if (eventName === 'omni.sla.changed') {
        if (data.notify === true) {
          usePushStore.getState().pushLiveNotification({
            title: i18n.t(data.level === 'late' ? 'sla.badge.late' : 'sla.badge.dueSoon'),
            body: `#${data.conversation_id} · ${String(data.policy ?? '')}`,
            displayId: Number(data.conversation_id),
          });
        }
        if (data.row) applyLive({ row: data.row as ListRow });
      } else if (eventName === 'omni.mention.created') {
        void useMentionsStore.getState().load();
        usePushStore.getState().playChime();
      } else if (eventName === 'omni.agent_state.changed') {
        usePresenceStore.getState().applyRemoteStateEvent(data);
      } else if (
        eventName === 'conversation.created' ||
        eventName === 'conversation.updated' ||
        eventName === 'omni.inbox.row'
      ) {
        if (data.row) applyLive({ row: data.row as ListRow, change: data.change as LiveChange | undefined });
        else scheduleListRefresh(LIST_RELOAD_GAP_MS);
      } else if (eventName === 'contact.updated') {
        const { id, name, email, phone_number } = data as { id: number; name: string | null; email: string | null; phone_number: string | null };
        const shown = name?.trim() || 'Visitor';
        const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
        const initials = words.slice(0, 2).map((word) => Array.from(word)[0].toUpperCase()).join('') || 'U';
        if (get().conversations.some((item) => item.contact?.id === id)) {
          set((s) => ({
            conversations: s.conversations.map((item) =>
              item.contact?.id === id ? { ...item, contact: { ...item.contact, name: shown, email, phone_number, initials } } : item
            ),
          }));
        }
        const open = get().activeConversation;
        if (open?.contact?.id === id) void get().selectConversation(open.id);
      } else if (eventName === 'conversation.contact_changed') {
        // Two contacts were merged: the open conversation belongs to the surviving one now.
        if (data.row) applyLive({ row: data.row as ListRow });
        else scheduleListRefresh(LIST_RELOAD_GAP_MS);
        const open = get().activeConversation;
        if (open && open.display_id === Number(data.id)) void get().selectConversation(open.id);
      }
    },

    connectCable,
    disconnectCable,

    reset: () => {
      cancelListRefresh();
      disconnectCable();
      clearTyping();
      live.reset();
      listRequest += 1;
      listedAt = 0;
      listedFor = '';
      reloadChat = false;
      arrived = [];
      drafts.clear();
      set({
        mode: 'live',
        scope: 'my_assigned',
        sort: 'latest_message',
        selectedLabel: 'all',
        selectedChannelId: '',
        fromAds: false,
        searchQuery: '',
        includeOlder: false,
        page: 1,
        slaFilter: '',
        slaEnabled: false,
        conversations: [],
        total: 0,
        scopeCounts: { ...EMPTY_COUNTS },
        historyCutoffAt: null,
        showAllFilters: true,
        showMetadata: true,
        showAggregatedSessions: true,
        listLoading: false,
        listError: null,
        shownRows: LIST_ROWS,
        moreLoading: false,
        moreFailed: false,
        selectedId: null,
        activeConversation: null,
        messages: [],
        events: [],
        detailLoading: false,
        detailError: null,
        panelCollapsed: narrowScreen(PANEL_CLOSED_UP_TO),
        active360Tab: 'profile',
        sessions: [],
        attachments: [],
        attachmentFilter: 'all',
        tickets: [],
        tabLoading: false,
        labels: [],
        channels: [],
        workgroups: [],
        transferAgents: [],
        cannedResponses: [],
        cableConnected: false,
      });
    },
  };
});

registerStoreReset(() => useInboxStore.getState().reset());
