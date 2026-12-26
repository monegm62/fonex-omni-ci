import { useId, useRef, useState, type Ref } from 'react';
import { FileText, UploadCloud } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { FieldError, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { ADD_BUTTON_CLASS } from './AgentCapabilities';
import { extensionList, fileExtension, formatMegabytes, looksLikeSpreadsheet, MAX_FILE_BYTES } from './format';

export interface FileDropZoneProps {
  label: string;
  /** Extensions the picker offers, e.g. `['.csv', '.xlsx']` (shown as "CSV, XLSX"). */
  accept: readonly string[];
  file: File | null;
  onSelect: (file: File) => void;
  /** A drop or pick the zone refuses itself: more than one file, over 20 MB, or a type it does not take. */
  onReject: (message: string) => void;
  info?: string;
  required?: boolean;
  error?: string | null;
  disabled?: boolean;
  /** The Browse / Replace button: forms focus it when the file is missing. */
  buttonRef?: Ref<HTMLButtonElement>;
  testId: string;
}

/**
 * One-file upload: drag and drop, or the "Browse files" button (the single-pointer
 * alternative to dragging). The native input stays in the page for its label and tests.
 */
export function FileDropZone({
  label,
  accept,
  file,
  onSelect,
  onReject,
  info,
  required = true,
  error,
  disabled = false,
  buttonRef,
  testId,
}: FileDropZoneProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const labelId = `${inputId}-label`;
  const errorId = `${inputId}-error`;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);

  function take(files: File[]): void {
    if (files.length === 0) return;
    if (files.length > 1) {
      onReject(t('agenticAi.knowledgeBase.form.errors.onlyOne'));
      return;
    }
    const [picked] = files;
    if (!accept.includes(fileExtension(picked.name))) {
      const onlyTables = accept.every((e) => looksLikeSpreadsheet(`x${e}`));
      onReject(
        onlyTables || looksLikeSpreadsheet(picked.name)
          ? t('agenticAi.knowledgeBase.server.unsupportedSpreadsheet')
          : t('agenticAi.knowledgeBase.form.errors.supportedFiles', { types: extensionList(accept) })
      );
      return;
    }
    if (picked.size > MAX_FILE_BYTES) {
      onReject(t('agenticAi.knowledgeBase.server.tooLarge'));
      return;
    }
    onSelect(picked);
  }

  const buttonA11y = {
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  } as const;

  return (
    <div role="group" aria-labelledby={labelId}>
      <div className="mb-1.5 flex items-center gap-1.5">
        <label id={labelId} htmlFor={inputId} className={clsx(LABEL_CLASS, 'mb-0')}>
          <span>{label}</span>{' '}
          {required && <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>}
        </label>
        {info && <InfoTip text={info} />}
      </div>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept.join(',')}
        disabled={disabled}
        tabIndex={-1}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        data-testid={`${testId}-input`}
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // The same file can be picked again after a refusal.
          e.target.value = '';
          take(files);
        }}
      />
      <div
        data-testid={`${testId}-dropzone`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) take(Array.from(e.dataTransfer?.files ?? []));
        }}
        className={clsx(
          'rounded-[10px] border-2 border-dashed px-4 py-5 transition-colors motion-reduce:transition-none',
          error
            ? 'border-[var(--omni-danger)] bg-[var(--omni-badge-danger-bg)]/40'
            : over
              ? 'border-[var(--omni-primary)] bg-[var(--omni-badge-teal-bg)]'
              : 'border-[var(--omni-border-input)] bg-[#F9FAFB]'
        )}
      >
        {file ? (
          <div className="flex flex-wrap items-center gap-3" data-testid={`${testId}-selected`}>
            <FileText className="h-5 w-5 shrink-0 text-[var(--omni-primary)]" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-[var(--omni-text-primary)]" dir="auto" title={file.name}>
                {file.name}
              </p>
              <p className="text-[12px] text-[var(--omni-text-secondary)] tabular-nums">
                {formatMegabytes(file.size)} MB
              </p>
            </div>
            <button
              ref={buttonRef}
              type="button"
              disabled={disabled}
              {...buttonA11y}
              className={ADD_BUTTON_CLASS}
              onClick={() => inputRef.current?.click()}
            >
              {t('agenticAi.knowledgeBase.form.replace')}
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-center">
            <UploadCloud className="h-7 w-7 text-[var(--omni-text-muted)]" aria-hidden="true" />
            <p className="text-sm text-[var(--omni-text-primary)]">{t('agenticAi.knowledgeBase.form.dropzone')}</p>
            <p className="text-[12px] text-[var(--omni-text-secondary)]" dir="ltr">
              {extensionList(accept)}
            </p>
            <button
              ref={buttonRef}
              type="button"
              disabled={disabled}
              {...buttonA11y}
              className={ADD_BUTTON_CLASS}
              onClick={() => inputRef.current?.click()}
            >
              {t('agenticAi.knowledgeBase.form.browse')}
            </button>
          </div>
        )}
      </div>
      <FieldError id={errorId} message={error} testId={`${testId}-error`} />
    </div>
  );
}
