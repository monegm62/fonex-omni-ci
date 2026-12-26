import { useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { CustomFieldDefinitionItem, CustomFieldTemplateItem } from '@/app/api';

export interface CustomFieldTemplateModalProps {
  template?: CustomFieldTemplateItem | null;
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    name: string;
    description: string;
    entity_type: 'contact' | 'ticket';
    active: boolean;
    fields: CustomFieldDefinitionItem[];
  }) => void;
}

const FIELD_TYPES: CustomFieldDefinitionItem['field_type'][] = [
  'text',
  'textarea',
  'number',
  'date',
  'select',
  'multiselect',
  'checkbox',
  'url',
  'email',
  'phone',
];

let nextFieldClientId = 1;
function createFieldClientId(): string {
  return `cft-field-${nextFieldClientId++}`;
}

interface DraftField extends CustomFieldDefinitionItem {
  clientId: string;
  optionsText: string;
}

function slugifyKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'f_$1');
}

export function CustomFieldTemplateModal({
  template = null,
  saving = false,
  error = null,
  onClose,
  onSubmit,
}: CustomFieldTemplateModalProps) {
  const { t } = useTranslation();

  const [form, setForm] = useState({
    name: template?.name || '',
    description: template?.description || '',
    entity_type: (template?.entity_type || 'contact') as 'contact' | 'ticket',
    active: template ? template.active : true,
  });

  const [fields, setFields] = useState<DraftField[]>(() =>
    template?.fields.length
      ? template.fields.map((f, idx) => ({
          ...f,
          clientId: f.id ? `srv-${f.id}` : createFieldClientId(),
          position: idx,
          optionsText: (f.options || []).join(', '),
        }))
      : [
          {
            clientId: createFieldClientId(),
            field_key: '',
            label: '',
            label_ar: '',
            field_type: 'text',
            required: false,
            options: [],
            optionsText: '',
            placeholder: '',
            position: 0,
          },
        ]
  );

  function updateField(idx: number, patch: Partial<DraftField>): void {
    setFields((prev) => prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
  }

  function onLabelBlur(idx: number): void {
    setFields((prev) =>
      prev.map((f, i) =>
        i === idx && !f.field_key.trim() && f.label.trim()
          ? { ...f, field_key: slugifyKey(f.label) }
          : f
      )
    );
  }

  function addField(): void {
    setFields((prev) => [
      ...prev,
      {
        clientId: createFieldClientId(),
        field_key: '',
        label: '',
        label_ar: '',
        field_type: 'text',
        required: false,
        options: [],
        optionsText: '',
        placeholder: '',
        position: prev.length,
      },
    ]);
  }

  function removeField(idx: number): void {
    setFields((prev) => prev.filter((_, i) => i !== idx));
  }

  function moveField(idx: number, delta: -1 | 1): void {
    const target = idx + delta;
    setFields((prev) => {
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!form.name.trim()) return;
    const prepared: CustomFieldDefinitionItem[] = fields
      .filter((f) => f.label.trim() && f.field_key.trim())
      .map((f, idx) => ({
        field_key: f.field_key.trim().toLowerCase(),
        label: f.label.trim(),
        label_ar: f.label_ar?.trim() || '',
        field_type: f.field_type,
        required: f.required,
        options:
          f.field_type === 'select' || f.field_type === 'multiselect'
            ? f.optionsText
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        placeholder: f.placeholder?.trim() || '',
        position: idx,
      }));

    onSubmit({
      name: form.name.trim(),
      description: form.description.trim(),
      entity_type: form.entity_type,
      active: form.active,
      fields: prepared,
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="custom-field-template-modal"
      ariaLabel={template ? t('customFields.editTemplate') : t('customFields.createTemplate')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-6 py-4 border-b border-[var(--omni-border)] flex items-center justify-between shrink-0">
        <h3 className="text-base font-semibold text-[var(--omni-primary)]">
          {template ? t('customFields.editTemplate') : t('customFields.createTemplate')}
        </h3>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form className="flex-1 overflow-y-auto p-6 space-y-5" onSubmit={submit}>
        {error && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="custom-field-template-name" className="block text-xs font-medium text-[#374151] mb-1">
              {t('customFields.fields.name')} <span className="text-red-600">*</span>
            </label>
            <input id="custom-field-template-name"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              type="text"
              required
              data-testid="cft-name-input"
              placeholder={t('customFields.placeholders.name')}
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
            />
          </div>

          <div>
            <label htmlFor="custom-field-template-entity-type" className="block text-xs font-medium text-[#374151] mb-1">
              {t('customFields.fields.entityType')} <span className="text-red-600">*</span>
            </label>
            <select id="custom-field-template-entity-type"
              value={form.entity_type}
              onChange={(e) =>
                setForm((p) => ({ ...p, entity_type: e.target.value as 'contact' | 'ticket' }))
              }
              disabled={Boolean(template)}
              data-testid="cft-entity-select"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] bg-white text-xs disabled:bg-[#F3F4F6]"
            >
              <option value="contact">{t('customFields.entities.contact')}</option>
              <option value="ticket">{t('customFields.entities.ticket')}</option>
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="custom-field-template-description" className="block text-xs font-medium text-[#374151] mb-1">
            {t('customFields.fields.description')}
          </label>
          <input id="custom-field-template-description"
            value={form.description}
            onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
            type="text"
            data-testid="cft-desc-input"
            placeholder={t('customFields.placeholders.description')}
            className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
          />
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#374151] cursor-pointer">
          <input
            checked={form.active}
            onChange={(e) => setForm((p) => ({ ...p, active: e.target.checked }))}
            type="checkbox"
            data-testid="cft-active-checkbox"
            className="h-4 w-4 rounded"
          />
          <span>{t('customFields.fields.active')}</span>
        </label>

        <div className="space-y-3 pt-2 border-t border-[var(--omni-border)]">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-[#374151]">
              {t('customFields.fieldDefinitionsHeading')}
            </h4>
            <button
              type="button"
              data-testid="btn-add-field-def"
              className="h-8 px-3 rounded-lg border border-[var(--omni-primary)] text-[var(--omni-primary)] hover:bg-[var(--omni-tint)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              onClick={addField}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('customFields.addField')}</span>
            </button>
          </div>

          {fields.map((field, idx) => (
            <div
              key={field.clientId}
              data-testid={`cft-field-row-${idx}`}
              className="p-3.5 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] space-y-3"
            >
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                <div>
                  <label htmlFor={`cft-field-label-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                    {t('customFields.def.label')} *
                  </label>
                  <input
                    id={`cft-field-label-${idx}`}
                    value={field.label}
                    onChange={(e) => updateField(idx, { label: e.target.value })}
                    onBlur={() => onLabelBlur(idx)}
                    type="text"
                    required
                    data-testid={`cft-field-label-${idx}`}
                    className="w-full h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white text-xs"
                  />
                </div>
                <div>
                  <label htmlFor={`cft-field-label-ar-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                    {t('customFields.def.labelAr')}
                  </label>
                  <input
                    id={`cft-field-label-ar-${idx}`}
                    value={field.label_ar || ''}
                    onChange={(e) => updateField(idx, { label_ar: e.target.value })}
                    type="text"
                    dir="rtl"
                    data-testid={`cft-field-label-ar-${idx}`}
                    className="w-full h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white text-xs"
                  />
                </div>
                <div>
                  <label htmlFor={`cft-field-key-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                    {t('customFields.def.key')} *
                  </label>
                  <input
                    id={`cft-field-key-${idx}`}
                    value={field.field_key}
                    onChange={(e) => updateField(idx, { field_key: e.target.value })}
                    type="text"
                    required
                    dir="ltr"
                    data-testid={`cft-field-key-${idx}`}
                    placeholder="account_tier"
                    className="w-full h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor={`cft-field-type-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                    {t('customFields.def.type')} *
                  </label>
                  <select
                    id={`cft-field-type-${idx}`}
                    value={field.field_type}
                    onChange={(e) =>
                      updateField(idx, {
                        field_type: e.target.value as CustomFieldDefinitionItem['field_type'],
                      })
                    }
                    data-testid={`cft-field-type-${idx}`}
                    className="w-full h-8 px-2 rounded-md border border-[#D1D5DB] bg-white text-xs"
                  >
                    {FIELD_TYPES.map((ft) => (
                      <option key={ft} value={ft}>
                        {t(`customFields.types.${ft}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 items-center">
                {field.field_type === 'select' || field.field_type === 'multiselect' ? (
                  <div className="md:col-span-2">
                    <label htmlFor={`cft-field-options-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                      {t('customFields.def.options')} *
                    </label>
                    <input
                      id={`cft-field-options-${idx}`}
                      value={field.optionsText}
                      onChange={(e) => updateField(idx, { optionsText: e.target.value })}
                      type="text"
                      required
                      data-testid={`cft-field-options-${idx}`}
                      placeholder="bronze, silver, gold"
                      className="w-full h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white text-xs"
                    />
                  </div>
                ) : (
                  <div className="md:col-span-2">
                    <label htmlFor={`cft-field-placeholder-${idx}`} className="block text-[11px] font-medium text-[#4B5563] mb-1">
                      {t('customFields.def.placeholder')}
                    </label>
                    <input
                      id={`cft-field-placeholder-${idx}`}
                      value={field.placeholder || ''}
                      onChange={(e) => updateField(idx, { placeholder: e.target.value })}
                      type="text"
                      className="w-full h-8 px-2.5 rounded-md border border-[#D1D5DB] bg-white text-xs"
                    />
                  </div>
                )}

                <div className="flex items-center justify-between pt-4">
                  <label className="inline-flex items-center gap-1.5 text-xs text-[#374151] cursor-pointer">
                    <input
                      checked={field.required}
                      onChange={(e) => updateField(idx, { required: e.target.checked })}
                      type="checkbox"
                      data-testid={`cft-field-req-${idx}`}
                      className="h-3.5 w-3.5"
                    />
                    <span>{t('customFields.def.required')}</span>
                  </label>

                  <div className="flex items-center gap-1">
                    <button
                      aria-label={`${t('sla.moveUp')} ${field.label}`}
                      type="button"
                      disabled={idx === 0}
                      className="p-1 rounded hover:bg-gray-200 disabled:opacity-30 cursor-pointer"
                      onClick={() => moveField(idx, -1)}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      aria-label={`${t('sla.moveDown')} ${field.label}`}
                      type="button"
                      disabled={idx === fields.length - 1}
                      className="p-1 rounded hover:bg-gray-200 disabled:opacity-30 cursor-pointer"
                      onClick={() => moveField(idx, 1)}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      aria-label={`${t('common.delete')} ${field.label}`}
                      type="button"
                      disabled={fields.length <= 1}
                      className="p-1 rounded text-red-600 hover:bg-red-50 disabled:opacity-30 cursor-pointer"
                      onClick={() => removeField(idx)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="pt-4 border-t border-[var(--omni-border)] flex justify-end gap-2">
          <button
            type="button"
            className="h-9 px-4 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium cursor-pointer"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="btn-save-cft"
            disabled={saving || !form.name.trim()}
            className="h-9 px-5 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {template ? t('common.save') : t('customFields.createTemplate')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
