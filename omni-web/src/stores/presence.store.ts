import { create } from 'zustand';
import type {
  AgentPresenceState,
  AgentStateRecord,
  AgentWorkgroupReadinessItem,
  NotReadyReasonItem,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';
import { followRoom } from '@/stores/roomSubscription';
import { startHeartbeatTicker } from '@/stores/heartbeatTicker';

export interface PresenceState {
  state: AgentPresenceState;
  notReadyReasonId: number | null;
  notReadyReasonName: string | null;
  since: string | null;
  reasons: NotReadyReasonItem[];
  workgroups: AgentWorkgroupReadinessItem[];
  loaded: boolean;
  updating: boolean;
  presenceCableConnected: boolean;
  load: () => Promise<void>;
  setState: (
    nextState: AgentPresenceState,
    reasonId?: number | null,
    options?: { confirmRelease?: boolean }
  ) => Promise<void>;
  toggleWorkgroupReadiness: (workgroupId: number, ready: boolean) => Promise<void>;
  applyRemoteStateEvent: (data: Record<string, unknown>) => void;
  sendHeartbeat: () => Promise<void>;
  startHeartbeat: (intervalMs?: number) => void;
  stopHeartbeat: () => void;
  connectPresenceCable: () => void;
  disconnectPresenceCable: () => void;
  reset: () => void;
}

/** Stops the running heartbeat (worker or page timer and the visibility listener). */
let heartbeatTimer: (() => void) | null = null;
let presenceSocket: WebSocket | null = null;
let stopRoom: (() => void) | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;

const calls = latestCalls();

export const usePresenceStore = create<PresenceState>((set, get) => {
  function stopHeartbeat(): void {
    if (heartbeatTimer !== null) {
      heartbeatTimer();
      heartbeatTimer = null;
    }
  }

  // The server marks an agent Disconnected after the Disconnect Timeout
  // (60 s by default) without a heartbeat and re-queues their chats, so the
  // beat must survive a hidden tab (old-phases review 1).
  function startHeartbeat(intervalMs = 15_000): void {
    stopHeartbeat();
    const beat = (): void => {
      void get().sendHeartbeat();
    };
    const stopTicker = startHeartbeatTicker(intervalMs, beat);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') beat();
    };
    const hasDocument = typeof document !== 'undefined';
    if (hasDocument) document.addEventListener('visibilitychange', onVisible);
    heartbeatTimer = () => {
      stopTicker();
      if (hasDocument) document.removeEventListener('visibilitychange', onVisible);
    };
  }

  function applyRecord(record: AgentStateRecord): void {
    set({
      state: record.state,
      notReadyReasonId: record.not_ready_reason_id,
      notReadyReasonName: record.not_ready_reason_name,
      since: record.since,
    });
    if (record.state === 'offline' || record.state === 'disconnected') {
      stopHeartbeat();
    }
  }

  function disconnectPresenceCable(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempt = 99;
    stopRoom?.();
    stopRoom = null;
    if (presenceSocket) {
      presenceSocket.onclose = null;
      presenceSocket.close();
      presenceSocket = null;
    }
    set({ presenceCableConnected: false });
  }

  function connectPresenceCable(): void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    const auth = useAuthStore.getState();
    if (!auth.user?.pubsub_token || !auth.user.chatwoot_user_id || !auth.activeWorkspace?.id) return;
    if (
      presenceSocket &&
      (presenceSocket.readyState === WebSocket.OPEN ||
        presenceSocket.readyState === WebSocket.CONNECTING)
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
      presenceSocket = ws;
      const room = followRoom(
        ws,
        (event, data) => {
          if (event === 'omni.agent_state.changed') get().applyRemoteStateEvent(data);
        },
        (live) => {
          set({ presenceCableConnected: live });
          // The state may have been changed by somebody else before the stream ran.
          if (live) void get().load();
        },
        'state'
      );

      ws.onopen = () => {
        if (presenceSocket !== ws) return;
        reconnectAttempt = 0;
        room.open();
      };

      ws.onmessage = (ev) => room.receive(ev.data);

      stopRoom = room.stop;
      ws.onclose = () => {
        room.stop();
        if (presenceSocket !== ws) return;
        set({ presenceCableConnected: false });
        presenceSocket = null;
        if (reconnectAttempt < 5) {
          const delay = Math.min(30_000, 1500 * 2 ** reconnectAttempt);
          reconnectAttempt += 1;
          reconnectTimer = setTimeout(() => connectPresenceCable(), delay);
        }
      };
    } catch {
      set({ presenceCableConnected: false });
    }
  }

  return {
    state: 'offline',
    notReadyReasonId: null,
    notReadyReasonName: null,
    since: null,
    reasons: [],
    workgroups: [],
    loaded: false,
    updating: false,
    presenceCableConnected: false,

    applyRemoteStateEvent: (data: Record<string, unknown>) => {
      const auth = useAuthStore.getState();
      const eventUserId = data.user_id !== undefined ? Number(data.user_id) : null;
      if (
        eventUserId !== null &&
        auth.user?.chatwoot_user_id &&
        eventUserId !== auth.user.chatwoot_user_id
      ) {
        return;
      }

      const nextState = String(data.state || '') as AgentPresenceState;
      if (!['ready', 'not_ready', 'offline', 'disconnected'].includes(nextState)) return;

      set((prev) => ({
        state: nextState,
        notReadyReasonId:
          data.not_ready_reason_id !== undefined && data.not_ready_reason_id !== null
            ? Number(data.not_ready_reason_id)
            : null,
        notReadyReasonName:
          typeof data.not_ready_reason_name === 'string' ? data.not_ready_reason_name : null,
        since: typeof data.since === 'string' ? data.since : prev.since,
      }));

      if (nextState === 'offline' || nextState === 'disconnected') {
        stopHeartbeat();
      } else if (heartbeatTimer === null) {
        startHeartbeat();
      }
    },

    load: async () => {
      const auth = useAuthStore.getState();
      if (!auth.isAuthenticated) return;
      const current = calls.begin('load');
      try {
        const res = await auth.api.getMyAgentState();
        if (!current() || !res?.agent_state) return;
        applyRecord(res.agent_state);
        set({
          reasons: Array.isArray(res.not_ready_reasons) ? res.not_ready_reasons : [],
          workgroups: Array.isArray(res.workgroups) ? res.workgroups : [],
          loaded: true,
        });
        if (res.agent_state.state === 'ready' || res.agent_state.state === 'not_ready') {
          startHeartbeat();
        }
      } catch {
        // Keep graceful offline fallback if presence API is temporarily unreachable
      }
    },

    setState: async (
      nextState: AgentPresenceState,
      reasonId: number | null = null,
      options: { confirmRelease?: boolean } = {}
    ) => {
      const auth = useAuthStore.getState();
      const current = calls.begin('save');
      set({ updating: true });
      try {
        // The server answers 409 (open conversations) to a plain "offline";
        // the caller confirms with the agent and retries with confirmRelease.
        const res = await auth.api.updateMyAgentState({
          state: nextState,
          not_ready_reason_id: nextState === 'not_ready' ? reasonId : null,
          ...(options.confirmRelease ? { confirm_release: true } : {}),
        });
        if (!current()) return;
        applyRecord(res.agent_state);
        set({ workgroups: res.workgroups });
        if (res.agent_state.state === 'ready' || res.agent_state.state === 'not_ready') {
          startHeartbeat();
        }
      } finally {
        if (current()) set({ updating: false });
      }
    },

    toggleWorkgroupReadiness: async (workgroupId: number, ready: boolean) => {
      const auth = useAuthStore.getState();
      const current = calls.begin('save');
      set({ updating: true });
      try {
        const res = await auth.api.updateMyAgentState({
          workgroup_readiness: { [String(workgroupId)]: ready },
        });
        if (!current()) return;
        applyRecord(res.agent_state);
        set({ workgroups: res.workgroups });
      } finally {
        if (current()) set({ updating: false });
      }
    },

    sendHeartbeat: async () => {
      const auth = useAuthStore.getState();
      const currentState = get().state;
      if (!auth.isAuthenticated || (currentState !== 'ready' && currentState !== 'not_ready')) {
        return;
      }
      try {
        const current = calls.begin('heartbeat');
        const res = await auth.api.sendAgentHeartbeat();
        if (current()) applyRecord(res.agent_state);
      } catch {
        // Heartbeat failure is silently retried on next tick; server timeout handles disconnect
      }
    },

    startHeartbeat,
    stopHeartbeat,
    connectPresenceCable,
    disconnectPresenceCable,

    reset: () => {
      calls.forget();
      stopHeartbeat();
      disconnectPresenceCable();
      set({
        state: 'offline',
        notReadyReasonId: null,
        notReadyReasonName: null,
        since: null,
        reasons: [],
        workgroups: [],
        loaded: false,
        updating: false,
        presenceCableConnected: false,
      });
    },
  };
});

registerStoreReset(() => usePresenceStore.getState().reset());
