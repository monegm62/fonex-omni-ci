import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';

export function AuthCallbackView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function run(): Promise<void> {
      try {
        await useAuthStore.getState().completeOidcCallback();
        if (!cancelled) void navigate('/home', { replace: true });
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
    <div className="min-h-screen flex items-center justify-center bg-[var(--omni-bg-page)] p-6">
      <OmniCard className="w-full max-w-md text-center">
        {!failed ? (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('auth.callbackLoading')}</p>
        ) : (
          <div className="space-y-4">
            <p className="text-sm font-medium text-[var(--omni-danger-dark)]">
              {t('auth.callbackError')}
            </p>
            <OmniButton onClick={() => void navigate('/auth/login', { replace: true })}>
              {t('auth.retryLogin')}
            </OmniButton>
          </div>
        )}
      </OmniCard>
    </div>
  );
}
