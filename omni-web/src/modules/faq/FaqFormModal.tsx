import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { FaqRecordItem } from '@/app/api';

export interface FaqFormModalProps {
  faq?: FaqRecordItem | null;
  defaultLanguage: string;
  languages: string[];
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (payload: {
    language: string;
    title: string;
    answer: string;
    category: string;
    active: boolean;
  }) => void;
}

export function FaqFormModal({
  faq = null,
  defaultLanguage,
  languages,
  saving = false,
  error = null,
  onClose,
  onSubmit,
}: FaqFormModalProps) {
  const { t } = useTranslation();

  const [form, setForm] = useState({
    language: faq?.language || defaultLanguage || 'en',
    title: faq?.title || '',
    answer: faq?.answer || '',
    category: faq?.category || '',
    active: faq ? faq.active : true,
  });

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!form.title.trim() || !form.answer.trim()) return;
    onSubmit({
      language: form.language,
      title: form.title.trim(),
      answer: form.answer.trim(),
      category: form.category.trim(),
      active: form.active,
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="faq-form-modal"
      ariaLabel={faq ? t('faq.editFaq') : t('faq.newFaq')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--omni-primary)]">
          {faq ? t('faq.editFaq') : t('faq.newFaq')}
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

      <form className="p-5 space-y-4" onSubmit={submit}>
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="faq-form-language" className="block text-xs font-medium text-[#374151] mb-1">
              {t('faq.fields.language')} *
            </label>
            <select id="faq-form-language"
              value={form.language}
              onChange={(e) => setForm((p) => ({ ...p, language: e.target.value }))}
              data-testid="faq-input-language"
              className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
            >
              {languages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang === 'ar'
                    ? t('faq.languages.ar')
                    : lang === 'en'
                      ? t('faq.languages.en')
                      : lang.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="faq-form-category" className="block text-xs font-medium text-[#374151] mb-1">
              {t('faq.fields.category')}
            </label>
            <input id="faq-form-category"
              value={form.category}
              onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
            />
          </div>
        </div>

        <div>
          <label htmlFor="faq-form-title" className="block text-xs font-medium text-[#374151] mb-1">
            {t('faq.fields.title')} *
          </label>
          <input id="faq-form-title"
            value={form.title}
            onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))}
            type="text"
            required
            dir={form.language === 'ar' ? 'rtl' : 'ltr'}
            data-testid="faq-input-title"
            className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
          />
        </div>

        <div>
          <label htmlFor="faq-form-answer" className="block text-xs font-medium text-[#374151] mb-1">
            {t('faq.fields.answer')} *
          </label>
          <textarea id="faq-form-answer"
            value={form.answer}
            onChange={(e) => setForm((p) => ({ ...p, answer: e.target.value }))}
            rows={5}
            required
            dir={form.language === 'ar' ? 'rtl' : 'ltr'}
            data-testid="faq-input-answer"
            className="w-full p-3 rounded-lg border border-[#D1D5DB] text-xs"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E7EB]">
          <button
            type="button"
            className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="btn-save-faq"
            disabled={saving || !form.title.trim() || !form.answer.trim()}
            className="h-9 px-5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {faq ? t('common.save') : t('common.create')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
