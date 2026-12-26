import { useEffect, useId, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CampaignAudienceUpload, WhatsappTemplateItem } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { consentPayload, EMPTY_CONSENT, orderedVariables, sampleCsv, tooFewColumns, uploadErrorKey, type ConsentForm } from './campaignFormat';
import { inputClass } from './campaignUi';
import { SkipReasons } from './SkipReasons';
import { toDateField } from '@/lib/dates';

interface Props {
  channelId: number | null;
  template: WhatsappTemplateItem | null;
  /** The file the campaign would use: null while there is none or it must be checked again. */
  onChange: (upload: CampaignAudienceUpload | null) => void;
}

function downloadSample(template: WhatsappTemplateItem | null) {
  // The mark lets a spreadsheet read Arabic column names.
  const url = URL.createObjectURL(new Blob(['\uFEFF', sampleCsv(template)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'audience-sample.csv';
  link.click();
  URL.revokeObjectURL(url);
}

/** Mounted again (by key) for another number, which drops the file: an upload belongs to its number. */
export function AudienceStep({ channelId, template, onChange }: Props) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const [consent, setConsent] = useState<ConsentForm>(EMPTY_CONSENT);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<CampaignAudienceUpload | null>(null);
  const [sentConsent, setSentConsent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => void (request.current += 1), []);

  const current = JSON.stringify(consentPayload(consent));
  const stale = upload !== null && current !== sentConsent;
  const usable = stale || busy ? null : upload;

  useEffect(() => {
    onChange(usable);
  }, [usable, onChange]);

  async function send(next: File) {
    // Ticked consent without its source would be left out of the upload without a word.
    if (channelId === null || busy || (consent.agreed && !consent.source.trim())) return;
    const mine = ++request.current;
    setFile(next);
    setUpload(null);
    setError(null);
    setBusy(true);
    try {
      const res = await useAuthStore.getState().api.uploadCampaignAudience(channelId, next, consentPayload(consent));
      if (mine !== request.current) return;
      setSentConsent(current);
      setUpload(res);
    } catch (err) {
      if (mine === request.current) setError(uploadErrorKey(err));
    } finally {
      if (mine === request.current) setBusy(false);
    }
  }

  const sourceMissing = consent.agreed && !consent.source.trim();
  const number = new Intl.NumberFormat(i18n.language);
  const variables = orderedVariables(template);
  const tooFew = usable !== null && template !== null && tooFewColumns(template, usable.columns);
  const set = (patch: Partial<ConsentForm>) => setConsent((prev) => ({ ...prev, ...patch }));
  const today = toDateField(Date.now()).slice(0, 10);

  return (
    <>
      <div className="mb-4">
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={consent.agreed} onChange={(e) => set({ agreed: e.target.checked })} />
            {t('campaigns.audience.consent')}
          </label>
          <InfoTip text={t('campaigns.audience.consentHelp')} />
        </div>
        {consent.agreed && (
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor={`${ids}source`} className="mb-1 block text-sm">{t('campaigns.audience.source')}</label>
              <input
                id={`${ids}source`}
                className={inputClass}
                maxLength={64}
                aria-required="true"
                aria-invalid={sourceMissing}
                value={consent.source}
                onChange={(e) => set({ source: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor={`${ids}date`} className="mb-1 block text-sm">{t('campaigns.audience.date')}</label>
              <input id={`${ids}date`} type="date" max={today} className={inputClass} value={consent.date} onChange={(e) => set({ date: e.target.value })} />
            </div>
            <div>
              <label htmlFor={`${ids}evidence`} className="mb-1 block text-sm">{t('campaigns.audience.evidence')}</label>
              <input id={`${ids}evidence`} className={inputClass} value={consent.evidence} onChange={(e) => set({ evidence: e.target.value })} />
            </div>
          </div>
        )}
      </div>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{t('campaigns.audience.label')}</span>
        <OmniButton variant="ghost" onClick={() => downloadSample(template)}>
          <Download size={16} aria-hidden="true" />
          {t('campaigns.audience.sample')}
        </OmniButton>
      </div>

      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="campaign-file"
        disabled={channelId === null}
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Cleared so that picking the same file again, after fixing it, is noticed.
          e.target.value = '';
          if (picked) void send(picked);
        }}
      />
      <button
        type="button"
        disabled={channelId === null || busy || sourceMissing}
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const dropped = e.dataTransfer.files[0];
          if (dropped) void send(dropped);
        }}
        className="flex w-full cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed border-[var(--omni-border)] px-4 py-6 text-sm hover:border-[var(--omni-primary)] focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/40 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Upload size={20} aria-hidden="true" />
        {channelId === null ? (
          t('campaigns.audience.pickChannel')
        ) : busy ? (
          t('campaigns.audience.uploading')
        ) : upload || error ? (
          t('campaigns.audience.another')
        ) : (
          <>
            <span className="font-medium">{t('campaigns.audience.drop')}</span>
            <span className="text-[var(--omni-text-secondary)]">{t('campaigns.audience.click')}</span>
          </>
        )}
      </button>

      {error && (
        <div role="alert" className="mt-3 text-sm text-[var(--omni-danger-dark)]">
          <p className="font-semibold">{t('campaigns.uploadError.heading')}</p>
          <p>{t(error)}</p>
        </div>
      )}

      {upload && (
        <div className="mt-3 rounded-lg border border-[var(--omni-border)] p-3 text-sm" role="status">
          <p dir="ltr" className="w-fit font-medium">{upload.file_name}</p>
          <p>
            {t('campaigns.audience.rows')}: {number.format(upload.row_count)} · {t('campaigns.audience.valid')}:{' '}
            <strong>{t('campaigns.audience.upTo', { n: number.format(upload.valid_count) })}</strong>
          </p>
          <SkipReasons skipped={upload.skipped} />
          {upload.valid_count === 0 && <p className="mt-2 text-[var(--omni-danger-dark)]">{t('campaigns.audience.noneValid')}</p>}
          {tooFew && (
            <p className="mt-2 text-[var(--omni-danger-dark)]">{t('campaigns.audience.tooFewColumns', { n: variables.length })}</p>
          )}
        </div>
      )}

      {stale && file && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          <span role="status" className="text-[#B54708]">{t('campaigns.audience.consentChanged')}</span>
          <OmniButton variant="secondary" disabled={sourceMissing} onClick={() => void send(file)}>{t('campaigns.audience.recheck')}</OmniButton>
        </div>
      )}

      {variables.length > 0 && (
        <div className="mt-4 text-sm" data-testid="campaign-mapping">
          <p className="flex items-center gap-1 font-medium">
            {t('campaigns.audience.mapping')}
            <InfoTip text={t('campaigns.audience.mappingHelp')} />
          </p>
          <ul>
            {variables.map((name, i) => {
              // Positional {{n}} takes the n-th column after the phone, a named one its place in the body.
              const column = upload?.columns[(template?.parameter_format === 'named' ? i : Number(name) - 1) + 1];
              return (
                <li key={name} className="flex gap-3 py-0.5">
                  <code dir="ltr" className="rounded bg-[#FEF0C7] px-1.5">{`{{${name}}}`}</code>
                  <bdi>{column ?? (upload ? t('campaigns.audience.noColumn') : '—')}</bdi>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
