import { create } from 'zustand';
import { MENU_CLOSED_UP_TO, narrowScreen } from '@/app/narrow';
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
  sidebarCollapsed: narrowScreen(MENU_CLOSED_UP_TO),
  openAccordionId: null,
  helpDrawerOpen: false,
  toasts: [],

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  toggleAccordion: (sectionId: string) =>
    set((s) => ({ openAccordionId: s.openAccordionId === sectionId ? null : sectionId })),

  openAccordion: (sectionId: string | null) => set({ openAccordionId: sectionId }),

  toggleHelpDrawer: () => set((s) => ({ helpDrawerOpen: !s.helpDrawerOpen })),

  closeHelpDrawer: () => set({ helpDrawerOpen: false }),

  // An error stays until the person closes it: it may be about a chat they are not looking at any more.
  pushToast: (toast, durationMs = toast.type === 'error' ? 0 : 4000) => {
    const shown = get().toasts.find(
      (t) => toast.type === 'error' && t.type === 'error' && t.title === toast.title && t.message === toast.message
    );
    if (shown) return shown.id;
    const id = nextToastId++;
    set((s) => {
      const errors = s.toasts.filter((t) => t.type === 'error');
      // The last four errors: more would cover the page.
      const oldest = toast.type === 'error' && errors.length >= 4 ? errors[0].id : null;
      return { toasts: [...s.toasts.filter((t) => t.id !== oldest), { id, ...toast }] };
    });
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
      sidebarCollapsed: narrowScreen(MENU_CLOSED_UP_TO),
      openAccordionId: null,
      helpDrawerOpen: false,
      toasts: [],
    });
  },
}));

registerStoreReset(() => useUiStore.getState().reset());
