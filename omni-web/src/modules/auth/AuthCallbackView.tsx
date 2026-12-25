import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { AuthCard, AuthScreen, AuthWaiting } from './AuthScreen';

export function AuthCallbackView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function run(): Promise<void> {
      try {
        const page = await useAuthStore.getState().completeOidcCallback();
        if (!cancelled) void navigate(page, { replace: true });
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <AuthScreen testId="auth-callback">
      {!failed ? (
        <AuthWaiting label={t('auth.callbackLoading')} />
      ) : (
        <AuthCard>
          <div className="space-y-4">
            <p role="alert" className="text-sm font-medium text-[var(--omni-danger-dark)]">
              {t('auth.callbackError')}
            </p>
            <OmniButton onClick={() => void navigate('/auth/login', { replace: true })}>
              {t('auth.tryAgain')}
            </OmniButton>
          </div>
        </AuthCard>
      )}
    </AuthScreen>
  );
}
