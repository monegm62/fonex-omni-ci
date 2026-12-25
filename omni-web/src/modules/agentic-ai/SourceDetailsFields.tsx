import { useId, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { FIELD_CLASS, FieldError, LABEL_CLASS } from './AgenticAiParts';
import type { SourceText, SourceTextErrors } from './sourceForm';

export interface SourceDetailsFieldsProps {
  values: SourceText;
  errors: SourceTextErrors;
  onChange: (field: keyof SourceText, value: string) => void;
  nameRef?: Ref<HTMLInputElement>;
  descriptionRef?: Ref<HTMLTextAreaElement>;
  disabled?: boolean;
}

/** "Name *" and "Description (optional)": the same two fields on every source form. */
export function SourceDetailsFields({
  values,
  errors,
  onChange,
  nameRef,
  descriptionRef,
  disabled = false,
}: SourceDetailsFieldsProps) {
  const { t } = useTranslation();
  const nameId = useId();
  const descriptionId = useId();
  return (
    <>
      <div>
        <label htmlFor={nameId} className={LABEL_CLASS}>
          <span>{t('agenticAi.knowledgeBase.form.name')}</span>{' '}
          <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
        </label>
        <input
          ref={nameRef}
          id={nameId}
          type="text"
          value={values.name}
          required
          aria-required="true"
          aria-invalid={Boolean(errors.name)}
          aria-describedby={errors.name ? `${nameId}-error` : undefined}
          data-testid="source-name"
          dir="auto"
          disabled={disabled}
          onChange={(e) => onChange('name', e.target.value)}
          className={`${FIELD_CLASS} h-11 ${errors.name ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
        />
        <FieldError id={`${nameId}-error`} message={errors.name} testId="source-name-error" />
      </div>
      <div>
        <label htmlFor={descriptionId} className={LABEL_CLASS}>
          {t('agenticAi.knowledgeBase.form.description')}
        </label>
        <textarea
          ref={descriptionRef}
          id={descriptionId}
          rows={3}
          value={values.description}
          aria-invalid={Boolean(errors.description)}
          aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
          placeholder={t('agenticAi.knowledgeBase.form.descriptionPlaceholder')}
          data-testid="source-description"
          dir="auto"
          disabled={disabled}
          onChange={(e) => onChange('description', e.target.value)}
          className={`${FIELD_CLASS} py-2.5 ${errors.description ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
        />
        <FieldError id={`${descriptionId}-error`} message={errors.description} />
      </div>
    </>
  );
}
