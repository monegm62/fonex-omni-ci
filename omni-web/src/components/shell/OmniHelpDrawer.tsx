import { useLocation } from 'react-router';
import { HelpCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/ui.store';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { DEFAULT_BRANDING } from '@/design-system/branding';
import { useAuthStore } from '@/stores/auth.store';

export function OmniHelpDrawer() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const helpDrawerOpen = useUiStore((s) => s.helpDrawerOpen);
  const closeHelpDrawer = useUiStore((s) => s.closeHelpDrawer);
  // White-label: help that names the product says the workspace's product name.
  const product = useAuthStore((s) => s.branding.product_name) || DEFAULT_BRANDING.product_name;

  if (!helpDrawerOpen) return null;

  const helpContent = t(getHelpKeyForPath(pathname), { product });

  return (
    <aside
      data-testid="contextual-help-drawer"
      className="fixed top-[var(--omni-topbar-height)] bottom-0 end-0 w-80 bg-white border-s border-[var(--omni-border)] shadow-xl z-40 flex flex-col"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2 text-[var(--omni-primary)] font-semibold text-sm">
          <HelpCircle className="h-4 w-4" />
          <span>{t('topbar.helpTitle')}</span>
        </div>
        <button
          type="button"
          aria-label={t('topbar.helpClose')}
          className="text-gray-400 hover:text-gray-600 cursor-pointer"
          onClick={closeHelpDrawer}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="p-5 text-sm text-[var(--omni-text-secondary)] leading-relaxed">
        {helpContent}
      </div>
    </aside>
  );
}
