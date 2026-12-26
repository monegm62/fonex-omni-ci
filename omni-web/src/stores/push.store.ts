import { create } from 'zustand';
import { useAuthStore } from '@/stores/auth.store';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';

export type BrowserPushPermission = 'default' | 'granted' | 'denied' | 'unsupported';

export interface LiveNotificationEntry {
  id: string;
  title: string;
  body: string;
  displayId?: number;
  createdAt: string;
  read: boolean;
}

const SOUND_STORAGE_KEY = 'fonex_omni_notification_sound';

function loadSoundPreference(): boolean {
  if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
    return true;
  }
  const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
  return saved === null ? true : saved === 'true';
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface PushState {
  permission: BrowserPushPermission;
  subscribed: boolean;
  busy: boolean;
  soundEnabled: boolean;
  notifications: LiveNotificationEntry[];
  unreadCount: number;
  refreshPermission: () => void;
  syncExistingSubscription: () => Promise<void>;
  enablePush: () => Promise<boolean>;
  disablePush: () => Promise<void>;
  toggleSound: () => void;
  playChime: () => void;
  pushLiveNotification: (entry: Omit<LiveNotificationEntry, 'id' | 'createdAt' | 'read'>) => void;
  markAllRead: () => void;
  reset: () => void;
}

const calls = latestCalls();

export const usePushStore = create<PushState>((set, get) => ({
  permission: 'default',
  subscribed: false,
  busy: false,
  soundEnabled: loadSoundPreference(),
  notifications: [],
  unreadCount: 0,

  refreshPermission: () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      set({ permission: 'unsupported' });
      return;
    }
    set({ permission: window.Notification.permission as BrowserPushPermission });
  },

  syncExistingSubscription: async () => {
    get().refreshPermission();
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL || '/app/');
      if (!reg || !('pushManager' in reg)) return;
      const existing = await reg.pushManager.getSubscription();
      set({ subscribed: Boolean(existing) });
    } catch {
      set({ subscribed: false });
    }
  },

  enablePush: async () => {
    const current = calls.begin('push');
    get().refreshPermission();
    if (
      get().permission === 'unsupported' ||
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator)
    ) {
      return false;
    }
    set({ busy: true });
    try {
      const result = await window.Notification.requestPermission();
      set({ permission: result as BrowserPushPermission });
      if (result !== 'granted') {
        set({ subscribed: false });
        return false;
      }

      const base = import.meta.env.BASE_URL || '/app/';
      const reg = await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
      const { api } = useAuthStore.getState();
      const { public_key: vapidKey } = await api.getVapidPublicKey();
      if (!vapidKey) return false;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const appServerKey = urlBase64ToUint8Array(vapidKey);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKey.buffer as ArrayBuffer,
        });
      }

      const p256dh = arrayBufferToBase64(sub.getKey('p256dh'));
      const authKey = arrayBufferToBase64(sub.getKey('auth'));
      await api.savePushSubscription({
        endpoint: sub.endpoint,
        keys: { p256dh, auth: authKey },
      });
      if (current()) set({ subscribed: true });
      return true;
    } finally {
      if (current()) set({ busy: false });
    }
  },

  disablePush: async () => {
    const current = calls.begin('push');
    set({ busy: true });
    try {
      let endpoint: string | undefined;
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL || '/app/');
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }
      await useAuthStore.getState().api.deletePushSubscription(endpoint);
      if (current()) set({ subscribed: false });
    } finally {
      if (current()) set({ busy: false });
    }
  },

  toggleSound: () => {
    const next = !get().soundEnabled;
    set({ soundEnabled: next });
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SOUND_STORAGE_KEY, String(next));
    }
  },

  playChime: () => {
    if (!get().soundEnabled || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.3);
    } catch {
      // Ignore autoplay restrictions
    }
  },

  pushLiveNotification: (entry) => {
    const nextList: LiveNotificationEntry[] = [
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        read: false,
      },
      ...get().notifications,
    ].slice(0, 25);
    set({
      notifications: nextList,
      unreadCount: nextList.filter((n) => !n.read).length,
    });
    get().playChime();
  },

  markAllRead: () => {
    set((s) => ({
      notifications: s.notifications.map((n) => ({ ...n, read: true })),
      unreadCount: 0,
    }));
  },

  reset: () => {
    calls.forget();
    set({
      permission: 'default',
      subscribed: false,
      busy: false,
      soundEnabled: loadSoundPreference(),
      notifications: [],
      unreadCount: 0,
    });
  },
}));

registerStoreReset(() => usePushStore.getState().reset());
