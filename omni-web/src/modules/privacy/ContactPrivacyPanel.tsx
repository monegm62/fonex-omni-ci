import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { errorText } from './errorText';
import { PrivacyDialog } from './PrivacyDialog';
import { privacyApi, type PrivacyKind, type PrivacySubject } from './privacyApi';

const api = privacyApi();

/** On the contact page, for an Admin: export, permanent deletion and the legal hold. */
export function ContactPrivacyPanel({ contactId }: { contactId: number }) {
  const { t } = useTranslation();
  const [subject, setSubject] = useState<PrivacySubject | null>(null);
  const [dialog, setDialog] = useState<PrivacyKind | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api
      .subject('contact', contactId)
      .then((res) => setSubject(res.subject))
      .catch(() => setSubject(null));
  }, [contactId]);

  useEffect(load, [load]);

  async function hold(on: boolean): Promise<void> {
    setSaving(true);
    try {
      setSubject((await api.hold(contactId, on)).subject);
    } catch (err) {
      useUiStore.getState().pushToast({ type: 'error', title: errorText(err, t) });
    } finally {
      setSaving(false);
    }
  }

  if (!subject || subject.erased) return null;

  return (
    <div data-testid="contact-privacy-panel" className="bg-white rounded-[12px] border border-[#E5E7EB] p-4 space-y-3 text-xs">
      <h3 className="font-semibold text-[#111827]">{t('privacy.title')}</h3>
      <SwitchField
        layout="row"
        label={t('privacy.hold')}
        info={t('privacy.holdInfo')}
        testId="privacy-hold"
        checked={subject.held}
        disabled={saving}
        onChange={(on) => void hold(on)}
      />
      <div className="flex flex-wrap gap-2">
        <OmniButton variant="secondary" className="h-9 flex-1 text-xs" onClick={() => setDialog('export')}>
          {t('privacy.export')}
        </OmniButton>
        <OmniButton
          variant="secondary"
          className="h-9 flex-1 text-xs text-[var(--omni-danger)]"
          disabled={subject.held}
          onClick={() => setDialog('erase')}
        >
          {t('privacy.erase')}
        </OmniButton>
      </div>
      {dialog && (
        <PrivacyDialog subjectType="contact" subjectId={contactId} kind={dialog} onClose={() => setDialog(null)} onDone={load} />
      )}
    </div>
  );
}
