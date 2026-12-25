import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspaceInvitation } from '@/app/api';
import { invitationErrorText } from '@/app/invitationErrors';
import type { OmniRole } from '@/app/navigation';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { RoleCards } from './RoleCards';

export interface EditInvitationDialogProps {
  invitation: WorkspaceInvitation;
  onClose: () => void;
  onSaved: () => void;
}

/** Name and role of somebody who has not answered yet. The e-mail stays: the link belongs to it. */
export function EditInvitationDialog({ invitation, onClose, onSaved }: EditInvitationDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState(invitation.name);
  const [role, setRole] = useState<OmniRole>(invitation.role);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('organization.errors.fillAllFields'));
      return;
    }
    setBusy(true);
    try {
      await useAuthStore.getState().api.updateInvitation(invitation.id, { name: name.trim(), role });
      onClose();
      onSaved();
    } catch (err) {
      setError(invitationErrorText(err, t));
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="edit-invitation-dialog"
      ariaLabel={t('invitations.editTitle')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
    >
      <form noValidate onSubmit={(e) => void save(e)}>
        <div className="border-b border-[#E5E7EB] px-6 py-4">
          <h2 className="text-lg font-semibold text-[#101828]">{t('invitations.editTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--omni-text-secondary)]">
            <bdi>{invitation.email}</bdi>
          </p>
        </div>
        <div className="flex flex-col gap-5 px-6 py-5">
          {error && (
            <p role="alert" className="text-sm font-medium text-[var(--omni-danger)]">
              {error}
            </p>
          )}
          <label className="flex flex-col gap-1.5 text-sm font-medium text-[#101828]">
            {t('organization.fullName')}
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-10 rounded-md border border-[var(--omni-border)] bg-[#F9FAFB] px-3 text-sm focus:border-[var(--omni-primary)] focus:outline-none"
            />
          </label>
          <RoleCards name="invitation-role" value={role} onChange={setRole} />
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
          <OmniButton variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" disabled={busy}>
            {t('common.saveChanges')}
          </OmniButton>
        </div>
      </form>
    </Modal>
  );
}
