import { useTranslation } from 'react-i18next';
import type { InboxConversationDetail } from '@/app/api';

/** The customer's rating of the open conversation, in Customer 360. Nothing when not rated. */
export function CsatRating({ csat }: { csat: InboxConversationDetail['csat'] }) {
  const { t } = useTranslation();
  if (!csat) return null;
  return (
    <div className="py-2" data-testid="profile-csat-rating">
      <div className="text-[11px] text-[var(--omni-text-muted)]">{t('csat.rating')}</div>
      <div className="font-semibold text-[var(--omni-text-primary)] mt-0.5">{t(`csat.choices.${csat.rating}`)}</div>
      {csat.comment ? (
        <p className="mt-0.5 whitespace-pre-wrap break-words text-[var(--omni-text-secondary)]">{csat.comment}</p>
      ) : null}
    </div>
  );
}
