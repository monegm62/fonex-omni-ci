import { create } from 'zustand';
import { registerStoreReset } from '@/stores/resetAllStores';

export interface ToastItem {
  id: number;
  type: 'success' | 'error' | 'warning' | 'info';
  title: string;
  message?: string;
}

export interface UiState {
  sidebarCollapsed: boolean;
  openAccordionId: string | null;
  helpDrawerOpen: boolean;
  toasts: ToastItem[];
  toggleSidebar: () => void;
  toggleAccordion: (sectionId: string) => void;
  openAccordion: (sectionId: string | null) => void;
  toggleHelpDrawer: () => void;
  closeHelpDrawer: () => void;
  pushToast: (toast: Omit<ToastItem, 'id'>, durationMs?: number) => number;
  dismissToast: (id: number) => void;
  reset: () => void;
}

let nextToastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

export const useUiStore = create<UiState>((set, get) => ({
  sidebarCollapsed: false,
  openAccordionId: null,
  helpDrawerOpen: false,
  toasts: [],

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  toggleAccordion: (sectionId: string) =>
    set((s) => ({ openAccordionId: s.openAccordionId === sectionId ? null : sectionId })),

  openAccordion: (sectionId: string | null) => set({ openAccordionId: sectionId }),

  toggleHelpDrawer: () => set((s) => ({ helpDrawerOpen: !s.helpDrawerOpen })),

  closeHelpDrawer: () => set({ helpDrawerOpen: false }),

  pushToast: (toast, durationMs = 4000) => {
    const id = nextToastId++;
    set((s) => ({ toasts: [...s.toasts, { id, ...toast }] }));
    if (durationMs > 0) {
      const timer = setTimeout(() => {
        toastTimers.delete(id);
        get().dismissToast(id);
      }, durationMs);
      toastTimers.set(id, timer);
    }
    return id;
  },

  dismissToast: (id: number) => {
    const timer = toastTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  reset: () => {
    for (const timer of toastTimers.values()) {
      clearTimeout(timer);
    }
    toastTimers.clear();
    nextToastId = 1;
    set({
      sidebarCollapsed: false,
      openAccordionId: null,
      helpDrawerOpen: false,
      toasts: [],
    });
  },
}));

registerStoreReset(() => useUiStore.getState().reset());
