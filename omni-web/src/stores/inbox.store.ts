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
  type SentimentOverrideValue,
  type WorkgroupSummary,
  type TransferAgent,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useMentionsStore } from '@/stores/mentions.store';
import { i18n } from '@/app/i18n';
import { usePushStore } from '@/stores/push.store';
import { registerStoreReset } from '@/stores/resetAllStores';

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
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let listRefreshTimer: ReturnType<typeof setTimeout> | null = null;
const typingTimers = new Map<number, ReturnType<typeof setTimeout>>();

/**
 * Cable events arrive for every conversation of every inbox the agent is in;
 * a burst is folded into one trailing list refetch at most every
 * LIST_REFRESH_DEBOUNCE_MS (old-phases review 2).
 */
export const LIST_REFRESH_DEBOUNCE_MS = 2_000;

/** A little longer than the sender's repeat (TYPING_REPEAT_MS in useTypingSignal). */
export const TYPING_EXPIRES_MS = 7_000;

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

  loadCatalogs: () => Promise<void>;
  loadTransferTargets: (conversationId: number) => Promise<void>;
  fetchConversations: (preserveSelection?: boolean) => Promise<void>;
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
  function scheduleListRefresh(): void {
    if (listRefreshTimer !== null) return;
    listRefreshTimer = setTimeout(() => {
      listRefreshTimer = null;
      void get().fetchConversations(true);
    }, LIST_REFRESH_DEBOUNCE_MS);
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
    const pubsubToken = auth.user?.pubsub_token;
    const userId = auth.user?.chatwoot_user_id;
    const accountId = auth.activeWorkspace?.id;
    if (!pubsubToken || !userId || !accountId) return;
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
      const identifier = JSON.stringify({
        channel: 'RoomChannel',
        pubsub_token: pubsubToken,
        user_id: userId,
        account_id: accountId,
      });

      ws.onopen = () => {
        if (socket !== ws) return;
        reconnectAttempt = 0;
        set({ cableConnected: true });
        ws.send(JSON.stringify({ command: 'subscribe', identifier }));
      };

      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as {
            type?: string;
            message?: { event?: string; data?: Record<string, unknown> };
          };
          if (parsed.type === 'ping' || !parsed.message?.event) return;
          get().handleCableEvent(parsed.message.event, parsed.message.data || {});
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (socket !== ws) return;
        set({ cableConnected: false });
        socket = null;
        if (reconnectAttempt < 5) {
          const delay = Math.min(30000, 1500 * 2 ** reconnectAttempt);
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

    selectedId: null,
    activeConversation: null,
    messages: [],
    events: [],
    detailLoading: false,
    detailError: null,

    panelCollapsed: false,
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
      set({ listLoading: true, listError: null });
      try {
        const s = get();
        const res = await useAuthStore.getState().api.listInboxConversations({
          scope: s.mode === 'ai_desktop' ? 'with_bot' : s.scope,
          mode: s.mode,
          channel_id: s.selectedChannelId || undefined,
          label: s.selectedLabel !== 'all' ? s.selectedLabel : undefined,
          q: s.searchQuery.trim() || undefined,
          sort: s.sort,
          page: s.page,
          per_page: 25,
          include_older: s.includeOlder,
          from_ads: s.fromAds || undefined,
          sla: s.slaFilter || undefined,
        });
        set((prev) => ({
          conversations: res.conversations,
          total: res.meta.total,
          scopeCounts: res.meta.scope_counts,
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
        set({
          listError: err instanceof Error ? err.message : 'Failed to load conversations',
        });
      } finally {
        set({ listLoading: false });
      }
    },

    selectConversation: async (id: number) => {
      if (get().activeConversation?.id !== id) clearTyping();
      set({ selectedId: id, detailLoading: true, detailError: null });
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
          messages: res.messages,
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
        if (active && active.display_id === convId) {
          void get().selectConversation(active.id);
        }
        // A message only changes the list when its conversation is listed;
        // assignment and status changes arrive as conversation.* events.
        if (get().conversations.some((item) => item.display_id === convId)) {
          scheduleListRefresh();
        }
      } else if (eventName === 'omni.conversation.changed') {
        // A Collaborator gets no payloads over the cable, only this note to refetch.
        const active = get().activeConversation;
        if (active && active.display_id === Number(data.conversation_id)) {
          void get().selectConversation(active.id);
        }
        scheduleListRefresh();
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
        // A filter or sort by due time can gain a conversation that is not listed yet.
        const { slaFilter, sort, conversations } = get();
        if (slaFilter || sort === 'sla_due' || conversations.some((item) => item.id === Number(data.id))) scheduleListRefresh();
      } else if (eventName === 'omni.mention.created') {
        void useMentionsStore.getState().load();
        usePushStore.getState().playChime();
      } else if (eventName === 'omni.agent_state.changed') {
        usePresenceStore.getState().applyRemoteStateEvent(data);
      } else if (
        eventName === 'conversation.created' ||
        eventName === 'conversation.updated' ||
        eventName === 'conversation.status_changed'
      ) {
        scheduleListRefresh();
      } else if (eventName === 'conversation.contact_changed') {
        // Two contacts were merged: the open conversation belongs to the surviving one now.
        scheduleListRefresh();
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
        selectedId: null,
        activeConversation: null,
        messages: [],
        events: [],
        detailLoading: false,
        detailError: null,
        panelCollapsed: false,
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
