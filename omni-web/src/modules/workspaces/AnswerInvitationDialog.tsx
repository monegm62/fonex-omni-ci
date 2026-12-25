import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MyInvitation } from '@/app/api';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';

export interface InvitationAnswer {
  invitation: MyInvitation;
  verb: 'accept' | 'reject';
}

export interface AnswerInvitationDialogProps {
  answer: InvitationAnswer | null;
  onClose: () => void;
  onConfirm: (answer: InvitationAnswer) => Promise<void>;
}

/** The reference's "Invitation Acceptance" and "Invitation Rejection" pop-ups. */
export function AnswerInvitationDialog({ answer, onClose, onConfirm }: AnswerInvitationDialogProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  if (!answer) return null;
  const { verb, invitation } = answer;

  return (
    <Modal
      open
      onClose={onClose}
      testId="answer-invitation-dialog"
      ariaLabel={t(`invitations.${verb}Title`)}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
    >
      <div className="border-b border-[#E5E7EB] px-6 py-4">
        <h2 className="text-lg font-semibold text-[#101828]">{t(`invitations.${verb}Title`)}</h2>
      </div>
      <div className="flex flex-col gap-2 px-6 py-5">
        <p className="text-sm font-semibold text-[#101828]">
          <bdi>{invitation.workspace_name}</bdi>
        </p>
        <p className="text-sm font-semibold text-[#101828]">{t(`invitations.${verb}Question`)}</p>
        <p className="text-sm text-[var(--omni-text-secondary)]">{t(`invitations.${verb}Note`)}</p>
      </div>
      <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
        <OmniButton variant="ghost" onClick={onClose} disabled={busy}>
          {t('common.cancel')}
        </OmniButton>
        <OmniButton
          variant={verb === 'accept' ? 'primary' : 'danger'}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onConfirm(answer).finally(() => setBusy(false));
          }}
        >
          {t(`invitations.${verb}Invitation`)}
        </OmniButton>
      </div>
    </Modal>
  );
}
