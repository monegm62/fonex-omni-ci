import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { ContactImportDryRunResponse, ContactImportStatusItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';

export interface ContactImportModalProps {
  onClose: () => void;
  onCompleted: () => void;
}

export function ContactImportModal({ onClose, onCompleted }: ContactImportModalProps) {
  const { t } = useTranslation();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dryRun, setDryRun] = useState<ContactImportDryRunResponse | null>(null);
  const [activeImport, setActiveImport] = useState<ContactImportStatusItem | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onCompletedRef = useRef(onCompleted);

  useEffect(() => {
    onCompletedRef.current = onCompleted;
  }, [onCompleted]);

  function stopPolling(): void {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }

  useEffect(() => {
    return () => stopPolling();
  }, []);

  function onFileChange(event: ChangeEvent<HTMLInputElement>): void {
    setSelectedFile(event.target.files?.[0] || null);
    setDryRun(null);
    setActiveImport(null);
    setError(null);
  }

  async function runDryPreview(): Promise<void> {
    if (!selectedFile) return;
    setLoading(true);
    setError(null);
    try {
      const res = await useAuthStore.getState().api.dryRunContactImport(selectedFile);
      setDryRun(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Preview failed');
    } finally {
      setLoading(false);
    }
  }

  function startPolling(importId: number): void {
    stopPolling();
    pollTimerRef.current = setInterval(async () => {
      try {
        const res = await useAuthStore.getState().api.getContactImportStatus(importId);
        setActiveImport(res.import);
        if (['completed', 'completed_with_errors', 'failed', 'abandoned'].includes(res.import.status)) {
          stopPolling();
          onCompletedRef.current();
        }
      } catch {
        stopPolling();
      }
    }, 1500);
  }

  async function startAsyncImport(): Promise<void> {
    if (!selectedFile) return;
    setLoading(true);
    setError(null);
    try {
      const res = await useAuthStore.getState().api.startContactImport(selectedFile);
      setActiveImport(res.import);
      startPolling(res.import.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed to start');
    } finally {
      setLoading(false);
    }
  }

  const failedHref = activeImport ? safeAttachmentHref(activeImport.failed_records_url) : null;

  return (
    <Modal
      open
      onClose={onClose}
      testId="contact-import-modal"
      ariaLabel={t('contacts.importContacts')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-xl rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Upload className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-semibold text-[var(--omni-primary)]">
            {t('contacts.importContacts')}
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

        <div className="p-4 rounded-xl border border-dashed border-[#D1D5DB] bg-[#F9FAFB] space-y-2">
          <p className="text-xs text-[#4B5563]">{t('contacts.importCsvHint')}</p>
          <input
            type="file"
            accept=".csv,text/csv"
            data-testid="contact-import-file-input"
            aria-label={t('contacts.importContacts')}
            className="text-xs"
            onChange={onFileChange}
          />
        </div>

        {dryRun && !activeImport && (
          <div data-testid="contact-import-preview" className="space-y-2 text-xs">
            <div className="flex items-center gap-4 font-semibold">
              <span>{t('contacts.importStats.total', { n: dryRun.total_rows })}</span>
              <span className="text-[#017020]">
                {t('contacts.importStats.valid', { n: dryRun.valid_rows })}
              </span>
              <span className="text-[#DC3545]">
                {t('contacts.importStats.errors', { n: dryRun.error_rows })}
              </span>
            </div>
            {dryRun.errors.length > 0 && (
              <div className="max-h-28 overflow-y-auto bg-red-50 p-2.5 rounded-lg space-y-1 text-[11px] text-red-700">
                {dryRun.errors.slice(0, 10).map((err) => (
                  <div key={`${err.row}-${err.message}`}>
                    Row {err.row}: {err.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeImport && (
          <div
            data-testid="contact-import-status"
            className="p-4 rounded-xl bg-[var(--omni-tint)] border border-[var(--omni-primary)]/20 space-y-2 text-xs"
          >
            <div className="flex items-center justify-between font-semibold text-[var(--omni-primary)]">
              <span>{activeImport.name}</span>
              <span className="uppercase">{activeImport.status}</span>
            </div>
            <div className="text-[#374151]">
              {activeImport.processed_records} / {activeImport.total_records} ·{' '}
              {activeImport.errors_count} {t('contacts.importErrorsLabel')}
            </div>
            {failedHref && (
              <a
                href={failedHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block text-[var(--omni-primary)] underline"
              >
                {t('contacts.downloadFailedRows')}
              </a>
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
          {!activeImport && (
            <>
              <button
                type="button"
                data-testid="btn-contact-import-preview"
                disabled={!selectedFile || loading}
                className="h-9 px-4 rounded-lg border border-[var(--omni-primary)] text-[var(--omni-primary)] text-xs font-semibold disabled:opacity-40 cursor-pointer"
                onClick={() => void runDryPreview()}
              >
                {t('contacts.previewImport')}
              </button>
              <button
                type="button"
                data-testid="btn-contact-import-start"
                disabled={!selectedFile || loading}
                className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
                onClick={() => void startAsyncImport()}
              >
                {t('contacts.startImport')}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
