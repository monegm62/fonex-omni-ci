import { useTranslation } from 'react-i18next';

/** Who was left out, and why. */
export function SkipReasons({ skipped, titled = true }: { skipped: Record<string, number>; titled?: boolean }) {
  const { t, i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language);
  const reasons = Object.entries(skipped).filter(([, count]) => count > 0);
  if (reasons.length === 0) return null;

  return (
    <>
      {titled && <p className="mt-2 text-[var(--omni-text-secondary)]">{t('campaigns.audience.skippedTitle')}</p>}
      <ul>
        {reasons.map(([key, count]) => (
          <li key={key} className="flex max-w-xs justify-between gap-4">
            <span>{t(`campaigns.skip.${key}`)}</span>
            <span>{number.format(count)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
