import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Campaign } from '@/app/api';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { errorKey } from './campaignFormat';
import { LiftCheck } from './LiftCheck';

export type CampaignAction = 'resume' | 'cancel';

interface Props {
  campaign: Campaign;
  action: CampaignAction;
  onClose: () => void;
  /** The server answered, yes or no: the row may have changed. */
  onSettled: () => void;
}

export function CampaignActionDialog({ campaign, action, onClose, onSettled }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const running = useRef(false);
  // Only the server can say that an admin's word would be taken.
  const lifting = action === 'resume' && campaign.restriction?.confirmable === true;

  async function run() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    const { api } = useAuthStore.getState();
    try {
      if (action === 'cancel') await api.cancelCampaign(campaign.id);
      else await api.resumeCampaign(campaign.id, lifting);
      useUiStore.getState().pushToast({
        type: 'success',
        title: t(action === 'cancel' ? 'campaigns.cancelled' : 'campaigns.resumed'),
      });
      onClose();
    } catch (err) {
      const known = errorKey(err);
      const fallback = action === 'cancel' ? 'campaigns.cancelError' : 'campaigns.resumeError';
      setError(t(lifting && known === 'campaigns.error.restricted' ? 'campaigns.restriction.stillBlocked' : (known ?? fallback)));
    } finally {
      running.current = false;
      setBusy(false);
      onSettled();
    }
  }

  const title = lifting ? 'campaigns.restriction.title' : action === 'cancel' ? 'campaigns.cancelTitle' : 'campaigns.resumeTitle';
  const confirm = lifting ? 'campaigns.restriction.confirm' : action === 'cancel' ? 'campaigns.cancel' : 'campaigns.resume';

  return (
    <ConfirmDialog
      title={t(title)}
      confirmLabel={t(confirm)}
      cancelLabel={action === 'cancel' ? t('campaigns.keep') : undefined}
      danger={lifting || action === 'cancel'}
      busy={busy}
      confirmDisabled={lifting && !checked}
      cancelDisabled={busy}
      onConfirm={() => void run()}
      onCancel={onClose}
    >
      {!lifting && <p>{t(action === 'cancel' ? 'campaigns.cancelBody' : 'campaigns.resumeBody')}</p>}
      <p className="font-medium text-[var(--omni-text-primary)]">{campaign.name}</p>
      {lifting && <LiftCheck checked={checked} onChange={setChecked} />}
      {error && (
        <p role="alert" className="text-[var(--omni-danger-dark)]">
          {error}
        </p>
      )}
    </ConfirmDialog>
  );
}
