import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/stores/auth.store';
import { bannerClass } from './bannerClass';
import { formatDate } from '@/lib/dates';

const DISMISS_KEY = 'fonex_omni_licence_dismissed';

/** For the installation owner before and after the end; for an Admin only while nothing can be added. */
export function LicenceBanner() {
  const { t } = useTranslation();
  const licence = useAuthStore((s) => s.licence);
  const [dismissed, setDismissed] = useState(() => window.localStorage.getItem(DISMISS_KEY));

  // Dismissed once per step.
  const key = licence ? `${licence.state}:${licence.grace_ends_on ?? ''}` : null;
  if (!licence || key === dismissed) return null;

  return (
    <div role="status" data-testid="licence-banner" className={bannerClass}>
      <span>
        {licence.state === 'ending' && t('licence.banner.ending', { date: formatDate(licence.ends_on) })}
        {licence.state === 'grace' && t('licence.banner.grace', { date: formatDate(licence.grace_ends_on) })}
        {licence.state === 'ended' && t('licence.refused')}
      </span>
      <button
        type="button"
        className="font-semibold cursor-pointer shrink-0"
        onClick={() => {
          window.localStorage.setItem(DISMISS_KEY, key!);
          setDismissed(key);
        }}
      >
        {t('installation.later')}
      </button>
    </div>
  );
}
