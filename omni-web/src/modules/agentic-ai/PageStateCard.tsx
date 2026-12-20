import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard, type BreadcrumbItem } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { LINK_BUTTON_SECONDARY } from './AgenticAiParts';

export interface PageStateCardProps {
  breadcrumbs: BreadcrumbItem[];
  state: 'loading' | 'notFound' | 'failed';
  /** `{prefix}-not-found` / `{prefix}-load-failed`. */
  testIdPrefix: string;
  onRetry: () => void;
}

/**
 * A detail page that is not ready: loading, not found (the reference's 404 sentence and
 * "Go back to Home"), or a failed load with "Try again".
 */
export function PageStateCard({ breadcrumbs, state, testIdPrefix, onRetry }: PageStateCardProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <OmniBreadcrumbCard items={breadcrumbs} />
      {state === 'loading' ? (
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : (
        <OmniCard data-testid={state === 'notFound' ? `${testIdPrefix}-not-found` : `${testIdPrefix}-load-failed`}>
          <OmniEmptyState
            title={state === 'notFound' ? t('agenticAi.common.notFound') : t('agenticAi.common.loadFailed')}
            action={
              state === 'notFound' ? (
                <Link to="/home" className={LINK_BUTTON_SECONDARY}>
                  {t('agenticAi.common.goHome')}
                </Link>
              ) : (
                <OmniButton variant="secondary" onClick={onRetry}>
                  {t('agenticAi.common.retry')}
                </OmniButton>
              )
            }
          />
        </OmniCard>
      )}
    </div>
  );
}
