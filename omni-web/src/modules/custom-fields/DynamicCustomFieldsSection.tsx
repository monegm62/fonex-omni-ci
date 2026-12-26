import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { CustomFieldDefinitionItem, CustomFieldTemplateItem } from '@/app/api';

export interface DynamicCustomFieldsSectionProps {
  templates: CustomFieldTemplateItem[];
  value: Record<string, unknown>;
  onChange?: (value: Record<string, unknown>) => void;
  readonly?: boolean;
}

export function DynamicCustomFieldsSection({
  templates,
  value,
  onChange,
  readonly = false,
}: DynamicCustomFieldsSectionProps) {
  const { t, i18n } = useTranslation();

  const allFields = templates
    .filter((tpl) => tpl.active)
    .flatMap((tpl) => tpl.fields.map((f) => ({ ...f, templateName: tpl.name })));

  if (allFields.length === 0) return null;

  function fieldLabel(field: CustomFieldDefinitionItem): string {
    if (i18n.language === 'ar' && field.label_ar?.trim()) {
      return field.label_ar;
    }
    return field.label;
  }

  function updateField(key: string, nextVal: unknown): void {
    onChange?.({
      ...value,
      [key]: nextVal,
    });
  }

  function toggleMultiselectOption(key: string, opt: string): void {
    const curr = Array.isArray(value[key]) ? (value[key] as string[]) : [];
    const next = curr.includes(opt) ? curr.filter((x) => x !== opt) : [...curr, opt];
    updateField(key, next);
  }

  function formatReadonlyValue(field: CustomFieldDefinitionItem): string {
    const val = value[field.field_key];
    if (val === undefined || val === null || val === '') return '—';
    if (Array.isArray(val)) return val.length > 0 ? val.join(', ') : '—';
    if (field.field_type === 'checkbox') return val ? '✓' : '—';
    return String(val);
  }

  return (
    <div data-testid="dynamic-custom-fields" className="space-y-3">
      {readonly ? (
        <div className="divide-y divide-[var(--omni-border)]/60 text-xs">
          {allFields.map((field) => (
            <div key={field.field_key} className="py-2">
              <div className="text-[11px] text-[var(--omni-text-muted)]">{fieldLabel(field)}</div>
              <div className="font-medium text-[var(--omni-text-primary)] mt-0.5 break-words">
                {formatReadonlyValue(field)}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {allFields.map((field) => (
            <div
              key={field.field_key}
              className={field.field_type === 'textarea' ? 'md:col-span-2' : undefined}
            >
              <label id={`cf-label-${field.field_key}`} htmlFor={`cf-${field.field_key}`} className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
                {fieldLabel(field)}
                {field.required && <span className="text-red-600">*</span>}
              </label>

              {field.field_type === 'textarea' ? (
                <textarea
                  id={`cf-${field.field_key}`}
                  value={String(value[field.field_key] ?? '')}
                  required={field.required}
                  placeholder={field.placeholder || ''}
                  data-testid={`cf-input-${field.field_key}`}
                  rows={3}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
                  onChange={(e) => updateField(field.field_key, e.target.value)}
                />
              ) : field.field_type === 'select' ? (
                <select
                  id={`cf-${field.field_key}`}
                  value={String(value[field.field_key] ?? '')}
                  required={field.required}
                  data-testid={`cf-input-${field.field_key}`}
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs focus:outline-none focus:border-[var(--omni-primary)]"
                  onChange={(e) => updateField(field.field_key, e.target.value)}
                >
                  <option value="">{field.placeholder || t('common.selectOption')}</option>
                  {field.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : field.field_type === 'multiselect' ? (
                <div
                  role="group"
                  aria-labelledby={`cf-label-${field.field_key}`}
                  data-testid={`cf-input-${field.field_key}`}
                  className="flex flex-wrap gap-1.5 p-2 rounded-lg border border-[var(--omni-border)] bg-white"
                >
                  {field.options.map((opt) => {
                    const selected =
                      Array.isArray(value[field.field_key]) &&
                      (value[field.field_key] as string[]).includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={selected}
                        className={clsx(
                          'px-2.5 py-1 rounded-full text-[11px] font-medium border cursor-pointer transition-colors',
                          selected
                            ? 'bg-[var(--omni-primary)] text-white border-[var(--omni-primary)]'
                            : 'bg-[#F8FAFC] text-[#374151] border-[#D1D5DB]'
                        )}
                        onClick={() => toggleMultiselectOption(field.field_key, opt)}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              ) : field.field_type === 'checkbox' ? (
                <label className="inline-flex items-center gap-2 h-9 text-xs text-[var(--omni-text-primary)] cursor-pointer">
                  <input
                    id={`cf-${field.field_key}`}
                    type="checkbox"
                    checked={Boolean(value[field.field_key])}
                    data-testid={`cf-input-${field.field_key}`}
                    className="h-4 w-4 rounded border-[#D1D5DB] text-[var(--omni-primary)]"
                    onChange={(e) => updateField(field.field_key, e.target.checked)}
                  />
                  <span>{field.placeholder || fieldLabel(field)}</span>
                </label>
              ) : (
                <input
                  id={`cf-${field.field_key}`}
                  type={
                    field.field_type === 'number'
                      ? 'number'
                      : field.field_type === 'date'
                        ? 'date'
                        : field.field_type === 'email'
                          ? 'email'
                          : field.field_type === 'url'
                            ? 'url'
                            : 'text'
                  }
                  value={String(value[field.field_key] ?? '')}
                  required={field.required}
                  placeholder={field.placeholder || ''}
                  data-testid={`cf-input-${field.field_key}`}
                  className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
                  onChange={(e) => updateField(field.field_key, e.target.value)}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
