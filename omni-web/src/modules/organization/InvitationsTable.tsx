import { useTranslation } from 'react-i18next';
import type { WorkspaceInvitation } from '@/app/api';
import { OmniBadge, type OmniBadgeProps } from '@/design-system/OmniBadge';
import { ActionsMenu } from '@/modules/agentic-ai/AgenticAiParts';

const STATUS_TONES: Record<WorkspaceInvitation['status'], OmniBadgeProps['tone']> = {
  accepted: 'success',
  pending: 'warning',
  rejected: 'danger',
  expired: 'neutral',
};

const COLUMNS = ['invitations.userName', 'invitations.emailColumn', 'invitations.status', 'invitations.role'];

export interface InvitationsTableProps {
  rows: WorkspaceInvitation[];
  onResend: (invitation: WorkspaceInvitation) => void;
  onEdit: (invitation: WorkspaceInvitation) => void;
  onDelete: (invitation: WorkspaceInvitation) => void;
}

export function InvitationsTable({ rows, onResend, onEdit, onDelete }: InvitationsTableProps) {
  const { t } = useTranslation();

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-start text-sm">
        <thead>
          <tr className="bg-[var(--omni-table-header)]">
            {COLUMNS.map((key) => (
              <th key={key} scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                {t(key)}
              </th>
            ))}
            <th scope="col" className="px-6 py-3">
              <span className="sr-only">{t('common.actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((invitation) => (
            <tr key={invitation.id} className="border-t border-[var(--omni-border)]">
              <td className="px-6 py-3">
                <span className="flex items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#101828] text-xs font-bold text-white"
                  >
                    {invitation.initials}
                  </span>
                  <bdi className="font-medium text-[#101828]">{invitation.name}</bdi>
                </span>
              </td>
              <td className="px-6 py-3 text-[var(--omni-text-secondary)]">
                <bdi>{invitation.email}</bdi>
              </td>
              <td className="px-6 py-3">
                <OmniBadge tone={STATUS_TONES[invitation.status]}>
                  {t(`invitations.statuses.${invitation.status}`)}
                </OmniBadge>
              </td>
              <td className="px-6 py-3 text-[var(--omni-text-secondary)]">
                {t(`roles.${invitation.role}`)}
              </td>
              <td className="px-6 py-3">
                {/* An expired one still waits for an answer: it can be sent again. */}
                {(invitation.status === 'pending' || invitation.status === 'expired') && (
                  <div className="flex justify-end">
                    <ActionsMenu
                      label={t('common.moreActions')}
                      testId={`invitation-menu-${invitation.id}`}
                      items={[
                        { id: 'resend', label: t('invitations.resend'), onSelect: () => onResend(invitation) },
                        { id: 'edit', label: t('common.edit'), onSelect: () => onEdit(invitation) },
                        { id: 'delete', label: t('common.delete'), danger: true, onSelect: () => onDelete(invitation) },
                      ]}
                    />
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
