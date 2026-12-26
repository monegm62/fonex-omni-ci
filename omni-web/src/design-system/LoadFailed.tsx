import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';

/**
 * What a list or a page shows when its data could not be read. Never the "nothing here" of an empty list: a
 * person would believe that nobody is waiting.
 */
export function LoadFailed({ message, className, onRetry }: { message?: string; className?: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={className} data-testid="load-failed">
      <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">{message ?? t('agenticAi.common.loadFailed')}</p>
      <OmniButton variant="secondary" onClick={onRetry}>{t('agenticAi.common.retry')}</OmniButton>
    </div>
  );
}

/** The same inside a table. */
export function LoadFailedRow({ columns, onRetry }: { columns: number; onRetry: () => void }) {
  return (
    <tr>
      <td colSpan={columns} className="py-12 text-center">
        <LoadFailed onRetry={onRetry} />
      </td>
    </tr>
  );
}
