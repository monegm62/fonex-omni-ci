import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { contactMergeApi, type MergeContactSummary, type MergePreview } from './contactMergeApi';

const COLUMN_LABELS: Record<string, string> = {
  name: 'contacts.fields.name',
  email: 'contacts.fields.email',
  phone_number: 'contacts.fields.phone',
  gender: 'contacts.fields.gender',
  country: 'contacts.fields.country',
  preferred_language: 'contacts.fields.language',
};

function shown(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export function MergeContactsModal({
  contact,
  suggestions,
  initialOther,
  fieldLabels,
  onClose,
  onMerged,
}: {
  contact: MergeContactSummary;
  suggestions: MergeContactSummary[];
  initialOther: MergeContactSummary | null;
  fieldLabels: Record<string, string>;
  onClose: () => void;
  onMerged: (contactId: number) => void;
}) {
  const { t } = useTranslation();
  const [other, setOther] = useState<MergeContactSummary | null>(initialOther);
  const [keepId, setKeepId] = useState(contact.id);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MergeContactSummary[]>([]);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [error, setError] = useState(false);
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      useAuthStore
        .getState()
        .api.listContacts({ q: query.trim(), per_page: 10 })
        .then((res) => {
          if (!cancelled) setResults(res.contacts.filter((c) => c.id !== contact.id));
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, contact.id]);

  useEffect(() => {
    setPreview(null);
    if (!other) return;
    let cancelled = false;
    setError(false);
    contactMergeApi
      .preview(contact.id, other.id, keepId)
      .then((res) => {
        if (!cancelled) setPreview(res);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [contact.id, other, keepId]);

  async function submit(): Promise<void> {
    if (!other) return;
    setMerging(true);
    setError(false);
    try {
      const res = await contactMergeApi.merge(contact.id, other.id, keepId);
      useUiStore.getState().pushToast({ type: 'success', title: t('contactMerge.success') });
      onMerged(res.contact_id);
    } catch {
      setError(true);
      setMerging(false);
    }
  }

  const label = (key: string): string =>
    key.startsWith('custom.')
      ? (fieldLabels[key.slice(7)] ?? key.slice(7))
      : COLUMN_LABELS[key]
        ? t(COLUMN_LABELS[key])
        : key;
  const list = query.trim() ? results : suggestions;

  return (
    <Modal
      open
      onClose={onClose}
      ariaLabel={t('contactMerge.title')}
      panelClassName="bg-white rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold text-[var(--omni-primary)]">{t('contactMerge.title')}</h2>
          <InfoTip text={t('contactMerge.info')} testId="info-contact-merge" />
        </div>
        <button type="button" aria-label={t('common.close')} className="p-1 cursor-pointer" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>

      {!other ? (
        <div className="space-y-2">
          <input
            type="search"
            aria-label={t('contactMerge.search')}
            placeholder={t('contactMerge.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB]"
          />
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              className="w-full p-2.5 rounded-lg border border-[#E5E7EB] hover:border-[var(--omni-primary)] text-start cursor-pointer"
              onClick={() => setOther(c)}
            >
              <span className="block font-semibold">{c.name}</span>
              <span className="block text-[#6B7280]" dir="ltr">
                {[c.phone_number, c.email].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <fieldset className="grid grid-cols-2 gap-3">
            {[contact, other].map((c) => (
              <label key={c.id} className="rounded-lg border border-[#E5E7EB] p-3 flex gap-2 cursor-pointer">
                <input type="radio" name="keep" checked={keepId === c.id} onChange={() => setKeepId(c.id)} />
                <span className="min-w-0">
                  <span className="block font-semibold break-words">{c.name}</span>
                  <span className="block text-[#6B7280] break-words" dir="ltr">
                    {[c.phone_number, c.email].filter(Boolean).join(' · ')}
                  </span>
                  <span className={keepId === c.id ? 'block text-[#047857]' : 'block text-[#B91C1C]'}>
                    {t(keepId === c.id ? 'contactMerge.toBeKept' : 'contactMerge.toBeDeleted')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          {preview && (
            <div className="space-y-2">
              <h3 className="font-semibold">{t('contactMerge.summary')}</h3>
              <table className="w-full table-fixed border-collapse">
                <thead>
                  <tr className="text-[#6B7280] text-start">
                    <th className="text-start font-medium py-1">{t('contactMerge.field')}</th>
                    <th className="text-start font-medium">{t('contactMerge.toBeKept')}</th>
                    <th className="text-start font-medium">{t('contactMerge.toBeDeleted')}</th>
                    <th className="text-start font-medium">{t('contactMerge.result')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.fields.map((row) => (
                    <tr key={row.key} className="border-t border-[#F1F5F9] align-top">
                      <td className="py-1.5 pe-2 break-words">{label(row.key)}</td>
                      <td className="pe-2 break-words">
                        <bdi>{shown(row.keep)}</bdi>
                      </td>
                      <td className="pe-2 break-words">
                        <bdi>{shown(row.other)}</bdi>
                      </td>
                      <td className="break-words">
                        <bdi>{shown(row.result)}</bdi>
                        {row.outcome !== 'kept' && (
                          <span className={row.outcome === 'lost' ? 'block text-[#B91C1C]' : 'block text-[#047857]'}>
                            {t(`contactMerge.outcomes.${row.outcome}`)}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.tags.length > 0 && (
                <p>
                  {t('contacts.fields.tags')}: {preview.tags.join(', ')}
                </p>
              )}
              <p>{t('contactMerge.moving', { ...preview.moving })}</p>
              {preview.blocked && <p className="text-[#B91C1C]">{t('contactMerge.blocked')}</p>}
              <p className="text-[#B91C1C] font-semibold">{t('contactMerge.deleteWarning', { name: preview.other.name })}</p>
            </div>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="text-[#B91C1C]">
          {t('contactMerge.error')}
        </p>
      )}

      <div className="flex justify-end gap-2">
        {other && (
          <OmniButton variant="ghost" className="h-9" onClick={() => setOther(null)}>
            {t('contactMerge.change')}
          </OmniButton>
        )}
        <OmniButton variant="secondary" className="h-9" onClick={onClose}>
          {t('common.cancel')}
        </OmniButton>
        <OmniButton variant="danger" className="h-9" disabled={!preview || merging} onClick={() => void submit()}>
          {t('contactMerge.submit')}
        </OmniButton>
      </div>
    </Modal>
  );
}
