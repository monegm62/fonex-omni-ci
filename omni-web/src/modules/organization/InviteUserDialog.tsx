import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { invitationErrorText } from '@/app/invitationErrors';
import type { OmniRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { InvitationLinkField } from './InvitationLinkField';
import { RoleCards } from './RoleCards';

export interface InviteUserDialogProps {
  open: boolean;
  onClose: () => void;
  onInvited?: () => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Invite New User dialog (reference org-invite-user): email, full name, role cards. */
export function InviteUserDialog({ open, onClose, onInvited }: InviteUserDialogProps) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<OmniRole | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  function close(): void {
    setEmail('');
    setFullName('');
    setRole('');
    setError(null);
    setEmailError(null);
    setLink(null);
    onClose();
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setEmailError(email.trim() ? null : t('organization.errors.emailRequired'));
    if (!email.trim() || !fullName.trim()) {
      setError(t('organization.errors.fillAllFields'));
      return;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError(t('organization.errors.invalidEmail'));
      return;
    }
    if (!role) {
      setError(t('organization.errors.selectRole'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const sent = await useAuthStore.getState().api.createInvitation({
        name: fullName.trim(),
        email: email.trim(),
        role,
      });
      onInvited?.();
      if (sent.link) {
        setLink(sent.link);
        return;
      }
      // The invitation exists either way; it can be sent again from the Invitations page.
      pushToast(
        sent.email_sent
          ? { type: 'success', title: t('organization.success.invitationSent') }
          : { type: 'error', title: t('invitations.sendFailed') }
      );
      close();
    } catch (err) {
      setError(invitationErrorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      testId="invite-user-dialog"
      ariaLabel={t('organization.inviteTitle')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
    >
      <div className="border-b border-[#E5E7EB] px-6 py-4">
        <h2 className="text-lg font-semibold text-[#101828]">{t('organization.inviteTitle')}</h2>
      </div>
      {link && (
        <>
          <div className="px-6 py-5">
            <InvitationLinkField link={link} />
          </div>
          <div className="flex justify-end border-t border-[#E5E7EB] px-6 py-4">
            <OmniButton onClick={close}>{t('common.close')}</OmniButton>
          </div>
        </>
      )}
      <form hidden={link !== null} onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className="flex flex-col gap-5 px-6 py-5">
          {error && (
            <p role="alert" className="text-sm font-medium text-[var(--omni-danger)]">
              {error}
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="invite-email" className="text-sm font-medium text-[#101828]">
                {t('organization.emailAddress')}
                <span className="text-[var(--omni-danger)]"> *</span>
              </label>
              <input
                id="invite-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => {
                  if (email && !EMAIL_PATTERN.test(email.trim())) {
                    setError(t('organization.errors.invalidEmail'));
                  }
                }}
                className="h-10 rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] px-3 text-sm focus:border-[var(--omni-primary)] focus:outline-none"
              />
              {emailError && (
                <p className="text-xs font-medium text-[var(--omni-danger)]">{emailError}</p>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="invite-full-name" className="text-sm font-medium text-[#101828]">
                {t('organization.fullName')}
                <span className="text-[var(--omni-danger)]"> *</span>
              </label>
              <input
                id="invite-full-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="h-10 rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] px-3 text-sm focus:border-[var(--omni-primary)] focus:outline-none"
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-[#101828]">
              {t('organization.assignedRole')}
              <span className="text-[var(--omni-danger)]"> *</span>
            </span>
            <RoleCards name="invite-role" value={role} onChange={setRole} />
          </div>
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('invitations.expiryNote')}</p>
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
          <OmniButton variant="ghost" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" disabled={busy}>
            {t('organization.invite')}
          </OmniButton>
        </div>
      </form>
    </Modal>
  );
}
