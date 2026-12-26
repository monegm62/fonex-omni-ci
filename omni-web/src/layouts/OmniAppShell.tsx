import { Outlet, useLocation } from 'react-router';
import clsx from 'clsx';
import { InstallationBanners } from '@/components/shell/InstallationBanners';
import { OmniSidebar } from '@/components/shell/OmniSidebar';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { HelpDrawerSlot } from '@/components/shell/HelpDrawerSlot';
import { OmniToastContainer } from '@/design-system/OmniToastContainer';
import { useTranslation } from 'react-i18next';
import { isFullBleedPath } from '@/app/routeMeta';

/**
 * The shell is exactly one viewport tall: the sidebar and the top bar stay in place and only
 * the content area (`omni-main`) scrolls, as in the reference screens.
 */
export function OmniAppShell() {
  const { pathname } = useLocation();
  const isFullBleed = isFullBleedPath(pathname);
  const { t } = useTranslation();

  return (
    <div className="relative flex h-screen overflow-hidden bg-[var(--omni-bg-page)]">
      {/* The first stop of the keyboard: past the menu, to the open page. */}
      <a
        href="#content"
        data-testid="to-content"
        className="absolute start-3 top-3 z-50 rounded-md bg-white px-4 py-2 text-sm font-medium text-[var(--omni-primary)] shadow-lg outline-2 outline-[var(--omni-primary)] not-focus:sr-only"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('content')?.focus();
        }}
      >
        {t('nav.skipToContent')}
      </a>
      <OmniSidebar />
      <div className="flex-1 min-w-0 h-screen flex flex-col overflow-hidden">
        <OmniTopbar />
        <InstallationBanners />
        <main
          id="content"
          tabIndex={-1}
          data-testid="omni-main"
          className={clsx(
            'relative flex-1 min-h-0 outline-none',
            isFullBleed
              ? 'p-0 overflow-hidden flex flex-col'
              : 'p-6 overflow-y-auto overflow-x-hidden'
          )}
        >
          <Outlet />
        </main>
      </div>
      <HelpDrawerSlot />
      <OmniToastContainer />
    </div>
  );
}
