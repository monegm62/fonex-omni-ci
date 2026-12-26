import { useCallback, useEffect, useState } from 'react';
import { Mail, MoreVertical } from 'lucide-react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ApiError, type WorkspaceMember } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ChangeRoleDialog } from './ChangeRoleDialog';
import { InviteUserDialog } from './InviteUserDialog';
import { PrivacyDialog } from '@/modules/privacy/PrivacyDialog';
import type { PrivacyKind } from '@/modules/privacy/privacyApi';
import { MemberFilters, type MemberFilterValue } from './MemberFilters';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';

/** Reference format: DD/MM/YYYY hh:mm AM/PM. Null renders an em dash. */
function formatLastActivity(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours24 = date.getHours();
  const meridiem = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return (
    `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ` +
    `${pad(hours12)}:${pad(date.getMinutes())} ${meridiem}`
  );
}

/**
 * Organization users screen (reference org-users): "Manage Teams" with
 * Username/Roles filters and the Name · Email · Title · Last Activity table.
 */
export function OrganizationUsersView() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const currentUserId = useAuthStore((s) => s.user?.chatwoot_user_id);

  const [filters, setFilters] = useState<MemberFilterValue>({ q: '', role: '' });
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [changeRoleFor, setChangeRoleFor] = useState<WorkspaceMember | null>(null);
  const [removeFor, setRemoveFor] = useState<WorkspaceMember | null>(null);
  const [removing, setRemoving] = useState(false);
  const [privacyFor, setPrivacyFor] = useState<{ id: number; kind: PrivacyKind } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const refresh = useCallback(() => setRefreshTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    async function fetchMembers(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.listMembers(filters);
        if (!cancelled) {
          setMembers(res.members);
          setLoadError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof ApiError ? err.message : t('common.error'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void fetchMembers();
    return () => {
      cancelled = true;
    };
  }, [filters, refreshTick, t]);

  async function confirmRemove(): Promise<void> {
    if (!removeFor) return;
    setRemoving(true);
    try {
      await useAuthStore.getState().api.removeMember(removeFor.user_id);
      // Reference success text is for deleting a user; removal from this
      // workspace reuses it in S1 (flagged in the report open questions).
      pushToast({ type: 'success', title: t('organization.success.userDeleted') });
      setRemoveFor(null);
      refresh();
    } catch (err) {
      pushToast({
        type: 'error',
        title: err instanceof ApiError ? err.message : t('organization.errors.deletingUser'),
      });
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div data-testid="organization-users-view">
      <OmniBreadcrumbCard
        items={[{ label: t('nav.organization') }, { label: t('organization.title') }]}
        actions={
          <>
            <OmniButton
              variant="secondary"
              onClick={() => void navigate('/organization/users/invitations')}
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              {t('workspacesHub.invitations')}
            </OmniButton>
            <OmniButton onClick={() => setInviteOpen(true)}>
              {t('organization.inviteUsers')}
            </OmniButton>
          </>
        }
      />

      <MemberFilters value={filters} onChange={setFilters} />

      <OmniCard padded={false}>
        {loadError ? (
          <p role="alert" className="px-6 py-8 text-sm font-medium text-[var(--omni-danger)]">
            {loadError}
          </p>
        ) : loading && members.length === 0 ? (
          <p className="px-6 py-8 text-sm text-[var(--omni-text-secondary)]">
            {t('common.loading')}
          </p>
        ) : members.length === 0 ? (
          <OmniEmptyState title={t('monitor.membersTable.empty')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="bg-[var(--omni-tint-strong)] text-start">
                  <th scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                    {t('organization.name')}
                  </th>
                  <th scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                    {t('organization.email')}
                  </th>
                  <th scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                    {t('organization.titleColumn')}
                  </th>
                  <th scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                    {t('organization.lastActivity')}
                  </th>
                  <th scope="col" className="px-6 py-3">
                    <span className="sr-only">{t('common.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.user_id} className="border-t border-[var(--omni-border)]">
                    <td className="px-6 py-3">
                      <span className="flex items-center gap-3">
                        <span
                          aria-hidden="true"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#101828] text-xs font-bold text-white"
                        >
                          {member.initials}
                        </span>
                        <span className="font-medium text-[#101828]">{member.name}</span>
                      </span>
                    </td>
                    <td className="px-6 py-3 text-[var(--omni-text-secondary)]">
                      {member.email}
                    </td>
                    {/* Title column shows the member role, like the
                        reference picture org-users.jpg. */}
                    <td className="px-6 py-3 text-[var(--omni-text-secondary)]">
                      {t(`roles.${member.role}`)}
                    </td>
                    <td className="px-6 py-3 text-[var(--omni-text-secondary)]">
                      {formatLastActivity(member.last_activity_at)}
                    </td>
                    <td className="relative px-6 py-3 text-end">
                      {member.user_id !== currentUserId && (
                        <>
                          <button
                            type="button"
                            data-testid={`member-menu-${member.user_id}`}
                            aria-label={t('common.moreActions')}
                            aria-haspopup="menu"
                            aria-expanded={menuFor === member.user_id}
                            onClick={() =>
                              setMenuFor(menuFor === member.user_id ? null : member.user_id)
                            }
                            className="cursor-pointer rounded-md p-1.5 text-[var(--omni-text-secondary)] hover:bg-gray-100"
                          >
                            <MoreVertical className="h-5 w-5" aria-hidden="true" />
                          </button>
                          {menuFor === member.user_id && (
                            <div
                              role="menu"
                              className="absolute end-6 top-12 z-10 flex w-44 flex-col rounded-lg border border-[var(--omni-border)] bg-white py-1 shadow-lg"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                className="cursor-pointer px-4 py-2 text-start text-sm text-[#101828] hover:bg-gray-100"
                                onClick={() => {
                                  setMenuFor(null);
                                  setChangeRoleFor(member);
                                }}
                              >
                                {t('common.edit')}
                              </button>
                              {(['export', 'erase'] as const).map((kind) => (
                                <button
                                  key={kind}
                                  type="button"
                                  role="menuitem"
                                  className="cursor-pointer px-4 py-2 text-start text-sm text-[#101828] hover:bg-gray-100"
                                  onClick={() => {
                                    setMenuFor(null);
                                    setPrivacyFor({ id: member.user_id, kind });
                                  }}
                                >
                                  {t(`privacy.${kind}`)}
                                </button>
                              ))}
                              <button
                                type="button"
                                role="menuitem"
                                className="cursor-pointer px-4 py-2 text-start text-sm text-[var(--omni-danger)] hover:bg-gray-100"
                                onClick={() => {
                                  setMenuFor(null);
                                  setRemoveFor(member);
                                }}
                              >
                                {t('common.delete')}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </OmniCard>

      {privacyFor && (
        <PrivacyDialog
          subjectType="user"
          subjectId={privacyFor.id}
          kind={privacyFor.kind}
          onClose={() => setPrivacyFor(null)}
          onDone={refresh}
        />
      )}
      <InviteUserDialog open={inviteOpen} onClose={() => setInviteOpen(false)} />
      <ChangeRoleDialog
        member={changeRoleFor}
        onClose={() => setChangeRoleFor(null)}
        onChanged={refresh}
      />
      <Modal
        open={removeFor !== null}
        onClose={() => setRemoveFor(null)}
        testId="remove-member-dialog"
        ariaLabel={t('organization.confirmAction')}
        overlayClassName="bg-black/45"
        panelClassName="w-full max-w-md flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
      >
        <div className="border-b border-[#E5E7EB] px-6 py-4">
          <h2 className="text-lg font-semibold text-[#101828]">
            {t('organization.confirmAction')}
          </h2>
        </div>
        <div className="flex flex-col gap-2 px-6 py-5">
          <p className="text-sm font-semibold text-[#101828]">
            {t('organization.removeConfirmTitle')}
          </p>
          <p className="text-sm text-[var(--omni-text-secondary)]">
            {t('organization.removeConfirmBody')}
          </p>
        </div>
        <div className="flex items-center justify-end gap-3 border-t border-[#E5E7EB] px-6 py-4">
          <OmniButton variant="ghost" onClick={() => setRemoveFor(null)} disabled={removing}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton variant="danger" onClick={() => void confirmRemove()} disabled={removing}>
            {t('organization.removeUser')}
          </OmniButton>
        </div>
      </Modal>
    </div>
  );
}
