import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { ApiError, type WorkspaceMember } from '@/app/api';
import type { OmniRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { RoleCards } from './RoleCards';

export interface ChangeRoleDialogProps {
  member: WorkspaceMember | null;
  onClose: () => void;
  onChanged: () => void;
}

/** Change Role dialog: the same role cards as Invite, current role preselected. */
export function ChangeRoleDialog({ member, onClose, onChanged }: ChangeRoleDialogProps) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [role, setRole] = useState<OmniRole | ''>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRole(member?.role ?? '');
  }, [member]);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!member || !role) return;
    setBusy(true);
    try {
      await useAuthStore.getState().api.changeMemberRole(member.user_id, role);
      pushToast({ type: 'success', title: t('organization.success.roleChanged') });
      onClose();
      onChanged();
    } catch (err) {
      // Guard refusals carry provisional design §10 text from the backend
      // ("You cannot change your own role", "A workspace needs at least one
      // Admin"); anything else falls back to the reference error.
      pushToast({
        type: 'error',
        title: err instanceof ApiError ? err.message : t('organization.errors.changingRole'),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={member !== null}
      onClose={onClose}
      testId="change-role-dialog"
      ariaLabel={t('organization.changeRole')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
    >
      <form onSubmit={(e) => void handleSubmit(e)}>
        <div className="border-b border-[#E5E7EB] px-6 py-4">
          <h2 className="text-lg font-semibold text-[#101828]">
            {t('organization.changeRole')}
          </h2>
          {member && (
            <p className="mt-1 text-sm text-[var(--omni-text-secondary)]">
              {member.name} · {member.email}
            </p>
          )}
        </div>
        <div className="px-6 py-5">
          <RoleCards name="change-role" value={role} onChange={setRole} />
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
          <OmniButton variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" disabled={busy || !role || role === member?.role}>
            {t('organization.changeRole')}
          </OmniButton>
        </div>
      </form>
    </Modal>
  );
}
