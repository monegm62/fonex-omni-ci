import { lazy, Suspense } from 'react';
import { useUiStore } from '@/stores/ui.store';

const OmniHelpDrawer = lazy(() => import('./OmniHelpDrawer').then((m) => ({ default: m.OmniHelpDrawer })));

/** Loaded when it is opened: not in everybody's first download. */
export function HelpDrawerSlot() {
  const open = useUiStore((s) => s.helpDrawerOpen);
  return open ? (
    <Suspense fallback={null}>
      <OmniHelpDrawer />
    </Suspense>
  ) : null;
}
