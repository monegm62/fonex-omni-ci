import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniLogo } from '@/design-system/OmniLogo';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';

/**
 * The only sign-in screen is Keycloak's (reference [00]). This route never asks for credentials:
 * an OIDC authorization-code + PKCE redirect cannot carry them, so a form here made users type
 * their email and password twice. It sends the browser to Keycloak at once and shows a neutral
 * "redirecting" state, or the failure with a way to try again (also offered when the user comes
 * back from Keycloak with the browser's Back button).
 */
export function LoginView() {
  const { t } = useTranslation();
  // 'stalled': the redirect promise resolved but we are still here. oidc-client-ts resolves it
  // on `pageshow` when the browser restores this page from the back/forward cache (Back from
  // Keycloak), so nothing is navigating any more and the user needs a way to start again.
  const [state, setState] = useState<'redirecting' | 'failed' | 'stalled'>('redirecting');

  const startRedirect = useCallback(() => {
    setState('redirecting');
    useAuthStore
      .getState()
      .loginWithKeycloak()
      .then(
        () => setState('stalled'),
        () => setState('failed')
      );
  }, []);

  useEffect(() => {
    startRedirect();
  }, [startRedirect]);

  return (
    <div
      data-testid="login-page"
      className="min-h-screen w-full flex flex-col items-center justify-center p-6"
      style={{
        background:
          'radial-gradient(circle at 82% 28%, rgba(26, 178, 150, 0.28) 0%, rgba(26, 178, 150, 0) 44%), radial-gradient(circle at 18% 72%, rgba(11, 70, 75, 0.35) 0%, rgba(11, 70, 75, 0) 48%), linear-gradient(135deg, #2d92a4 0%, #52a8b7 46%, #8ac6d0 100%)',
      }}
    >
      <div className="w-full max-w-[440px] flex flex-col items-center gap-5">
        <OmniLogo variant="dark" productName="fonex" />

        <div className="w-full rounded-[12px] bg-white px-9 py-9 shadow-xl text-center">
          {state === 'redirecting' ? (
            <p role="status" className="text-sm text-[var(--omni-text-secondary)]">
              {t('auth.signingIn')}
            </p>
          ) : (
            <div className="space-y-4">
              {state === 'failed' && (
                <p role="alert" className="text-sm font-medium text-[var(--omni-danger-dark)]">
                  {t('auth.callbackError')}
                </p>
              )}
              <OmniButton variant="primary" onClick={startRedirect}>
                {t('auth.tryAgain')}
              </OmniButton>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
