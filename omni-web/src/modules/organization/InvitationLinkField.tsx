import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { useUiStore } from '@/stores/ui.store';

/** Shown once, when the server cannot send the e-mail: the Admin hands the link over. */
export function InvitationLinkField({ link }: { link: string }) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [copied, setCopied] = useState(false);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      pushToast({ type: 'error', title: t('invitations.copyFailed') });
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1 text-sm font-medium text-[#101828]">
        <label htmlFor="invitation-link">{t('invitations.link')}</label>
        <InfoTip text={t('invitations.errors.wrong_email')} testId="invitation-link-help" />
      </span>
      <div className="flex gap-2">
        <input
          id="invitation-link"
          readOnly
          dir="ltr"
          value={link}
          onFocus={(e) => e.target.select()}
          className="h-10 min-w-0 flex-1 rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] px-3 text-sm focus:border-[var(--omni-primary)] focus:outline-none"
        />
        <OmniButton variant="secondary" aria-live="polite" onClick={() => void copy()}>
          {t(copied ? 'invitations.linkCopied' : 'invitations.copyLink')}
        </OmniButton>
      </div>
      <p className="text-sm text-[var(--omni-text-secondary)]">{t('invitations.expiryNote')}</p>
    </div>
  );
}
