import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { bannerClass } from './bannerClass';
import { LicenceBanner } from './LicenceBanner';
import type { Maintenance } from '@/modules/workspaces/installationApi';

const REFRESH_MS = 5 * 60_000;
const DISMISS_KEY = 'fonex_omni_subscription_dismissed';

/** The licence, the owner's maintenance notice and, for an Admin, the end of the subscription. None of them locks anything. */
export function InstallationBanners() {
  const { t, i18n } = useTranslation();
  const maintenance = useAuthStore((s) => s.maintenance);
  const subscription = useAuthStore((s) => s.subscription);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?.id);
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState(() => window.localStorage.getItem(DISMISS_KEY));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      useAuthStore
        .getState()
        .api.request<{ maintenance: Maintenance | null }>('/maintenance')
        .then((res) => useAuthStore.setState({ maintenance: res.maintenance }))
        .catch(() => {});
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);

  const when = (iso: string) => new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const shown = maintenance && Date.parse(maintenance.ends_at) > now ? maintenance : null;
  // Dismissed once per step: 14, 7 and 1 days before, and after the end.
  const days = subscription?.days_left;
  const step = days === undefined ? null : days < 0 ? 'expired' : days <= 1 ? '1' : days <= 7 ? '7' : '14';
  const key = subscription && step ? `${workspaceId}:${subscription.ends_on}:${step}` : null;

  return (
    <>
      <LicenceBanner />
      {shown && (
        <div role="status" data-testid="maintenance-banner" className={bannerClass}>
          <span>
            <strong>{t(Date.parse(shown.starts_at) > now ? 'installation.maintenance.scheduled' : 'installation.maintenance.running')}</strong>
            {' · '}
            {t('installation.maintenance.window', { start: when(shown.starts_at), end: when(shown.ends_at) })}
            {shown.message && <bdi> {shown.message}</bdi>}
          </span>
        </div>
      )}
      {key && key !== dismissed && (
        <div role="status" data-testid="subscription-banner" className={bannerClass}>
          <span>
            {step === 'expired'
              ? t('installation.subscription.expired')
              : t('installation.subscription.endsIn', { count: days, date: subscription?.ends_on })}
          </span>
          <button
            type="button"
            className="font-semibold cursor-pointer shrink-0"
            onClick={() => {
              window.localStorage.setItem(DISMISS_KEY, key);
              setDismissed(key);
            }}
          >
            {t('installation.later')}
          </button>
        </div>
      )}
    </>
  );
}
