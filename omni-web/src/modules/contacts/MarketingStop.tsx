import { useEffect, useState } from 'react';
import { BellOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

interface MarketingState {
  /** False for a contact without any phone number. */
  available: boolean;
  opted_out: boolean;
}

/** Whether a contact gets marketing messages. An agent may stop them, only an Admin may allow them again. */
export function MarketingStop({ contactId }: { contactId: number }) {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const [state, setState] = useState<MarketingState | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState(null);
    useAuthStore
      .getState()
      .api.request<MarketingState>(`/contacts/${contactId}/marketing`)
      .then((loaded) => !cancelled && setState(loaded))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [contactId]);

  if (!state?.available) return null;

  async function change(optedOut: boolean): Promise<void> {
    setSaving(true);
    try {
      const api = useAuthStore.getState().api;
      setState(
        await api.request<MarketingState>(`/contacts/${contactId}/marketing`, {
          method: 'PUT',
          body: JSON.stringify({ opted_out: optedOut }),
        })
      );
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="marketing-stop" className="flex flex-wrap items-center gap-2 py-2">
      {state.opted_out && <OmniBadge tone="warning">{t('metaSafety.marketingStopped')}</OmniBadge>}
      {state.opted_out && hasRole(role, 'admin') && (
        <OmniButton variant="secondary" disabled={saving} onClick={() => void change(false)}>
          {t('metaSafety.allowMarketing')}
        </OmniButton>
      )}
      {!state.opted_out && hasRole(role, 'agent') && (
        <OmniButton variant="secondary" disabled={saving} onClick={() => void change(true)}>
          <BellOff className="h-4 w-4" aria-hidden="true" />
          {t('metaSafety.stopMarketing')}
        </OmniButton>
      )}
    </div>
  );
}
