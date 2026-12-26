import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { ContactRecordItem, CustomFieldTemplateItem } from '@/app/api';
import { hasCountryCode } from '@/components/shared/phone';
import { useAuthStore } from '@/stores/auth.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';

export interface ContactFormModalProps {
  contact?: ContactRecordItem | null;
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => void;
}

export function ContactFormModal({
  contact = null,
  saving = false,
  error = null,
  onClose,
  onSubmit,
}: ContactFormModalProps) {
  const { t } = useTranslation();

  const [phoneInvalid, setPhoneInvalid] = useState(false);
  const [templates, setTemplates] = useState<CustomFieldTemplateItem[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>([]);

  const [form, setForm] = useState({
    name: contact?.name || '',
    email: contact?.email || '',
    phone_number: contact?.phone_number || '',
    country: contact?.country || '',
    location: contact?.location || '',
    gender: contact?.gender || '',
    age: contact?.age != null ? String(contact.age) : '',
    preferred_language: contact?.preferred_language || '',
    tagsText: (contact?.tags || []).join(', '),
  });

  const [customAttrs, setCustomAttrs] = useState<Record<string, unknown>>({
    ...(contact?.custom_attributes || {}),
  });

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      const [tpls, tagsRes] = await Promise.all([
        useCustomFieldsStore.getState().fetchTemplates({ entity_type: 'contact', active: true }),
        useAuthStore
          .getState()
          .api.listContactTags()
          .catch(() => ({ tags: [] })),
      ]);
      if (cancelled) return;
      setTemplates(tpls);
      setAvailableTags(tagsRes.tags.map((tag) => tag.slug));
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (!hasCountryCode(form.phone_number)) {
      setPhoneInvalid(true);
      return;
    }
    const tags = form.tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onSubmit({
      name: form.name.trim(),
      email: form.email.trim() || null,
      phone_number: form.phone_number.trim() || null,
      country: form.country.trim() || null,
      location: form.location.trim() || null,
      gender: form.gender.trim() || null,
      age: form.age.trim() || null,
      preferred_language: form.preferred_language.trim() || null,
      tags,
      custom_attributes: customAttrs,
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="contact-form-modal"
      ariaLabel={contact ? t('contacts.editContact') : t('contacts.newContact')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-xl max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-6 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <h3 className="text-base font-semibold text-[var(--omni-primary)]">
          {contact ? t('contacts.editContact') : t('contacts.newContact')}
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

      <form className="flex-1 overflow-y-auto p-6 space-y-4" onSubmit={submit}>
        {(phoneInvalid || error) && (
          <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {phoneInvalid ? t('contacts.phoneNeedsCountryCode') : error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div className="md:col-span-2">
            <label htmlFor="contact-form-name" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.name')} *
            </label>
            <input id="contact-form-name"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              type="text"
              required
              data-testid="contact-input-name"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div>
            <label htmlFor="contact-form-email" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.email')}
            </label>
            <input id="contact-form-email"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              type="email"
              data-testid="contact-input-email"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div>
            <label htmlFor="contact-form-phone" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.phone')}
            </label>
            <input id="contact-form-phone"
              value={form.phone_number}
              onChange={(e) => {
                setPhoneInvalid(false);
                setForm((p) => ({ ...p, phone_number: e.target.value }));
              }}
              type="text"
              dir="ltr"
              placeholder="+15550101001"
              data-testid="contact-input-phone"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs font-mono"
            />
          </div>

          <div>
            <label htmlFor="contact-form-country" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.country')}
            </label>
            <input id="contact-form-country"
              value={form.country}
              onChange={(e) => setForm((p) => ({ ...p, country: e.target.value }))}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div>
            <label htmlFor="contact-form-location" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.location')}
            </label>
            <input id="contact-form-location"
              value={form.location}
              onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div>
            <label htmlFor="contact-form-gender" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.gender')}
            </label>
            <input id="contact-form-gender"
              value={form.gender}
              onChange={(e) => setForm((p) => ({ ...p, gender: e.target.value }))}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div>
            <label htmlFor="contact-form-language" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.language')}
            </label>
            <input id="contact-form-language"
              value={form.preferred_language}
              onChange={(e) => setForm((p) => ({ ...p, preferred_language: e.target.value }))}
              type="text"
              placeholder="en / ar"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="contact-form-tags" className="block text-xs font-medium text-[#374151] mb-1">
              {t('contacts.fields.tags')}
            </label>
            <input id="contact-form-tags"
              value={form.tagsText}
              onChange={(e) => setForm((p) => ({ ...p, tagsText: e.target.value }))}
              type="text"
              data-testid="contact-input-tags"
              placeholder={availableTags.slice(0, 3).join(', ') || 'vip, enterprise'}
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>
        </div>

        {templates.length > 0 && (
          <div className="pt-3 border-t border-[#E5E7EB] space-y-2.5">
            <h4 className="text-xs font-semibold uppercase text-[#4B5563]">
              {t('customFields.title')}
            </h4>
            <DynamicCustomFieldsSection
              value={customAttrs}
              onChange={setCustomAttrs}
              templates={templates}
            />
          </div>
        )}

        <div className="pt-3 border-t border-[#E5E7EB] flex justify-end gap-2">
          <button
            type="button"
            className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="btn-save-contact-modal"
            disabled={saving || !form.name.trim()}
            className="h-9 px-5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {contact ? t('common.save') : t('common.create')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
