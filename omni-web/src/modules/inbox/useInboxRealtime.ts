import { useEffect } from 'react';
import { useInboxStore } from '@/stores/inbox.store';

/**
 * Single feature hook managing ActionCable RoomChannel lifecycle for Unified Inbox.
 * Safe under React 19 StrictMode double-mount: cleanup closes the socket cleanly.
 */
export function useInboxRealtime(): void {
  useEffect(() => {
    useInboxStore.getState().connectCable();
    return () => {
      useInboxStore.getState().disconnectCable();
    };
  }, []);
}
