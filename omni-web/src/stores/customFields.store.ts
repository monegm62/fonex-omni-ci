import { create } from 'zustand';
import type { CustomFieldTemplateItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { registerStoreReset } from '@/stores/resetAllStores';

export interface CustomFieldsState {
  templates: CustomFieldTemplateItem[];
  loading: boolean;
  error: string | null;
  scopeFilter: '' | 'contact' | 'ticket';
  search: string;
  setScopeFilter: (val: '' | 'contact' | 'ticket') => void;
  setSearch: (val: string) => void;
  fetchTemplates: (opts?: {
    entity_type?: 'contact' | 'ticket';
    active?: boolean;
  }) => Promise<CustomFieldTemplateItem[]>;
  reset: () => void;
}

export const useCustomFieldsStore = create<CustomFieldsState>((set, get) => ({
  templates: [],
  loading: false,
  error: null,
  scopeFilter: '',
  search: '',

  setScopeFilter: (val) => set({ scopeFilter: val }),
  setSearch: (val) => set({ search: val }),

  fetchTemplates: async (opts) => {
    set({ loading: true, error: null });
    try {
      const { scopeFilter, search } = get();
      const res = await useAuthStore.getState().api.listCustomFieldTemplates({
        entity_type: opts?.entity_type ?? (scopeFilter || undefined),
        active: opts?.active,
        q: opts ? undefined : search || undefined,
      });
      const list = Array.isArray(res?.templates) ? res.templates : [];
      if (!opts) set({ templates: list });
      return list;
    } catch (e) {
      set({
        error: e instanceof Error ? e.message : 'Failed to load custom field templates',
      });
      return [];
    } finally {
      set({ loading: false });
    }
  },

  reset: () => {
    set({
      templates: [],
      loading: false,
      error: null,
      scopeFilter: '',
      search: '',
    });
  },
}));

registerStoreReset(() => useCustomFieldsStore.getState().reset());
