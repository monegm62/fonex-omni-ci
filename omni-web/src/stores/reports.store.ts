import { create } from 'zustand';
import type {
  ReportsCatalogOptions,
  ReportsCatalogResponse,
  ReportShiftItem,
  ReportShiftScheduleItem,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { latestCalls } from '@/stores/latestCalls';
import { registerStoreReset } from '@/stores/resetAllStores';

interface ReportsState {
  dashboards: ReportsCatalogResponse['dashboards'];
  options: ReportsCatalogOptions | null;
  shifts: ReportShiftItem[];
  schedules: ReportShiftScheduleItem[];
  loadingCatalog: boolean;
  error: string | null;
  /** Last export that hit the 10,000-row cap, per dashboard slug (R8 F1). */
  exportTruncated: { slug: string; total: number } | null;
  setExportTruncated: (value: { slug: string; total: number } | null) => void;
  fetchCatalog: () => Promise<void>;
  fetchShiftsAndSchedules: () => Promise<void>;
  reset: () => void;
}

const initialState = {
  dashboards: [] as ReportsCatalogResponse['dashboards'],
  options: null as ReportsCatalogOptions | null,
  shifts: [] as ReportShiftItem[],
  schedules: [] as ReportShiftScheduleItem[],
  loadingCatalog: false,
  error: null as string | null,
  exportTruncated: null as { slug: string; total: number } | null,
};

const calls = latestCalls();

export const useReportsStore = create<ReportsState>((set) => ({
  ...initialState,

  fetchCatalog: async () => {
    const current = calls.begin('catalog');
    set({ loadingCatalog: true, error: null });
    try {
      const res = await useAuthStore.getState().api.getReportsCatalog();
      if (current()) set({ dashboards: res.dashboards, options: res.options, loadingCatalog: false });
    } catch (e) {
      if (!current()) return;
      set({
        loadingCatalog: false,
        error: e instanceof Error ? e.message : 'Failed to load reports catalog',
      });
    }
  },

  fetchShiftsAndSchedules: async () => {
    const current = calls.begin('shifts');
    const api = useAuthStore.getState().api;
    const [shiftsRes, schedRes] = await Promise.all([
      api.listReportShifts(),
      api.listShiftSchedules(),
    ]);
    if (current()) set({ shifts: shiftsRes.shifts, schedules: schedRes.schedules });
  },

  setExportTruncated: (value) => set({ exportTruncated: value }),

  reset: () => {
    calls.forget();
    set({ ...initialState });
  },
}));

registerStoreReset(() => useReportsStore.getState().reset());
