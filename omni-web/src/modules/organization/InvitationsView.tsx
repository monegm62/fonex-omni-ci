import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkspaceInvitation } from '@/app/api';
import { invitationErrorText } from '@/app/invitationErrors';
import { Modal } from '@/components/shared/Modal';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { EditInvitationDialog } from './EditInvitationDialog';
import { InvitationLinkField } from './InvitationLinkField';
import { InvitationsTable } from './InvitationsTable';
import { InviteUserDialog } from './InviteUserDialog';
import { MemberFilters, type MemberFilterValue } from './MemberFilters';

type Open =
  | { kind: 'invite' }
  | { kind: 'edit' | 'delete'; invitation: WorkspaceInvitation }
  | { kind: 'link'; link: string };

/** Manage Teams > Invitations: who was invited to this workspace, and what became of it. */
export function InvitationsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [filters, setFilters] = useState<MemberFilterValue>({ q: '', role: '' });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<WorkspaceInvitation[] | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);

  const close = useCallback(() => setOpen(null), []);
  const refresh = useCallback(() => setRound((n) => n + 1), []);

  useEffect(() => {
    let stale = false;
    async function load(): Promise<void> {
      try {
        const res = await useAuthStore.getState().api.listInvitations({ ...filters, page });
        if (stale) return;
        const pages = Math.max(1, Math.ceil(res.meta.total / res.meta.per_page));
        // The last row of the last page was deleted.
        if (page > pages) {
          setPage(pages);
          return;
        }
        setRows(res.invitations);
        setTotal(res.meta.total);
        setTotalPages(pages);
        setLoadError(null);
      } catch (err) {
        if (!stale) setLoadError(invitationErrorText(err, t));
      }
    }
    void load();
    return () => {
      stale = true;
    };
  }, [filters, page, round, t]);

  async function resend(invitation: WorkspaceInvitation): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const sent = await useAuthStore.getState().api.resendInvitation(invitation.id);
      if (sent.link) setOpen({ kind: 'link', link: sent.link });
      else if (sent.email_sent) pushToast({ type: 'success', title: t('invitations.resent') });
      else pushToast({ type: 'error', title: t('invitations.sendFailed') });
    } catch (err) {
      pushToast({ type: 'error', title: invitationErrorText(err, t, t('invitations.sendFailed')) });
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function remove(invitation: WorkspaceInvitation): Promise<void> {
    setBusy(true);
    try {
      await useAuthStore.getState().api.deleteInvitation(invitation.id);
      pushToast({ type: 'success', title: t('invitations.deleted') });
    } catch (err) {
      pushToast({ type: 'error', title: invitationErrorText(err, t, t('invitations.deleteFailed')) });
    } finally {
      setBusy(false);
      close();
      refresh();
    }
  }

  return (
    <div data-testid="invitations-view">
      <OmniBreadcrumbCard
        items={[
          { label: t('organization.title'), to: '/organization/users' },
          { label: t('workspacesHub.invitations') },
        ]}
        actions={
          <OmniButton onClick={() => setOpen({ kind: 'invite' })}>
            {t('organization.inviteUsers')}
          </OmniButton>
        }
      />
      <MemberFilters
        value={filters}
        onChange={(value) => {
          setPage(1);
          setFilters(value);
        }}
      />
      <OmniCard padded={false}>
        {loadError ? (
          <p role="alert" className="px-6 py-8 text-sm font-medium text-[var(--omni-danger)]">
            {loadError}
          </p>
        ) : rows === null ? (
          <p className="px-6 py-8 text-sm text-[var(--omni-text-secondary)]">{t('common.loading')}</p>
        ) : rows.length === 0 ? (
          <OmniEmptyState title={t('invitations.noResults')} />
        ) : (
          <InvitationsTable
            rows={rows}
            onResend={(invitation) => void resend(invitation)}
            onEdit={(invitation) => setOpen({ kind: 'edit', invitation })}
            onDelete={(invitation) => setOpen({ kind: 'delete', invitation })}
          />
        )}
        {totalPages > 1 && (
          <div className="flex items-center justify-end gap-3 border-t border-[var(--omni-border)] px-6 py-4 text-sm">
            <span className="me-auto">
              {t('common.paginationSummary', { page, totalPages, total })}
            </span>
            <OmniButton variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {t('common.previous')}
            </OmniButton>
            <OmniButton
              variant="secondary"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
            >
              {t('common.next')}
            </OmniButton>
          </div>
        )}
      </OmniCard>

      <InviteUserDialog open={open?.kind === 'invite'} onClose={close} onInvited={refresh} />
      {open?.kind === 'edit' && (
        <EditInvitationDialog invitation={open.invitation} onClose={close} onSaved={refresh} />
      )}
      {open?.kind === 'delete' && (
        <ConfirmDialog
          title={t('organization.confirmAction')}
          confirmLabel={t('common.delete')}
          busy={busy}
          testId="delete-invitation-dialog"
          onCancel={close}
          onConfirm={() => void remove(open.invitation)}
        >
          <p className="font-medium text-[#101828]">
            <bdi>{open.invitation.name}</bdi> · <bdi>{open.invitation.email}</bdi>
          </p>
        </ConfirmDialog>
      )}
      {open?.kind === 'link' && (
        <Modal
          open
          onClose={close}
          testId="invitation-link-dialog"
          ariaLabel={t('invitations.resend')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-xl rounded-2xl bg-white p-6 space-y-5 shadow-xl"
        >
          <h2 className="text-lg font-semibold text-[#101828]">{t('invitations.resend')}</h2>
          <InvitationLinkField link={open.link} />
          <div className="flex justify-end">
            <OmniButton onClick={close}>{t('common.close')}</OmniButton>
          </div>
        </Modal>
      )}
    </div>
  );
}
