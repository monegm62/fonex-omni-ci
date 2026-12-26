import { create } from 'zustand';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';
import type {
  ChannelSummary,
  ConversationLabelItem,
  MonitorCadenceInfo,
  MonitorInteractionRow,
  MonitorMemberRow,
  MonitorOverviewCounts,
  MonitorStatusKey,
  MonitorWorkgroupRow,
  WorkgroupSummary,
  WorkspaceMemberOption,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export type MonitorTab = 'workgroups' | 'members' | 'interactions';

const EMPTY_OVERVIEW: MonitorOverviewCounts = {
  all: 0,
  with_operator: 0,
  queued: 0,
  pending: 0,
  active: 0,
  snoozed: 0,
  resolved: 0,
};

interface MonitorState {
  activeTab: MonitorTab;
  overview: MonitorOverviewCounts;
  cadence: MonitorCadenceInfo | null;
  filteredByAssigned: boolean;
  overviewLoading: boolean;
  /** The last reading of a table failed: what it shows is not the truth. */
  failed: Record<MonitorTab | 'overview', boolean>;

  // Tab 1: Workgroups
  workgroups: MonitorWorkgroupRow[];
  workgroupsTotal: number;
  workgroupsLoading: boolean;
  wgSearch: string;
  wgMedia: string;
  wgSortBy: string;
  wgSortDir: 'asc' | 'desc';

  // Tab 2: Members
  members: MonitorMemberRow[];
  membersTotal: number;
  membersLoading: boolean;
  memberSearch: string;
  memberMedia: string;
  memberGroupId: string;
  memberSortBy: string;
  memberSortDir: 'asc' | 'desc';

  // Tab 3: Interactions
  interactions: MonitorInteractionRow[];
  interactionsTotal: number;
  interactionsPage: number;
  interactionsPerPage: number;
  interactionsLoading: boolean;
  intSearch: string;
  intMedia: string;
  intChannelId: string;
  intGroupId: string;
  intMemberId: string;
  intStatus: MonitorStatusKey | '';
  intLabel: string;
  intSortBy: string;
  intSortDir: 'asc' | 'desc';

  // Dropdown catalogs
  channels: ChannelSummary[];
  labels: ConversationLabelItem[];
  catalogWorkgroups: WorkgroupSummary[];
  catalogMembers: WorkspaceMemberOption[];

  // Live WebSocket & Clock Offset
  wsConnected: boolean;
  lastUpdatedAt: string | null;
  serverClockOffsetMs: number;
  nowMs: number;

  // Setters
  setActiveTab: (tab: MonitorTab) => void;
  setWgSearch: (val: string) => void;
  setWgMedia: (val: string) => void;
  setMemberSearch: (val: string) => void;
  setMemberMedia: (val: string) => void;
  setMemberGroupId: (val: string) => void;
  setIntSearch: (val: string) => void;
  setIntMedia: (val: string) => void;
  setIntChannelId: (val: string) => void;
  setIntGroupId: (val: string) => void;
  setIntMemberId: (val: string) => void;
  setIntStatus: (val: MonitorStatusKey | '') => void;
  setIntLabel: (val: string) => void;
  setInteractionsPage: (page: number) => void;

  // Actions
  syncClockOffset: (computedAtIso: string | null | undefined) => void;
  elapsedSince: (iso: string | null | undefined, fallbackSec?: number) => number;
  startClock: () => void;
  stopClock: () => void;
  loadCatalogs: () => Promise<void>;
  fetchOverview: () => Promise<void>;
  fetchWorkgroups: () => Promise<void>;
  fetchMembers: () => Promise<void>;
  fetchInteractions: () => Promise<void>;
  fetchActiveTab: () => Promise<void>;
  refreshAll: () => Promise<void>;
  clearWorkgroupFilters: () => Promise<void>;
  clearMemberFilters: () => Promise<void>;
  clearInteractionFilters: () => Promise<void>;
  toggleWorkgroupSort: (column: string) => Promise<void>;
  toggleMemberSort: (column: string) => Promise<void>;
  toggleInteractionSort: (column: string) => Promise<void>;
  openInteractionsWithFilter: (opts: {
    status?: MonitorStatusKey | '';
    workgroupId?: number | string;
    assigneeId?: number | string;
  }) => Promise<void>;
  openMembersForWorkgroup: (workgroupId: number) => Promise<void>;
  setMemberOffline: (userId: number) => Promise<void>;
  resolveInteraction: (id: number) => Promise<void>;
  transferInteraction: (
    id: number,
    payload: { target_type: 'agent' | 'workgroup'; target_id: number; note?: string }
  ) => Promise<void>;
  handleCableEvent: (eventName: string, payload: Record<string, unknown>) => void;
  connectMonitorCable: () => void;
  disconnectMonitorCable: () => void;
  reset: () => void;
}

let clockTimer: ReturnType<typeof setInterval> | null = null;
let dirtyDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
// Review of phases 4-6, Must fix 1: the cable session (between connect and
// disconnect) follows the renewed login token, polls while not live and
// never stops reconnecting.
let cableActive = false;
let subscribedIdentifier: string | null = null;
let wasLive = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let stopTokenWatch: (() => void) | null = null;

export const MONITOR_POLL_INTERVAL_MS = 30_000;
const RECONNECT_BASE_MS = 1500;
const RECONNECT_MAX_MS = 30_000;

function monitorIdentifier(): string | null {
  const auth = useAuthStore.getState();
  const token = auth.accessToken;
  const accountId = auth.activeWorkspace?.id;
  if (!token || !accountId) return null;
  return JSON.stringify({ channel: 'Omni::MonitorChannel', token, account_id: accountId });
}

function initialDataState() {
  return {
    activeTab: 'workgroups' as MonitorTab,
    overview: { ...EMPTY_OVERVIEW },
    cadence: null as MonitorCadenceInfo | null,
    filteredByAssigned: false,
    overviewLoading: false,
    failed: { overview: false, workgroups: false, members: false, interactions: false },

    workgroups: [] as MonitorWorkgroupRow[],
    workgroupsTotal: 0,
    workgroupsLoading: false,
    wgSearch: '',
    wgMedia: '',
    wgSortBy: 'name',
    wgSortDir: 'asc' as 'asc' | 'desc',

    members: [] as MonitorMemberRow[],
    membersTotal: 0,
    membersLoading: false,
    memberSearch: '',
    memberMedia: '',
    memberGroupId: '',
    memberSortBy: 'name',
    memberSortDir: 'asc' as 'asc' | 'desc',

    interactions: [] as MonitorInteractionRow[],
    interactionsTotal: 0,
    interactionsPage: 1,
    interactionsPerPage: 25,
    interactionsLoading: false,
    intSearch: '',
    intMedia: '',
    intChannelId: '',
    intGroupId: '',
    intMemberId: '',
    intStatus: '' as MonitorStatusKey | '',
    intLabel: '',
    intSortBy: 'last_activity_at',
    intSortDir: 'desc' as 'asc' | 'desc',

    channels: [] as ChannelSummary[],
    labels: [] as ConversationLabelItem[],
    catalogWorkgroups: [] as WorkgroupSummary[],
    catalogMembers: [] as WorkspaceMemberOption[],

    wsConnected: false,
    lastUpdatedAt: null as string | null,
    serverClockOffsetMs: 0,
    nowMs: Date.now(),
  };
}

const calls = latestCalls();

export const useMonitorStore = create<MonitorState>((set, get) => {
  function scheduleDirtyRefresh(): void {
    if (dirtyDebounceTimer !== null) return;
    dirtyDebounceTimer = setTimeout(() => {
      dirtyDebounceTimer = null;
      void get().refreshAll();
    }, 250);
  }

  /** Subscribe the open socket with the current token (unsubscribing the old one). */
  function subscribeWithCurrentToken(): void {
    const ws = socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const identifier = monitorIdentifier();
    if (!identifier) return;
    if (subscribedIdentifier === identifier && get().wsConnected) return;
    if (subscribedIdentifier) {
      ws.send(JSON.stringify({ command: 'unsubscribe', identifier: subscribedIdentifier }));
    }
    subscribedIdentifier = identifier;
    set({ wsConnected: false });
    ws.send(JSON.stringify({ command: 'subscribe', identifier }));
  }

  function markNotLive(): void {
    if (get().wsConnected) wasLive = true;
    set({ wsConnected: false });
  }

  function markLive(): void {
    reconnectAttempt = 0;
    set({ wsConnected: true });
    // Rows may have changed while the stream was down: refetch once.
    if (wasLive) void get().refreshAll();
    wasLive = false;
  }

  function scheduleReconnect(): void {
    if (!cableActive || reconnectTimer !== null) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  }

  function openSocket(): void {
    if (!cableActive) return;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (!monitorIdentifier()) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const cableUrl =
      (import.meta.env.VITE_CABLE_URL as string | undefined) ||
      `${proto}//${window.location.host}/cable`;

    let ws: WebSocket;
    try {
      ws = new WebSocket(cableUrl);
    } catch {
      markNotLive();
      scheduleReconnect();
      return;
    }
    socket = ws;
    subscribedIdentifier = null;

    ws.onopen = () => {
      if (socket !== ws) return;
      subscribeWithCurrentToken();
    };

    ws.onmessage = (ev) => {
      if (socket !== ws) return;
      try {
        const parsed = JSON.parse(String(ev.data)) as {
          type?: string;
          message?: {
            event?: string;
            data?: Record<string, unknown>;
            payload?: Record<string, unknown>;
          };
        };
        if (parsed.type === 'ping' || parsed.type === 'welcome') return;
        if (parsed.type === 'confirm_subscription') {
          markLive();
          return;
        }
        if (parsed.type === 'reject_subscription') {
          markNotLive();
          return;
        }
        if (!parsed.message?.event) return;
        get().handleCableEvent(
          parsed.message.event,
          parsed.message.payload || parsed.message.data || {}
        );
      } catch {
        // Ignore malformed ActionCable frame
      }
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      subscribedIdentifier = null;
      markNotLive();
      scheduleReconnect();
    };
  }

  return {
    ...initialDataState(),

    setActiveTab: (activeTab) => set({ activeTab }),
    setWgSearch: (wgSearch) => set({ wgSearch }),
    setWgMedia: (wgMedia) => set({ wgMedia }),
    setMemberSearch: (memberSearch) => set({ memberSearch }),
    setMemberMedia: (memberMedia) => set({ memberMedia }),
    setMemberGroupId: (memberGroupId) => set({ memberGroupId }),
    setIntSearch: (intSearch) => set({ intSearch }),
    setIntMedia: (intMedia) => set({ intMedia }),
    setIntChannelId: (intChannelId) => set({ intChannelId }),
    setIntGroupId: (intGroupId) => set({ intGroupId }),
    setIntMemberId: (intMemberId) => set({ intMemberId }),
    setIntStatus: (intStatus) => set({ intStatus }),
    setIntLabel: (intLabel) => set({ intLabel }),
    setInteractionsPage: (interactionsPage) => set({ interactionsPage }),

    syncClockOffset: (computedAtIso) => {
      if (!computedAtIso) return;
      const parsed = Date.parse(computedAtIso);
      if (Number.isNaN(parsed)) return;
      set({
        serverClockOffsetMs: parsed - Date.now(),
        lastUpdatedAt: computedAtIso,
      });
    },

    elapsedSince: (iso, fallbackSec = 0) => {
      if (!iso) return Math.max(0, Math.floor(fallbackSec));
      const startMs = Date.parse(iso);
      if (Number.isNaN(startMs)) return Math.max(0, Math.floor(fallbackSec));
      const { nowMs, serverClockOffsetMs } = get();
      return Math.max(0, Math.floor((nowMs + serverClockOffsetMs - startMs) / 1000));
    },

    startClock: () => {
      if (clockTimer !== null) return;
      set({ nowMs: Date.now() });
      clockTimer = setInterval(() => {
        set({ nowMs: Date.now() });
      }, 1000);
    },

    stopClock: () => {
      if (clockTimer !== null) {
        clearInterval(clockTimer);
        clockTimer = null;
      }
    },

    loadCatalogs: async () => {
      const current = calls.begin('catalogs');
      const api = useAuthStore.getState().api;
      const [chRes, lcRes, wgRes, memRes] = await Promise.allSettled([
        api.listChannels({ per_page: 100 }),
        api.getLivechatSettings(),
        api.listWorkgroups(),
        api.listWorkspaceMembers(),
      ]);
      const patch: Partial<MonitorState> = {};
      if (chRes.status === 'fulfilled') patch.channels = chRes.value.channels;
      if (lcRes.status === 'fulfilled') patch.labels = lcRes.value.labels;
      if (wgRes.status === 'fulfilled') patch.catalogWorkgroups = wgRes.value.workgroups;
      if (memRes.status === 'fulfilled') patch.catalogMembers = memRes.value.members;
      if (current()) set(patch);
    },

    fetchOverview: async () => {
      const current = calls.begin('overview');
      set({ overviewLoading: true });
      try {
        const res = await useAuthStore.getState().api.getMonitorOverview();
        if (!current()) return;
        set({
          overview: res.overview,
          cadence: res.meta.cadence,
          filteredByAssigned: res.meta.filtered_by_assigned,
        });
        get().syncClockOffset(res.meta.computed_at);
        set((state) => ({ failed: { ...state.failed, overview: false } }));
      } catch {
        if (current()) set((state) => ({ failed: { ...state.failed, overview: true } }));
      } finally {
        if (current()) set({ overviewLoading: false });
      }
    },

    fetchWorkgroups: async () => {
      const current = calls.begin('workgroups');
      set({ workgroupsLoading: true });
      try {
        const { wgSearch, wgMedia, wgSortBy, wgSortDir } = get();
        const res = await useAuthStore.getState().api.listMonitorWorkgroups({
          q: wgSearch || undefined,
          media_kind: wgMedia || undefined,
          sort_by: wgSortBy,
          sort_dir: wgSortDir,
        });
        if (!current()) return;
        set({
          workgroups: res.workgroups,
          workgroupsTotal: res.meta.total,
          filteredByAssigned: res.meta.filtered_by_assigned,
        });
        get().syncClockOffset(res.meta.computed_at);
        set((state) => ({ failed: { ...state.failed, workgroups: false } }));
      } catch {
        if (current()) set((state) => ({ failed: { ...state.failed, workgroups: true } }));
      } finally {
        if (current()) set({ workgroupsLoading: false });
      }
    },

    fetchMembers: async () => {
      const current = calls.begin('members');
      set({ membersLoading: true });
      try {
        const { memberSearch, memberMedia, memberGroupId, memberSortBy, memberSortDir } = get();
        const res = await useAuthStore.getState().api.listMonitorMembers({
          q: memberSearch || undefined,
          media_kind: memberMedia || undefined,
          workgroup_id: memberGroupId || undefined,
          sort_by: memberSortBy,
          sort_dir: memberSortDir,
        });
        if (!current()) return;
        set({
          members: res.members,
          membersTotal: res.meta.total,
          filteredByAssigned: res.meta.filtered_by_assigned,
        });
        get().syncClockOffset(res.meta.computed_at);
        set((state) => ({ failed: { ...state.failed, members: false } }));
      } catch {
        if (current()) set((state) => ({ failed: { ...state.failed, members: true } }));
      } finally {
        if (current()) set({ membersLoading: false });
      }
    },

    fetchInteractions: async () => {
      const current = calls.begin('interactions');
      set({ interactionsLoading: true });
      try {
        const {
          intSearch,
          intMedia,
          intChannelId,
          intGroupId,
          intMemberId,
          intStatus,
          intLabel,
          intSortBy,
          intSortDir,
          interactionsPage,
          interactionsPerPage,
        } = get();
        const res = await useAuthStore.getState().api.listMonitorInteractions({
          q: intSearch || undefined,
          media_kind: intMedia || undefined,
          channel_id: intChannelId || undefined,
          workgroup_id: intGroupId || undefined,
          assignee_id: intMemberId || undefined,
          status: intStatus || undefined,
          label: intLabel || undefined,
          sort_by: intSortBy,
          sort_dir: intSortDir,
          page: interactionsPage,
          per_page: interactionsPerPage,
        });
        if (!current()) return;
        set({
          interactions: res.interactions,
          interactionsTotal: res.meta.total,
          interactionsPage: res.meta.page,
          filteredByAssigned: res.meta.filtered_by_assigned,
        });
        get().syncClockOffset(res.meta.computed_at);
        set((state) => ({ failed: { ...state.failed, interactions: false } }));
      } catch {
        if (current()) set((state) => ({ failed: { ...state.failed, interactions: true } }));
      } finally {
        if (current()) set({ interactionsLoading: false });
      }
    },

    fetchActiveTab: async () => {
      const tab = get().activeTab;
      if (tab === 'workgroups') {
        await get().fetchWorkgroups();
      } else if (tab === 'members') {
        await get().fetchMembers();
      } else {
        await get().fetchInteractions();
      }
    },

    refreshAll: async () => {
      await Promise.all([get().fetchOverview(), get().fetchActiveTab()]);
    },

    clearWorkgroupFilters: () => {
      set({ wgSearch: '', wgMedia: '' });
      return get().fetchWorkgroups();
    },

    clearMemberFilters: () => {
      set({ memberSearch: '', memberMedia: '', memberGroupId: '' });
      return get().fetchMembers();
    },

    clearInteractionFilters: () => {
      set({
        intSearch: '',
        intMedia: '',
        intChannelId: '',
        intGroupId: '',
        intMemberId: '',
        intStatus: '',
        intLabel: '',
        interactionsPage: 1,
      });
      return get().fetchInteractions();
    },

    toggleWorkgroupSort: (column) => {
      const { wgSortBy, wgSortDir } = get();
      if (wgSortBy === column) {
        set({ wgSortDir: wgSortDir === 'asc' ? 'desc' : 'asc' });
      } else {
        set({ wgSortBy: column, wgSortDir: column === 'name' ? 'asc' : 'desc' });
      }
      return get().fetchWorkgroups();
    },

    toggleMemberSort: (column) => {
      const { memberSortBy, memberSortDir } = get();
      if (memberSortBy === column) {
        set({ memberSortDir: memberSortDir === 'asc' ? 'desc' : 'asc' });
      } else {
        set({ memberSortBy: column, memberSortDir: column === 'name' ? 'asc' : 'desc' });
      }
      return get().fetchMembers();
    },

    toggleInteractionSort: (column) => {
      const { intSortBy, intSortDir } = get();
      if (intSortBy === column) {
        set({ intSortDir: intSortDir === 'asc' ? 'desc' : 'asc', interactionsPage: 1 });
      } else {
        set({ intSortBy: column, intSortDir: 'desc', interactionsPage: 1 });
      }
      return get().fetchInteractions();
    },

    openInteractionsWithFilter: async (opts) => {
      set({
        activeTab: 'interactions',
        intSearch: '',
        intMedia: '',
        intChannelId: '',
        intLabel: '',
        intStatus: opts.status ?? '',
        intGroupId: opts.workgroupId ? String(opts.workgroupId) : '',
        intMemberId: opts.assigneeId ? String(opts.assigneeId) : '',
        interactionsPage: 1,
      });
      await get().fetchInteractions();
    },

    openMembersForWorkgroup: async (workgroupId) => {
      set({
        activeTab: 'members',
        memberSearch: '',
        memberMedia: '',
        memberGroupId: String(workgroupId),
      });
      await get().fetchMembers();
    },

    setMemberOffline: async (userId) => {
      await useAuthStore.getState().api.setAgentOffline(userId);
      await Promise.all([get().fetchOverview(), get().fetchMembers()]);
    },

    resolveInteraction: async (id) => {
      await useAuthStore.getState().api.resolveMonitorInteraction(id);
      await Promise.all([get().fetchOverview(), get().fetchInteractions()]);
    },

    transferInteraction: async (id, payload) => {
      await useAuthStore.getState().api.transferMonitorInteraction(id, payload);
      await Promise.all([get().fetchOverview(), get().fetchInteractions()]);
    },

    handleCableEvent: (eventName, payload) => {
      if (eventName === 'monitor.snapshot') {
        if (typeof payload.computed_at === 'string') {
          get().syncClockOffset(payload.computed_at);
        }
        if (payload.overview && typeof payload.overview === 'object') {
          set((state) => ({
            overview: payload.overview as MonitorOverviewCounts,
            failed: { ...state.failed, overview: false },
          }));
        }
        const st = get();
        const noWgFilters =
          !st.wgSearch.trim() && !st.wgMedia && st.wgSortBy === 'name' && st.wgSortDir === 'asc';
        if (Array.isArray(payload.workgroups) && noWgFilters) {
          const rows = payload.workgroups as MonitorWorkgroupRow[];
          set((state) => ({ workgroups: rows, workgroupsTotal: rows.length, failed: { ...state.failed, workgroups: false } }));
        } else if (st.activeTab === 'workgroups') {
          scheduleDirtyRefresh();
        }
        const noMemFilters =
          !st.memberSearch.trim() &&
          !st.memberMedia &&
          !st.memberGroupId &&
          st.memberSortBy === 'name' &&
          st.memberSortDir === 'asc';
        if (Array.isArray(payload.members) && noMemFilters) {
          const rows = payload.members as MonitorMemberRow[];
          set((state) => ({ members: rows, membersTotal: rows.length, failed: { ...state.failed, members: false } }));
        } else if (st.activeTab === 'members') {
          scheduleDirtyRefresh();
        }
        if (st.activeTab === 'interactions') {
          scheduleDirtyRefresh();
        }
      } else if (eventName === 'monitor.reauth_required') {
        // The server stopped the stream (token expired or access changed):
        // not live until a subscription with the current token is confirmed.
        markNotLive();
        const ws = socket;
        if (ws && ws.readyState === WebSocket.OPEN && subscribedIdentifier) {
          ws.send(JSON.stringify({ command: 'unsubscribe', identifier: subscribedIdentifier }));
          subscribedIdentifier = null;
        }
        subscribeWithCurrentToken();
      } else if (
        eventName === 'monitor.dirty' ||
        eventName === 'monitor.scope_changed' ||
        eventName === 'agent_state.changed' ||
        eventName.startsWith('queue.')
      ) {
        scheduleDirtyRefresh();
      }
    },

    connectMonitorCable: () => {
      if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
      if (!monitorIdentifier()) return;
      cableActive = true;
      if (stopTokenWatch === null) {
        // The OIDC silent renew replaces accessToken; follow it on the socket.
        stopTokenWatch = useAuthStore.subscribe((state, prev) => {
          if (state.accessToken && state.accessToken !== prev.accessToken) {
            subscribeWithCurrentToken();
          }
        });
      }
      if (pollTimer === null) {
        pollTimer = setInterval(() => {
          if (!get().wsConnected) void get().refreshAll();
        }, MONITOR_POLL_INTERVAL_MS);
      }
      openSocket();
    },

    disconnectMonitorCable: () => {
      cableActive = false;
      if (dirtyDebounceTimer !== null) {
        clearTimeout(dirtyDebounceTimer);
        dirtyDebounceTimer = null;
      }
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (stopTokenWatch !== null) {
        stopTokenWatch();
        stopTokenWatch = null;
      }
      reconnectAttempt = 0;
      subscribedIdentifier = null;
      wasLive = false;
      if (socket) {
        const prev = socket;
        socket = null;
        prev.close();
      }
      set({ wsConnected: false });
    },

    reset: () => {
      calls.forget();
      get().stopClock();
      get().disconnectMonitorCable();
      set(initialDataState());
    },
  };
});

registerStoreReset(() => useMonitorStore.getState().reset());
