import { Outlet } from 'react-router';
import { InstallationBanners } from '@/components/shell/InstallationBanners';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { HelpDrawerSlot } from '@/components/shell/HelpDrawerSlot';
import { OmniToastContainer } from '@/design-system/OmniToastContainer';

export function OmniTopbarOnlyLayout() {
  return (
    <div className="min-h-screen flex flex-col bg-[var(--omni-bg-page)]">
      <OmniTopbar showBrandLogo />
      <InstallationBanners />
      <main className="flex-1 px-8 py-7 max-w-7xl w-full mx-auto">
        <Outlet />
      </main>
      <HelpDrawerSlot />
      <OmniToastContainer />
    </div>
  );
}
