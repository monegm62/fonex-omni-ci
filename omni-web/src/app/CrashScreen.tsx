import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniLogo } from '@/design-system/OmniLogo';
import { useAuthStore } from '@/stores/auth.store';

/** Takes the place of a screen that broke. Inside the shell the menu stays, so there is a way out besides reloading. */
export function CrashScreen() {
  const { t } = useTranslation();
  const productName = useAuthStore((s) => s.branding.product_name);
  return (
    <div role="alert" data-testid="crash-screen" className="grid min-h-[60vh] place-content-center justify-items-center gap-5 p-6 text-center">
      <OmniLogo variant="dark" productName={(productName || 'fonex').toLowerCase().split(' ')[0]} />
      <p className="text-sm text-[var(--omni-text-primary)]">{t('macros.failed')}</p>
      <OmniButton onClick={() => window.location.reload()}>{t('automation.reload')}</OmniButton>
    </div>
  );
}
