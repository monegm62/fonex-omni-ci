import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { InfoTip } from '@/design-system/InfoTip';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { errorText } from './errorText';
import { privacyApi, type PrivacyKind, type PrivacySubject, type SubjectType } from './privacyApi';

/** The order for one person. An erase needs the name typed, as it cannot be undone. */
export function PrivacyDialog({
  subjectType,
  subjectId,
  kind,
  workspaceId,
  onClose,
  onDone,
}: {
  subjectType: SubjectType;
  subjectId: number;
  kind: PrivacyKind;
  workspaceId?: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const api = useMemo(() => privacyApi(workspaceId), [workspaceId]);
  const [subject, setSubject] = useState<PrivacySubject | null>(null);
  const [typed, setTyped] = useState('');
  const [keepText, setKeepText] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .subject(subjectType, subjectId)
      .then((res) => {
        if (!cancelled) setSubject(res.subject);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err, t));
      });
    return () => {
      cancelled = true;
    };
  }, [api, subjectType, subjectId, t]);

  const erase = kind === 'erase';
  const title = erase ? t(`privacy.eraseTitle.${subjectType}`) : t('privacy.export');
  const blocked = subject && (subject.erased ? 'already_erased' : erase && subject.held ? 'legal_hold' : null);
  const confirmed = !erase || typed.trim() === subject?.name;

  async function submit(): Promise<void> {
    setSending(true);
    setError(null);
    try {
      await api.create({
        subject_type: subjectType,
        subject_id: subjectId,
        kind,
        ...(erase ? { confirm_name: typed.trim(), keep_text: keepText } : {}),
      });
      useUiStore.getState().pushToast({ type: 'success', title: t(erase ? 'privacy.eraseOrdered' : 'privacy.exportOrdered') });
      onDone();
      onClose();
    } catch (err) {
      setError(errorText(err, t));
      setSending(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="privacy-dialog"
      ariaLabel={title}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB]"
    >
      <div className="flex items-center justify-between border-b border-[#E5E7EB] px-6 py-4">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-[#101828]">{title}</h2>
          {!erase && <InfoTip text={t(`privacy.exportNote.${subjectType}`)} testId="privacy-export-info" />}
        </div>
        <button type="button" aria-label={t('app.close')} className="p-1 cursor-pointer" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-col gap-4 px-6 py-5 text-sm">
        {!subject && !error && <p className="text-[var(--omni-text-secondary)]">{t('app.loading')}</p>}
        {subject && (
          <>
            <p className="font-semibold text-[#101828]" data-testid="privacy-subject">
              {subject.name}
            </p>
            {blocked ? (
              <p role="alert" className="text-[var(--omni-danger)]">
                {t(`privacy.errors.${blocked}`)}
              </p>
            ) : (
              <>
                {erase && <p className="text-[var(--omni-text-secondary)]">{t(`privacy.eraseWarning.${subjectType}`)}</p>}
                {erase && subject.same_address.length > 0 && (
                  <p className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[#92400E]" data-testid="privacy-same-address">
                    {t('privacy.sameAddress', { names: subject.same_address.map((one) => one.name).join(', ') })}
                  </p>
                )}
                {erase && subjectType === 'contact' && (
                  <SwitchField
                    label={t('privacy.keepText')}
                    info={t('privacy.keepTextInfo')}
                    testId="privacy-keep-text"
                    checked={keepText}
                    onChange={setKeepText}
                  />
                )}
                {erase && (
                  <label className="flex flex-col gap-1.5">
                    <span className="font-medium text-[#101828]">{t(`privacy.typeName.${subjectType}`)}</span>
                    <input
                      type="text"
                      dir="auto"
                      autoComplete="off"
                      value={typed}
                      data-testid="privacy-confirm-name"
                      onChange={(event) => setTyped(event.target.value)}
                      className="h-10 rounded-lg border border-[#D0D5DD] px-3 focus:border-[var(--omni-primary)] focus:outline-none"
                    />
                  </label>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-[var(--omni-danger)]">
            {error}
          </p>
        )}
      </div>

      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
        <OmniButton variant="ghost" onClick={onClose} disabled={sending}>
          {t('app.cancel')}
        </OmniButton>
        <OmniButton
          variant={erase ? 'danger' : 'primary'}
          data-testid="privacy-submit"
          disabled={!subject || Boolean(blocked) || !confirmed || sending}
          onClick={() => void submit()}
        >
          {t(`privacy.${kind}`)}
        </OmniButton>
      </div>
    </Modal>
  );
}
