import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { privacyApi, type FoundSubject, type PrivacyKind, type SubjectType } from './privacyApi';

const TYPES: SubjectType[] = ['contact', 'user'];

/** Finds the person of a new request. Also the way in while the company's other screens are closed. */
export function SubjectPicker({
  workspaceId,
  onClose,
  onPick,
}: {
  workspaceId?: number;
  onClose: () => void;
  onPick: (subject: FoundSubject, kind: PrivacyKind) => void;
}) {
  const { t } = useTranslation();
  const api = useMemo(() => privacyApi(workspaceId), [workspaceId]);
  const [type, setType] = useState<SubjectType>('contact');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<FoundSubject[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFound(null);
    setFailed(false);
    if (query.trim().length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .search(type, query.trim())
        .then((res) => {
          if (!cancelled) setFound(res.subjects);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, type, query]);

  return (
    <Modal
      open
      onClose={onClose}
      testId="privacy-picker"
      ariaLabel={t('privacy.newRequest')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-[#E5E7EB] p-6 space-y-4 text-sm"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-[#101828]">{t('privacy.newRequest')}</h2>
        <button type="button" aria-label={t('app.close')} className="p-1 cursor-pointer" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="flex gap-2">
        <select
          aria-label={t('home.channelTypeCol')}
          data-testid="privacy-picker-type"
          value={type}
          onChange={(event) => setType(event.target.value as SubjectType)}
          className="h-10 rounded-lg border border-[#D0D5DD] bg-white px-3"
        >
          {TYPES.map((one) => (
            <option key={one} value={one}>
              {t(`auditLog.targets.${one}`)}
            </option>
          ))}
        </select>
        <input
          type="search"
          dir="auto"
          aria-label={t(`privacy.search.${type}`)}
          placeholder={t(`privacy.search.${type}`)}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-10 min-w-0 flex-1 rounded-lg border border-[#D0D5DD] px-3"
        />
      </div>
      {failed && (
        <p role="alert" className="text-[var(--omni-danger)]">
          {t('invitations.errors.sign_in_unavailable')}
        </p>
      )}
      {found?.length === 0 && <p className="text-[var(--omni-text-secondary)]">{t('privacy.nobodyFound')}</p>}
      <ul className="space-y-2">
        {found?.map((person) => (
          <li
            key={person.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E7EB] p-3"
            data-testid={`privacy-found-${person.id}`}
          >
            <span className="min-w-0">
              <span className="block font-semibold text-[#101828]">{person.name}</span>
              <span className="block text-xs text-[#6B7280]" dir="ltr">
                {[person.phone_number, person.email].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="flex gap-2">
              <button type="button" className="cursor-pointer underline" onClick={() => onPick(person, 'export')}>
                {t('privacy.export')}
              </button>
              <button
                type="button"
                className="cursor-pointer text-[var(--omni-danger)] underline"
                onClick={() => onPick(person, 'erase')}
              >
                {t('privacy.erase')}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
