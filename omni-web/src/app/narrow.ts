import { useSyncExternalStore } from 'react';

/** Up to these widths the open conversation has no room beside an open customer panel, or an open menu. */
export const PANEL_CLOSED_UP_TO = 1440;
export const MENU_CLOSED_UP_TO = 1100;
/** A phone, or a window narrower than Tailwind's `lg`: the same edge as the `max-lg:` classes. */
const NARROW_UP_TO = 1023.98;

const query = (upTo: number) => (typeof window.matchMedia === 'function' ? window.matchMedia(`(max-width: ${upTo}px)`) : null);

export const narrowScreen = (upTo: number): boolean => query(upTo)?.matches ?? false;

export const isNarrow = (): boolean => narrowScreen(NARROW_UP_TO);

function subscribe(onChange: () => void): () => void {
  const list = query(NARROW_UP_TO);
  list?.addEventListener?.('change', onChange);
  return () => list?.removeEventListener?.('change', onChange);
}

/** `isNarrow`, followed while the window changes. */
export const useNarrow = (): boolean => useSyncExternalStore(subscribe, isNarrow);
