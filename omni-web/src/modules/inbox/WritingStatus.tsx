import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const ERRORS = ['off', 'no_provider', 'cost_cap', 'changed_data', 'too_long', 'empty', 'draft_changed'];

/** Busy (with Cancel) or why there is no answer; announced to screen readers. */
export function WritingStatus({
  busy,
  error,
  onCancel,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-[11.5px]">
      {busy && (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <span>{t('common.loading')}</span>
          <button type="button" data-testid="writing-cancel" className="underline cursor-pointer" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </>
      )}
      {!busy && error && <span>{t(`writing.errors.${ERRORS.includes(error) ? error : 'error'}`)}</span>}
    </span>
  );
}
