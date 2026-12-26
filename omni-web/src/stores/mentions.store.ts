import { create } from 'zustand';
import type { MentionItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { registerStoreReset } from '@/stores/resetAllStores';

interface MentionsState {
  mentions: MentionItem[];
  unread: number;
  load: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  reset: () => void;
}

/** The signed-in person's own mentions in the current workspace, for the bell. */
export const useMentionsStore = create<MentionsState>((set) => ({
  mentions: [],
  unread: 0,

  load: async () => {
    try {
      const res = await useAuthStore.getState().api.listMentions();
      set({ mentions: res.mentions ?? [], unread: res.unread_count ?? 0 });
    } catch {
      // The bell keeps what it had; the next event or opening asks again.
    }
  },

  markRead: async (id) => {
    set((s) => ({
      mentions: s.mentions.map((m) => (m.id === id && !m.read_at ? { ...m, read_at: new Date().toISOString() } : m)),
    }));
    try {
      const res = await useAuthStore.getState().api.markMentionRead(id);
      set({ unread: res.unread_count });
    } catch {
      // Left unread on the server: the next load shows it again.
    }
  },

  reset: () => set({ mentions: [], unread: 0 }),
}));

registerStoreReset(() => useMentionsStore.getState().reset());
