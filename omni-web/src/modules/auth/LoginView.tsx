import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniLogo } from '@/design-system/OmniLogo';
import { OmniButton } from '@/design-system/OmniButton';
import { setAppLocale, type SupportedLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';

export function LoginView() {
  const { t, i18n } = useTranslation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  async function handleSignIn(e?: FormEvent): Promise<void> {
    e?.preventDefault();
    setSubmitting(true);
    setLoginError(null);
    try {
      await useAuthStore.getState().loginWithKeycloak();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'OIDC redirect failed');
      setSubmitting(false);
    }
  }

  function toggleLanguage(): void {
    const next: SupportedLocale = i18n.language === 'ar' ? 'en' : 'ar';
    setAppLocale(next);
  }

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

        <div className="w-full rounded-[12px] bg-white px-9 py-9 shadow-xl">
          <h1 className="text-center text-[24px] font-bold text-[var(--omni-primary)] mb-6">
            {t('auth.welcomeTitle')}
          </h1>

          <p className="text-[15.5px] font-semibold text-[var(--omni-primary)] mb-4">
            {t('auth.signInWithEmail')}
          </p>

          {loginError && (
            <div
              role="alert"
              className="mb-4 rounded-md bg-[var(--omni-badge-danger-bg)] border border-red-200 px-3 py-2.5 text-xs text-[var(--omni-danger-dark)]"
            >
              {loginError}
            </div>
          )}

          <form className="space-y-4" onSubmit={(e) => void handleSignIn(e)}>
            <div>
              <label
                htmlFor="login-email"
                className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5"
              >
                {t('auth.email')}
              </label>
              <input
                id="login-email"
                value={email}
                type="email"
                placeholder={t('auth.email')}
                autoComplete="username"
                className="w-full h-[42px] rounded-[5px] border border-[var(--omni-border-input)] px-3.5 text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5"
              >
                {t('auth.password')}
              </label>
              <div className="relative flex items-center">
                <input
                  id="login-password"
                  value={password}
                  type={showPassword ? 'text' : 'password'}
                  placeholder={t('auth.password')}
                  autoComplete="current-password"
                  className="w-full h-[42px] rounded-[5px] border border-[var(--omni-border-input)] px-3.5 pe-10 text-sm focus:outline-none focus:border-[var(--omni-primary)]"
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="absolute end-3 text-gray-400 hover:text-gray-600 cursor-pointer"
                  aria-label={t('auth.password')}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs pt-1">
              <label className="inline-flex items-center gap-2 text-[var(--omni-text-secondary)] cursor-pointer">
                <input
                  checked={rememberMe}
                  type="checkbox"
                  className="rounded border-gray-300"
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span>{t('auth.rememberMe')}</span>
              </label>
              <button
                type="button"
                className="text-[var(--omni-primary)] hover:underline font-medium cursor-pointer"
                onClick={() => void handleSignIn()}
              >
                {t('auth.forgotPassword')}
              </button>
            </div>

            <OmniButton
              type="submit"
              variant="primary"
              disabled={submitting}
              data-testid="oidc-signin-btn"
              className="w-full mt-2"
            >
              {submitting ? t('auth.signingIn') : t('auth.signIn')}
            </OmniButton>
          </form>

          <div className="mt-5 pt-4 border-t border-[var(--omni-border)] flex items-center justify-between text-xs text-[var(--omni-text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--omni-accent)]" />
              <span>{t('auth.oidcInfo')}</span>
            </span>
            <button
              type="button"
              data-testid="login-language-toggle"
              className="text-[var(--omni-primary)] font-medium hover:underline cursor-pointer"
              onClick={toggleLanguage}
            >
              {t('topbar.switchLanguageLabel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
