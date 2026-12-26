import { useEffect } from 'react';
import { useMonitorStore, type MonitorTab } from '@/stores/monitor.store';

export function useMonitorSubscription(initialTab: MonitorTab): void {
  useEffect(() => {
    const store = useMonitorStore.getState();
    store.setActiveTab(initialTab);
    store.startClock();
    void store.loadCatalogs();
    void store.refreshAll();
    store.connectMonitorCable();

    return () => {
      const current = useMonitorStore.getState();
      current.stopClock();
      current.disconnectMonitorCable();
    };
  }, [initialTab]);
}
