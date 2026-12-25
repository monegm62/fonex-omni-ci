import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SlaPolicy, SlaSettings } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { EMPTY_POLICY, SlaPolicyForm, type PolicyDraft } from './SlaPolicyForm';

const ICON = 'h-8 w-8 inline-flex items-center justify-center rounded-lg hover:bg-gray-100 disabled:opacity-40 cursor-pointer';

export function SlaSettingsView() {
  const { t } = useTranslation();
  const [data, setData] = useState<SlaSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<PolicyDraft | null>(null);
  const [deleting, setDeleting] = useState<SlaPolicy | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await useAuthStore.getState().api.getSlaSettings());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('sla.saveFailed') });
    }
    await load();
  }

  function move(index: number, step: -1 | 1): void {
    if (!data) return;
    const ids = data.policies.map((p) => p.id);
    [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
    void run(() => useAuthStore.getState().api.orderSlaPolicies(ids));
  }

  const summary = (p: SlaPolicy) =>
    [
      p.first_response_min && `${t('sla.firstResponse')}: ${p.first_response_min}`,
      p.next_response_min && `${t('sla.nextResponse')}: ${p.next_response_min}`,
      p.resolution_min && `${t('sla.resolution')}: ${p.resolution_min}`,
      t(p.business_hours ? 'sla.businessHours' : 'sla.calendarHours'),
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <div data-testid="sla-settings-view" className="space-y-4">
      <OmniBreadcrumbCard items={[{ label: t('sla.title') }]} badge={<InfoTip text={t('sla.info')} testId="sla-info" />} />
      {failed && (
        <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
          {t('sla.loadFailed')}
        </div>
      )}
      {data && (
        <OmniCard>
          <div className="space-y-4 p-4">
            <SwitchField
              testId="toggle-sla"
              label={t('sla.title')}
              checked={data.enabled}
              onChange={(next) => void run(() => useAuthStore.getState().api.setSlaEnabled(next))}
            />
            <ul className="divide-y divide-[var(--omni-border)]">
              {data.policies.map((policy, index) => (
                <li key={policy.id} data-testid={`sla-policy-${policy.id}`} className="flex items-center gap-2 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{policy.name}</p>
                    <p className="text-xs text-[var(--omni-text-secondary)]">{summary(policy)}</p>
                  </div>
                  <button type="button" className={ICON} aria-label={t('sla.moveUp')} disabled={index === 0} onClick={() => move(index, -1)}>
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button type="button" className={ICON} aria-label={t('sla.moveDown')} disabled={index === data.policies.length - 1} onClick={() => move(index, 1)}>
                    <ArrowDown className="h-4 w-4" />
                  </button>
                  <button type="button" className={ICON} aria-label={t('common.edit')} onClick={() => setEditing(policy)}>
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button type="button" className={ICON} aria-label={t('common.delete')} onClick={() => setDeleting(policy)}>
                    <Trash2 className="h-4 w-4 text-red-600" />
                  </button>
                </li>
              ))}
            </ul>
            <OmniButton data-testid="sla-add" onClick={() => setEditing(EMPTY_POLICY)}>
              {t('sla.add')}
            </OmniButton>
          </div>
        </OmniCard>
      )}
      {editing && data && (
        <SlaPolicyForm
          initial={editing}
          options={data.options}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
      {deleting && (
        <Modal open onClose={() => setDeleting(null)} ariaLabel={t('common.delete')} testId="sla-delete">
          <div className="space-y-4 p-5">
            <p className="text-sm font-semibold">
              {t('common.delete')}: {deleting.name}
            </p>
            <div className="flex justify-end gap-2">
              <OmniButton variant="secondary" onClick={() => setDeleting(null)}>
                {t('common.cancel')}
              </OmniButton>
              <OmniButton
                data-testid="sla-delete-confirm"
                onClick={() => {
                  const { id } = deleting;
                  setDeleting(null);
                  void run(() => useAuthStore.getState().api.deleteSlaPolicy(id));
                }}
              >
                {t('common.delete')}
              </OmniButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
