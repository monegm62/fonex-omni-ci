import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MyInvitation } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { AnswerInvitationDialog, type InvitationAnswer } from './AnswerInvitationDialog';
import { invitationErrorText } from '@/app/invitationErrors';

const STATES: MyInvitation['state'][] = ['pending', 'accepted', 'rejected'];

/** My Invitations (reference: Workspaces Hub > Invitations): what other people invited me to. */
export function MyInvitationsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [state, setState] = useState<MyInvitation['state']>('pending');
  const [invitations, setInvitations] = useState<MyInvitation[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [answering, setAnswering] = useState<InvitationAnswer | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let stale = false;
    setInvitations(null);
    setLoadError(null);
    useAuthStore
      .getState()
      .api.listMyInvitations(state)
      .then(
        (res) => {
          if (!stale) setInvitations(res.invitations);
        },
        (err: unknown) => {
          if (!stale) setLoadError(invitationErrorText(err, t));
        }
      );
    return () => {
      stale = true;
    };
  }, [state, round, t]);

  async function send({ invitation, verb }: InvitationAnswer): Promise<void> {
    const auth = useAuthStore.getState();
    try {
      await auth.api.answerInvitation(invitation.id, verb);
    } catch (err) {
      pushToast({ type: 'error', title: invitationErrorText(err, t) });
      setRound((n) => n + 1);
      return;
    } finally {
      setAnswering(null);
    }
    setState(verb === 'accept' ? 'accepted' : 'rejected');
    // The new workspace is part of the person's profile now.
    if (verb === 'accept') await auth.hydrateFromApi().catch(() => undefined);
  }

  return (
    <div data-testid="my-invitations-view">
      <OmniBreadcrumbCard
        items={[
          { label: t('topbar.workspacesHub'), to: '/workspaces' },
          { label: t('workspacesHub.invitations') },
        ]}
        subtitle={t('invitations.title')}
      />
      <div className="mb-5">
        <OmniPillTabs
          tabs={STATES.map((id) => ({ id, label: t(`invitations.${id}`) }))}
          value={state}
          onChange={(id) => setState(id as MyInvitation['state'])}
        />
      </div>
      <OmniCard>
        <h2 className="text-base font-semibold text-[#101828]">{t(`invitations.${state}Invites`)}</h2>
        {state === 'pending' && (
          <p className="mt-1 text-sm text-[var(--omni-text-secondary)]">
            {t('invitations.pendingIntro')}
          </p>
        )}
        {loadError ? (
          <p role="alert" className="py-6 text-sm font-medium text-[var(--omni-danger)]">
            {loadError}
          </p>
        ) : invitations === null ? (
          <p className="py-6 text-sm text-[var(--omni-text-secondary)]">{t('common.loading')}</p>
        ) : invitations.length === 0 ? (
          <OmniEmptyState title={t('invitations.noResults')} />
        ) : (
          <ul className="mt-4 divide-y divide-[var(--omni-border)]">
            {invitations.map((invitation) => (
              <li
                key={invitation.id}
                className="flex flex-wrap items-center justify-between gap-4 py-4"
              >
                <div>
                  <p className="font-semibold text-[#101828]">
                    <bdi>{invitation.workspace_name}</bdi>
                  </p>
                  <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm text-[var(--omni-text-secondary)]">
                    <div className="flex gap-1.5">
                      <dt>{t('invitations.role')}:</dt>
                      <dd className="text-[#101828]">{t(`roles.${invitation.role}`)}</dd>
                    </div>
                    <div className="flex gap-1.5">
                      <dt>{t('invitations.inviterName')}:</dt>
                      <dd className="text-[#101828]">
                        <bdi>{invitation.inviter_name ?? '—'}</bdi>
                      </dd>
                    </div>
                  </dl>
                </div>
                {state === 'pending' && (
                  <div className="flex gap-3">
                    <OmniButton onClick={() => setAnswering({ invitation, verb: 'accept' })}>
                      {t('invitations.acceptInvitation')}
                    </OmniButton>
                    <OmniButton
                      variant="secondary"
                      onClick={() => setAnswering({ invitation, verb: 'reject' })}
                    >
                      {t('invitations.rejectInvitation')}
                    </OmniButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </OmniCard>
      <AnswerInvitationDialog answer={answering} onClose={() => setAnswering(null)} onConfirm={send} />
    </div>
  );
}
