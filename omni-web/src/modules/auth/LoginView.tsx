import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { AuthCard, AuthScreen, AuthWaiting } from './AuthScreen';

/**
 * The only sign-in screen is Keycloak's (reference [00]). This route never asks for credentials:
 * an OIDC authorization-code + PKCE redirect cannot carry them, so a form here made users type
 * their email and password twice. It sends the browser to Keycloak at once and shows a neutral
 * "redirecting" state, or the failure with a way to try again (also offered when the user comes
 * back from Keycloak with the browser's Back button).
 */
export function LoginView() {
  const { t } = useTranslation();
  const returnTo = (useLocation().state as { returnTo?: string } | null)?.returnTo;
  // 'stalled': the redirect promise resolved but we are still here. oidc-client-ts resolves it
  // on `pageshow` when the browser restores this page from the back/forward cache (Back from
  // Keycloak), so nothing is navigating any more and the user needs a way to start again.
  const [state, setState] = useState<'redirecting' | 'failed' | 'stalled'>('redirecting');

  const startRedirect = useCallback(() => {
    setState('redirecting');
    useAuthStore
      .getState()
      .loginWithKeycloak(returnTo)
      .then(
        () => setState('stalled'),
        () => setState('failed')
      );
  }, [returnTo]);

  useEffect(() => {
    startRedirect();
  }, [startRedirect]);

  return (
    <AuthScreen testId="login-page">
      {state === 'redirecting' ? (
        <AuthWaiting label={t('auth.signingIn')} />
      ) : (
        <AuthCard>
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
        </AuthCard>
      )}
    </AuthScreen>
  );
}
