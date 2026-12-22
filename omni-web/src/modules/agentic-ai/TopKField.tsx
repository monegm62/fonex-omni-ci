import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { FIELD_CLASS, InfoTip } from './AgenticAiParts';

const TOP_K_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** "Results per search (top k)": 1–10, required (a select, so it is never out of range). */
export function TopKField({
  value,
  onChange,
  disabled = false,
}: {
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="max-w-xs">
      <div className="mb-1.5 flex items-center gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium text-[var(--omni-text-primary)]">
          <span>{t('agenticAi.knowledgeBase.columns.topK')}</span>{' '}
          <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
        </label>
        <InfoTip text={t('agenticAi.knowledgeBase.columns.topKInfo')} />
      </div>
      <select
        id={id}
        value={value}
        required
        aria-required="true"
        data-testid="source-top-k"
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className={`${FIELD_CLASS} h-11 cursor-pointer border-[var(--omni-border-input)]`}
      >
        {TOP_K_OPTIONS.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </select>
    </div>
  );
}
