import { useTranslation } from 'react-i18next';

export function MutedUntil({ until }: { until: string | null }) {
  const { t, i18n } = useTranslation();
  const date = until && new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(until));
  return (
    <div data-testid="post-muted" className="mt-1 font-medium text-[var(--omni-text-muted)]">
      {date ? t('mutedPosts.mutedUntil', { date }) : t('mutedPosts.muted')}
    </div>
  );
}
