import { create } from 'zustand';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';
import type {
  BinaryExportResult,
  ContactDetailResponse,
  ContactRecordItem,
  ContactTagItem,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export interface ContactFilterState {
  q: string;
  tag: string;
  country: string;
  has_phone: boolean;
  has_email: boolean;
  last_seen_from: string;
  last_seen_to: string;
  sort_by: 'name' | 'phone_number' | 'last_activity_at';
  sort_dir: 'asc' | 'desc';
}

export const DEFAULT_CONTACT_FILTERS: ContactFilterState = {
  q: '',
  tag: '',
  country: '',
  has_phone: false,
  has_email: false,
  last_seen_from: '',
  last_seen_to: '',
  sort_by: 'last_activity_at',
  sort_dir: 'desc',
};

interface ContactsState {
  contacts: ContactRecordItem[];
  total: number;
  page: number;
  perPage: number;
  loading: boolean;
  error: string | null;
  /** About one contact; `error` is about the list. */
  detailError: string | null;
  filters: ContactFilterState;
  tags: ContactTagItem[];
  activeDetail: ContactDetailResponse | null;

  setPage: (page: number) => void;
  setFilter: <K extends keyof ContactFilterState>(key: K, value: ContactFilterState[K]) => void;
  fetchContacts: () => Promise<void>;
  fetchContactDetail: (id: number | string) => Promise<ContactDetailResponse | null>;
  fetchTags: (q?: string) => Promise<void>;
  toggleSort: (col: 'name' | 'phone_number' | 'last_activity_at') => void;
  resetFilters: () => void;
  exportCurrent: (format: 'csv' | 'xlsx') => Promise<BinaryExportResult>;
  reset: () => void;
}

function initialDataState() {
  return {
    contacts: [] as ContactRecordItem[],
    total: 0,
    page: 1,
    perPage: 25,
    loading: false,
    error: null as string | null,
    detailError: null as string | null,
    filters: { ...DEFAULT_CONTACT_FILTERS },
    tags: [] as ContactTagItem[],
    activeDetail: null as ContactDetailResponse | null,
  };
}

const calls = latestCalls();

export const useContactsStore = create<ContactsState>((set, get) => ({
  ...initialDataState(),

  setPage: (page) => set({ page }),
  setFilter: (key, value) => set((state) => ({ filters: { ...state.filters, [key]: value } })),

  fetchContacts: async () => {
    const current = calls.begin('contacts');
    set({ loading: true, error: null });
    try {
      const { filters: f, page, perPage } = get();
      const res = await useAuthStore.getState().api.listContacts({
        q: f.q,
        tag: f.tag || undefined,
        country: f.country || undefined,
        has_phone: f.has_phone || undefined,
        has_email: f.has_email || undefined,
        last_seen_from: f.last_seen_from || undefined,
        last_seen_to: f.last_seen_to || undefined,
        sort_by: f.sort_by,
        sort_dir: f.sort_dir,
        page,
        per_page: perPage,
      });
      if (!current()) return;
      set({
        contacts: res.contacts,
        total: res.meta.total,
        page: res.meta.page,
      });
    } catch (e) {
      // No old rows beside the error: they could be opened and deleted.
      if (current()) set({ contacts: [], total: 0, error: e instanceof Error ? e.message : 'Failed to load contacts' });
    } finally {
      if (current()) set({ loading: false });
    }
  },

  fetchContactDetail: async (id) => {
    const current = calls.begin('detail');
    set({ detailError: null });
    try {
      const res = await useAuthStore.getState().api.getContact(id);
      if (!current()) return null;
      set({ activeDetail: res });
      return res;
    } catch (e) {
      if (current()) set({ detailError: e instanceof Error ? e.message : 'Failed to load contact' });
      return null;
    }
  },

  fetchTags: async (q = '') => {
    const current = calls.begin('tags');
    try {
      const res = await useAuthStore.getState().api.listContactTags(q);
      if (current()) set({ tags: res.tags });
    } catch {
      // non-fatal
    }
  },

  toggleSort: (col) => {
    const { filters } = get();
    const nextDir: 'asc' | 'desc' =
      filters.sort_by === col
        ? filters.sort_dir === 'asc'
          ? 'desc'
          : 'asc'
        : col === 'last_activity_at'
          ? 'desc'
          : 'asc';
    set({
      filters: { ...filters, sort_by: col, sort_dir: nextDir },
      page: 1,
    });
    void get().fetchContacts();
  },

  resetFilters: () => {
    set({ filters: { ...DEFAULT_CONTACT_FILTERS }, page: 1 });
  },

  exportCurrent: async (format) => {
    const f = get().filters;
    return useAuthStore.getState().api.exportContacts(
      {
        q: f.q || undefined,
        tag: f.tag || undefined,
        country: f.country || undefined,
        has_phone: f.has_phone || undefined,
        has_email: f.has_email || undefined,
        sort_by: f.sort_by,
        sort_dir: f.sort_dir,
      },
      format
    );
  },

  reset: () => {
    calls.forget();
    set(initialDataState());
  },
}));

registerStoreReset(() => useContactsStore.getState().reset());
