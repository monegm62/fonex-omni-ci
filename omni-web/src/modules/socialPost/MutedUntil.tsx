import { useTranslation } from 'react-i18next';
import { formatDate } from '@/lib/dates';

export function MutedUntil({ until }: { until: string | null }) {
  const { t } = useTranslation();
  const date = until && formatDate(until);
  return (
    <div data-testid="post-muted" className="mt-1 font-medium text-[var(--omni-text-muted)]">
      {date ? t('mutedPosts.mutedUntil', { date }) : t('mutedPosts.muted')}
    </div>
  );
}
