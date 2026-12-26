import { create } from 'zustand';
import type { MentionItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';

interface MentionsState {
  mentions: MentionItem[];
  unread: number;
  load: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  reset: () => void;
}

/** The signed-in person's own mentions in the current workspace, for the bell. */
const calls = latestCalls();

export const useMentionsStore = create<MentionsState>((set) => ({
  mentions: [],
  unread: 0,

  load: async () => {
    const current = calls.begin('mentions');
    try {
      const res = await useAuthStore.getState().api.listMentions();
      if (current()) set({ mentions: res.mentions ?? [], unread: res.unread_count ?? 0 });
    } catch {
      // The bell keeps what it had; the next event or opening asks again.
    }
  },

  markRead: async (id) => {
    const current = calls.begin('read');
    set((s) => ({
      mentions: s.mentions.map((m) => (m.id === id && !m.read_at ? { ...m, read_at: new Date().toISOString() } : m)),
    }));
    try {
      const res = await useAuthStore.getState().api.markMentionRead(id);
      if (current()) set({ unread: res.unread_count });
    } catch {
      // Left unread on the server: the next load shows it again.
    }
  },

  reset: () => {
    calls.forget();
    set({ mentions: [], unread: 0 });
  },
}));

registerStoreReset(() => useMentionsStore.getState().reset());
