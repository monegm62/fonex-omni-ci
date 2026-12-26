import { useTranslation } from 'react-i18next';
import { OmniBadge } from '@/design-system/OmniBadge';

const TONES: Record<string, 'success' | 'warning' | 'danger'> = { GREEN: 'success', YELLOW: 'warning', RED: 'danger' };

/** The colour Meta gives a WhatsApp number, in words. Nothing while Meta has not said one. */
export function QualityBadge({ rating, className }: { rating: string | null | undefined; className?: string }) {
  const { t } = useTranslation();
  const tone = TONES[rating ?? ''];
  if (!tone) return null;
  return (
    <div className={className}>
      <dt className="text-[var(--omni-text-secondary)]">{t('campaigns.health.quality')}</dt>
      <dd>
        <OmniBadge tone={tone}>{t(`campaigns.health.${rating}`)}</OmniBadge>
      </dd>
    </div>
  );
}
