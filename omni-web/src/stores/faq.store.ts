import { create } from 'zustand';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';
import type { FaqRecordItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

interface FaqState {
  faqs: FaqRecordItem[];
  languages: string[];
  countsByLanguage: Record<string, number>;
  activeLanguage: string;
  query: string;
  page: number;
  perPage: number;
  total: number;
  loading: boolean;
  error: string | null;

  setQuery: (q: string) => void;
  setPage: (page: number) => void;
  setActiveLanguage: (lang: string) => void;
  fetchFaqs: () => Promise<void>;
  setLanguage: (lang: string) => void;
  resetSearch: () => void;
  reset: () => void;
}

function initialDataState() {
  return {
    faqs: [] as FaqRecordItem[],
    languages: ['en', 'ar'],
    countsByLanguage: { en: 0, ar: 0 } as Record<string, number>,
    activeLanguage: 'en',
    query: '',
    page: 1,
    perPage: 25,
    total: 0,
    loading: false,
    error: null as string | null,
  };
}

const calls = latestCalls();

export const useFaqStore = create<FaqState>((set, get) => ({
  ...initialDataState(),

  setQuery: (query) => set({ query }),
  setPage: (page) => set({ page }),
  setActiveLanguage: (activeLanguage) => set({ activeLanguage }),

  fetchFaqs: async () => {
    const current = calls.begin('faqs');
    set({ loading: true, error: null });
    try {
      const { activeLanguage, query, page, perPage } = get();
      const res = await useAuthStore.getState().api.listFaqs({
        language: activeLanguage,
        q: query,
        page,
        per_page: perPage,
      });
      if (!current()) return;
      set((state) => ({
        faqs: res.faqs,
        languages: res.languages.length > 0 ? res.languages : state.languages,
        countsByLanguage: res.counts_by_language,
        total: res.meta.total,
        page: res.meta.page,
      }));
    } catch (e) {
      // No old rows beside the error: they could be opened and deleted.
      if (current()) set({ faqs: [], total: 0, error: e instanceof Error ? e.message : 'Failed to load FAQs' });
    } finally {
      if (current()) set({ loading: false });
    }
  },

  setLanguage: (lang) => {
    set({ activeLanguage: lang, page: 1 });
    void get().fetchFaqs();
  },

  resetSearch: () => {
    set({ query: '', page: 1 });
    void get().fetchFaqs();
  },

  reset: () => {
    calls.forget();
    set(initialDataState());
  },
}));

registerStoreReset(() => useFaqStore.getState().reset());
