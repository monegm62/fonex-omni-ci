import { useState, type ChangeEvent } from 'react';
import { Download, Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { FaqImportResponse } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';

export interface FaqImportModalProps {
  defaultLanguage: string;
  languages: string[];
  onClose: () => void;
  onImported: () => void;
}

export function FaqImportModal({
  defaultLanguage,
  languages,
  onClose,
  onImported,
}: FaqImportModalProps) {
  const { t } = useTranslation();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [language, setLanguage] = useState(defaultLanguage || 'en');
  const [onDuplicate, setOnDuplicate] = useState<'skip' | 'update'>('skip');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<FaqImportResponse | null>(null);
  const [isDryRun, setIsDryRun] = useState(false);

  function onFileChange(event: ChangeEvent<HTMLInputElement>): void {
    setSelectedFile(event.target.files?.[0] || null);
    setResult(null);
    setError(null);
  }

  function downloadSampleCsv(): void {
    const sample =
      'language,title,answer,category\nen,Store Hours,"Open Sunday to Thursday 9 AM - 6 PM",General\nar,ساعات العمل,"مفتوح من الأحد إلى الخميس من 9 صباحًا حتى 6 مساءً",عام\n';
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'faq-import-sample.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function runImport(dryRun: boolean): Promise<void> {
    if (!selectedFile) return;
    setLoading(true);
    setError(null);
    setIsDryRun(dryRun);
    try {
      const res = await useAuthStore.getState().api.importFaqs({
        file: selectedFile,
        language,
        on_duplicate: onDuplicate,
        dry_run: dryRun,
      });
      setResult(res);
      if (!dryRun) onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'FAQ import failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="faq-import-modal"
      ariaLabel={t('faq.importFaqs')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-xl rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Upload className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-semibold text-[var(--omni-primary)]">
            {t('faq.importFaqs')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 space-y-4">
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="faq-import-default-language" className="block text-xs font-medium text-[#374151] mb-1">
              {t('faq.defaultLanguage')}
            </label>
            <select id="faq-import-default-language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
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
            <label htmlFor="faq-import-duplicate-policy" className="block text-xs font-medium text-[#374151] mb-1">
              {t('faq.duplicatePolicy')}
            </label>
            <select id="faq-import-duplicate-policy"
              value={onDuplicate}
              onChange={(e) => setOnDuplicate(e.target.value as 'skip' | 'update')}
              className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] bg-white text-xs"
            >
              <option value="skip">{t('faq.duplicates.skip')}</option>
              <option value="update">{t('faq.duplicates.update')}</option>
            </select>
          </div>
        </div>

        <div className="p-4 rounded-xl border border-dashed border-[#D1D5DB] bg-[#F9FAFB] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[#4B5563]">{t('faq.importHint')}</span>
            <button
              type="button"
              className="text-xs font-medium text-[var(--omni-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
              onClick={downloadSampleCsv}
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t('faq.downloadSample')}</span>
            </button>
          </div>
          <input
            type="file"
            accept=".csv,.json,text/csv,application/json"
            data-testid="faq-import-file-input"
            aria-label={t('faq.importFaqs')}
            className="text-xs"
            onChange={onFileChange}
          />
        </div>

        {result && (
          <div
            data-testid="faq-import-result"
            className="p-3.5 rounded-xl bg-[var(--omni-tint)] border border-[var(--omni-primary)]/20 space-y-2 text-xs"
          >
            {isDryRun ? (
              <div className="font-semibold text-[var(--omni-primary)]">
                {t('faq.dryRunSummary', {
                  total: result.total_rows,
                  valid: result.valid_rows ?? 0,
                  errors: result.errors.length,
                })}
              </div>
            ) : (
              <div className="font-semibold text-[#017020]">
                {t('faq.importDoneSummary', {
                  imported: result.imported_count,
                  updated: result.updated_count,
                  skipped: result.skipped_count,
                })}
              </div>
            )}
            {result.errors.length > 0 && (
              <div className="max-h-24 overflow-y-auto text-[11px] text-red-700 space-y-0.5">
                {result.errors.slice(0, 10).map((e) => (
                  <div key={`${e.row}-${e.message}`}>
                    Row {e.row}: {e.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-[#E5E7EB]">
          <button
            type="button"
            className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
            onClick={onClose}
          >
            {t('common.close')}
          </button>
          <button
            type="button"
            data-testid="btn-faq-import-preview"
            disabled={!selectedFile || loading}
            className="h-9 px-4 rounded-lg border border-[var(--omni-primary)] text-[var(--omni-primary)] text-xs font-semibold disabled:opacity-40 cursor-pointer"
            onClick={() => void runImport(true)}
          >
            {t('contacts.previewImport')}
          </button>
          <button
            type="button"
            data-testid="btn-faq-import-commit"
            disabled={!selectedFile || loading}
            className="h-9 px-5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
            onClick={() => void runImport(false)}
          >
            {t('faq.importFaqs')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
