import { create } from 'zustand';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';
import {
  type InboxTicketItem,
  type TicketOptionsResponse,
  type TicketSavedFilterItem,
  type BinaryExportResult,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export interface TicketFilterState {
  q: string;
  ticket_type: string;
  priority: string;
  status: string;
  workgroup_id: string;
  assignee_id: string;
  inbox_id: string;
  due_from: string;
  due_to: string;
  quick_filter: string;
  saved_filter_id: string;
  sort_by: string;
  sort_dir: 'asc' | 'desc';
}

export const DEFAULT_TICKET_FILTERS: TicketFilterState = {
  q: '',
  ticket_type: '',
  priority: '',
  status: '',
  workgroup_id: '',
  assignee_id: '',
  inbox_id: '',
  due_from: '',
  due_to: '',
  quick_filter: '',
  saved_filter_id: '',
  sort_by: 'created_at',
  sort_dir: 'desc',
};

interface TicketsState {
  tickets: InboxTicketItem[];
  total: number;
  page: number;
  perPage: number;
  loading: boolean;
  error: string | null;
  filters: TicketFilterState;
  options: TicketOptionsResponse | null;
  savedFilters: TicketSavedFilterItem[];
  presets: Array<{ key: string; filters: Record<string, unknown> }>;

  setPage: (page: number) => void;
  setFilter: <K extends keyof TicketFilterState>(key: K, value: TicketFilterState[K]) => void;
  patchFilters: (patch: Partial<TicketFilterState>) => void;
  fetchTickets: () => Promise<void>;
  fetchOptions: () => Promise<void>;
  fetchSavedFilters: () => Promise<void>;
  saveCurrentFilter: (name: string, isShared: boolean) => Promise<TicketSavedFilterItem>;
  deleteSavedFilter: (id: number) => Promise<void>;
  resetFilters: () => void;
  exportCurrent: (format: 'csv' | 'xlsx') => Promise<BinaryExportResult>;
  reset: () => void;
}

function initialDataState() {
  return {
    tickets: [] as InboxTicketItem[],
    total: 0,
    page: 1,
    perPage: 25,
    loading: false,
    error: null as string | null,
    filters: { ...DEFAULT_TICKET_FILTERS },
    options: null as TicketOptionsResponse | null,
    savedFilters: [] as TicketSavedFilterItem[],
    presets: [] as Array<{ key: string; filters: Record<string, unknown> }>,
  };
}

const calls = latestCalls();

export const useTicketsStore = create<TicketsState>((set, get) => {
  function buildQueryParams(): Record<string, unknown> {
    const { filters: f, page, perPage } = get();
    const params: Record<string, unknown> = {
      page,
      per_page: perPage,
      sort_by: f.sort_by,
      sort_dir: f.sort_dir,
    };
    if (f.q.trim()) params.q = f.q.trim();
    if (f.ticket_type) params.ticket_type = f.ticket_type;
    if (f.priority) params.priority = f.priority;
    if (f.status) params.status = f.status;
    if (f.workgroup_id) params.workgroup_id = f.workgroup_id;
    if (f.assignee_id) params.assignee_id = f.assignee_id;
    if (f.inbox_id) params.inbox_id = f.inbox_id;
    if (f.due_from) params.due_from = f.due_from;
    if (f.due_to) params.due_to = f.due_to;
    if (f.quick_filter) params.quick_filter = f.quick_filter;
    if (f.saved_filter_id) params.saved_filter_id = f.saved_filter_id;
    return params;
  }

  return {
    ...initialDataState(),

    setPage: (page) => set({ page }),
    setFilter: (key, value) => set((state) => ({ filters: { ...state.filters, [key]: value } })),
    patchFilters: (patch) => set((state) => ({ filters: { ...state.filters, ...patch } })),

    fetchTickets: async () => {
      const current = calls.begin('tickets');
      set({ loading: true, error: null });
      try {
        const res = await useAuthStore.getState().api.listTickets(buildQueryParams());
        if (!current()) return;
        set({
          tickets: res.tickets,
          total: res.meta.total,
          page: res.meta.page,
        });
      } catch (e) {
        // No old rows beside the error: they could be opened and deleted.
        if (current()) set({ tickets: [], total: 0, error: e instanceof Error ? e.message : 'Failed to load tickets' });
      } finally {
        if (current()) set({ loading: false });
      }
    },

    fetchOptions: async () => {
      const current = calls.begin('options');
      try {
        const options = await useAuthStore.getState().api.getTicketOptions();
        if (current()) set({ options });
      } catch {
        // `error` is about the list: without the options only the choices in the filters are missing.
      }
    },

    fetchSavedFilters: async () => {
      const current = calls.begin('savedFilters');
      try {
        const res = await useAuthStore.getState().api.listTicketSavedFilters();
        if (current()) set({ presets: res.presets, savedFilters: res.saved_filters });
      } catch {
        // non-fatal
      }
    },

    saveCurrentFilter: async (name, isShared) => {
      const f = get().filters;
      const payload: Record<string, unknown> = {};
      if (f.q.trim()) payload.q = f.q.trim();
      if (f.ticket_type) payload.ticket_type = f.ticket_type;
      if (f.priority) payload.priority = f.priority;
      if (f.status) payload.status = f.status;
      if (f.workgroup_id) payload.workgroup_id = Number(f.workgroup_id);
      if (f.assignee_id) payload.assignee_id = Number(f.assignee_id);
      if (f.inbox_id) payload.inbox_id = Number(f.inbox_id);
      if (f.due_from) payload.due_from = f.due_from;
      if (f.due_to) payload.due_to = f.due_to;
      if (f.quick_filter === 'overdue') payload.overdue = true;
      if (f.quick_filter === 'unassigned') payload.unassigned = true;
      if (f.quick_filter === 'my_assigned') payload.assigned_to_me = true;

      const res = await useAuthStore
        .getState()
        .api.createTicketSavedFilter({ name, filters: payload, is_shared: isShared });
      await get().fetchSavedFilters();
      return res.saved_filter;
    },

    deleteSavedFilter: async (id) => {
      await useAuthStore.getState().api.deleteTicketSavedFilter(id);
      if (get().filters.saved_filter_id === String(id)) {
        set((state) => ({ filters: { ...state.filters, saved_filter_id: '' } }));
      }
      await get().fetchSavedFilters();
    },

    resetFilters: () => {
      set({ filters: { ...DEFAULT_TICKET_FILTERS }, page: 1 });
    },

    exportCurrent: async (format) => {
      const params = buildQueryParams();
      delete params.page;
      delete params.per_page;
      return useAuthStore.getState().api.exportTickets(params, format);
    },

    reset: () => {
      calls.forget();
      set(initialDataState());
    },
  };
});

registerStoreReset(() => useTicketsStore.getState().reset());
