import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { PAGE_SIZES } from './campaignStatus';
import { inputClass } from './campaignUi';

export function LoadFailed({ message, className, onRetry }: { message: string; className: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={className}>
      <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">{message}</p>
      <OmniButton variant="secondary" onClick={onRetry}>{t('campaigns.tryAgain')}</OmniButton>
    </div>
  );
}

interface PagerProps {
  page: number;
  totalPages: number;
  total: number;
  limit: number;
  perPageLabel: string;
  onPage: (page: number) => void;
  onLimit: (limit: number) => void;
}

export function Pager({ page, totalPages, total, limit, perPageLabel, onPage, onLimit }: PagerProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--omni-border)] p-4 text-sm">
      <span className="me-auto">{t('common.paginationSummary', { page, totalPages, total })}</span>
      <select
        className={`${inputClass} !w-32`}
        aria-label={perPageLabel}
        value={limit}
        onChange={(e) => onLimit(Number(e.target.value))}
      >
        {PAGE_SIZES.map((n) => (
          <option key={n} value={n}>{t('campaigns.perPage', { n })}</option>
        ))}
      </select>
      <OmniButton variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {t('common.previous')}
      </OmniButton>
      <OmniButton variant="secondary" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
        {t('common.next')}
      </OmniButton>
    </div>
  );
}
