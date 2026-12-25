import { Outlet, useLocation } from 'react-router';
import clsx from 'clsx';
import { InstallationBanners } from '@/components/shell/InstallationBanners';
import { OmniSidebar } from '@/components/shell/OmniSidebar';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { OmniHelpDrawer } from '@/components/shell/OmniHelpDrawer';
import { OmniToastContainer } from '@/design-system/OmniToastContainer';
import { isFullBleedPath } from '@/app/routeMeta';

/**
 * The shell is exactly one viewport tall: the sidebar and the top bar stay in place and only
 * the content area (`omni-main`) scrolls, as in the reference screens.
 */
export function OmniAppShell() {
  const { pathname } = useLocation();
  const isFullBleed = isFullBleedPath(pathname);

  return (
    <div className="relative flex h-screen overflow-hidden bg-[var(--omni-bg-page)]">
      <OmniSidebar />
      <div className="flex-1 min-w-0 h-screen flex flex-col overflow-hidden">
        <OmniTopbar />
        <InstallationBanners />
        <main
          data-testid="omni-main"
          className={clsx(
            'relative flex-1 min-h-0',
            isFullBleed
              ? 'p-0 overflow-hidden flex flex-col'
              : 'p-6 overflow-y-auto overflow-x-hidden'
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
