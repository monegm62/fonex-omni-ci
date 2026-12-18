import { Outlet, useLocation } from 'react-router';
import clsx from 'clsx';
import { OmniSidebar } from '@/components/shell/OmniSidebar';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { OmniHelpDrawer } from '@/components/shell/OmniHelpDrawer';
import { OmniToastContainer } from '@/design-system/OmniToastContainer';
import { isFullBleedPath } from '@/app/routeMeta';

export function OmniAppShell() {
  const { pathname } = useLocation();
  const isFullBleed = isFullBleedPath(pathname);

  return (
    <div
      className={clsx(
        'flex bg-[var(--omni-bg-page)]',
        isFullBleed ? 'h-screen overflow-hidden' : 'min-h-screen'
      )}
    >
      <OmniSidebar />
      <div
        className={clsx(
          'flex-1 min-w-0 flex flex-col',
          isFullBleed ? 'h-screen overflow-hidden' : 'min-h-screen'
        )}
      >
        <OmniTopbar />
        <main
          className={clsx(
            'flex-1 min-h-0',
            isFullBleed ? 'p-0 overflow-hidden flex flex-col' : 'p-6 overflow-x-hidden'
          )}
        >
          <Outlet />
        </main>
      </div>
      <OmniHelpDrawer />
      <OmniToastContainer />
    </div>
  );
}
