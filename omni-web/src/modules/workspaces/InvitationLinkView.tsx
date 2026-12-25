import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { AuthCard, AuthScreen, AuthWaiting } from '@/modules/auth/AuthScreen';
import { useAuthStore } from '@/stores/auth.store';
import { invitationErrorText } from '@/app/invitationErrors';
import { invitationToken } from './invitationToken';

type Step = 'waiting' | 'password' | 'login' | 'created' | 'refused';

const MIN_PASSWORD = 8;
const FIELD =
  'h-[42px] w-full rounded-[5px] border border-[var(--omni-border)] bg-white px-3.5 text-sm transition-shadow focus:border-[var(--omni-primary)] focus:shadow-[0_0_0_3px_rgba(27,37,89,0.14)] focus:outline-none';
const WIDE = 'h-[42px] w-full';

/**
 * Behind an invitation link. A new person chooses a password here, a known one only logs in.
 * Once signed in, the link is claimed and the invitation waits in My Invitations.
 */
export function InvitationLinkView() {
  const navigate = useNavigate();
  const { hash } = useLocation();
  const { t, i18n } = useTranslation();
  const initialized = useAuthStore((s) => s.initialized);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const [token, setToken] = useState(() => hash.slice(1) || invitationToken.read());
  const [step, setStep] = useState<Step>('waiting');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [email, setEmail] = useState('');
  // A locale key of ours, or what the server answered: put into words when drawn, so the language can change.
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  // The link is a secret: out of the address bar and the history at once.
  useEffect(() => {
    if (hash.length < 2) return;
    invitationToken.keep(hash.slice(1));
    setToken(hash.slice(1));
    void navigate('/invitation', { replace: true });
  }, [hash, navigate]);

  useEffect(() => {
    if (!initialized) return undefined;
    let stale = false;
    const { api } = useAuthStore.getState();

    async function start(): Promise<void> {
      try {
        if (isAuthenticated) {
          await api.claimInvitation(token);
          invitationToken.forget();
          if (!stale) void navigate('/workspaces/invitations', { replace: true });
          return;
        }
        const { account } = await api.lookAtInvitation(token);
        if (!stale) setStep(account ? 'login' : 'password');
      } catch (err) {
        if (stale) return;
        setError(err);
        setStep('refused');
      }
    }
    void start();
    return () => {
      stale = true;
    };
  }, [token, initialized, isAuthenticated, navigate]);

  async function choosePassword(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError('invitations.errors.password_too_short');
      return;
    }
    if (password !== repeated) {
      setError('invitations.passwordMismatch');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setEmail((await useAuthStore.getState().api.openInvitation(token, password)).email);
      setPassword('');
      setRepeated('');
      setStep('created');
    } catch (err) {
      // Somebody opened the link twice: the account is there, so log in.
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 409) {
        setStep('login');
        return;
      }
      setError(err);
      if (status === 410) setStep('refused');
    } finally {
      setBusy(false);
    }
  }

  function logIn(): void {
    void useAuthStore
      .getState()
      .loginWithKeycloak('/invitation')
      .catch(() => setError('auth.callbackError'));
  }

  const alert = error !== null && (
    <p role="alert" className="text-sm font-medium text-[var(--omni-danger-dark)]">
      {typeof error === 'string' ? t(error) : invitationErrorText(error, t)}
    </p>
  );
  const language = i18n.language === 'ar' ? 'en' : 'ar';

  return (
    <AuthScreen testId="invitation-link-page">
      {step === 'waiting' ? (
        <AuthWaiting label={t('common.loading')} />
      ) : (
        <AuthCard>
          <h1 className="mb-6 text-2xl font-bold text-[var(--omni-primary)]">
            {t('invitations.confirmInvitation')}
          </h1>
          {step === 'password' && (
            <form
              noValidate
              className="flex flex-col gap-4 text-start"
              onSubmit={(e) => void choosePassword(e)}
            >
              {alert}
              <label className="flex flex-col gap-1.5 text-sm font-medium text-[#101828]">
                {t('invitations.newPassword')}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={FIELD}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-[#101828]">
                {t('invitations.repeatNewPassword')}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={repeated}
                  onChange={(e) => setRepeated(e.target.value)}
                  className={FIELD}
                />
              </label>
              <OmniButton type="submit" disabled={busy} className={`mt-2 ${WIDE}`}>
                {t('invitations.confirm')}
              </OmniButton>
            </form>
          )}
          {(step === 'login' || step === 'created') && (
            <div className="space-y-4">
              {step === 'created' && (
                <p role="status" className="text-sm text-[var(--omni-text-primary)]">
                  {t('invitations.passwordCreated')}
                  <bdi className="mt-1 block font-semibold">{email}</bdi>
                </p>
              )}
              {alert}
              <OmniButton onClick={logIn} className={WIDE}>{t('invitations.logIn')}</OmniButton>
            </div>
          )}
          {step === 'refused' && (
            <div className="space-y-4">
              {alert}
              {isAuthenticated && (
                <OmniButton
                  variant="secondary"
                  className={WIDE}
                  onClick={() => void navigate('/workspaces')}
                >
                  {t('topbar.workspacesHub')}
                </OmniButton>
              )}
            </div>
          )}
          <button
            type="button"
            className="mt-6 cursor-pointer text-xs font-medium text-[var(--omni-primary)] hover:underline"
            onClick={() => void useAuthStore.getState().updateLanguage(language)}
          >
            {t('topbar.switchLanguageLabel')}
          </button>
        </AuthCard>
      )}
    </AuthScreen>
  );
}
