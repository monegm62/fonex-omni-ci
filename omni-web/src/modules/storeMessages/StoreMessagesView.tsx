import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { StoreList } from './StoreList';
import { StoreRuleCard } from './StoreRuleCard';
import { storeMessagesApi, type StoreLogEntry, type StoreSettings } from './api';
import { formatDateTime } from '@/lib/dates';
import { LoadFailed } from '@/design-system/LoadFailed';

/** Messages for store events: the workspace switch, the stores, one rule per event and what happened. Admin only. */
export function StoreMessagesView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [log, setLog] = useState<StoreLogEntry[]>([]);
  const [secret, setSecret] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const failed = useCallback(
    (error: unknown) => {
      const code = error instanceof Error ? error.message : '';
      // The server answers with a code; anything else is shown as it came.
      pushToast({ type: 'error', title: code ? t(`storeMessages.errors.${code}`, { defaultValue: code }) : t('common.error') });
    },
    [pushToast, t]
  );

  const load = useCallback(async () => {
    try {
      const [next, recent] = await Promise.all([storeMessagesApi.settings(), storeMessagesApi.log()]);
      setSettings(next);
      setLog(recent.events);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
      await load();
      return true;
    } catch (error) {
      failed(error);
      return false;
    }
  }

  const testStore = settings?.connections[0];
  const reason = (value: string | null) =>
    value ? t(`storeMessages.reasons.${value}`, { defaultValue: value }) : '';

  return (
    <div data-testid="store-messages-view" className="space-y-5">
      <OmniBreadcrumbCard items={[{ label: t('nav.setup') }, { label: t('storeMessages.title') }]} />

      {loadFailed && <LoadFailed className="omni-card p-6" onRetry={() => void load()} />}
      {!loadFailed && settings && (
        <>
          <div className="rounded-[12px] border border-[#E5E7EB] bg-white p-5">
            <SwitchField
              layout="row"
              testId="toggle-store-events"
              label={t('storeMessages.title')}
              checked={settings.enabled}
              onChange={(next) =>
                void act(() => useAuthStore.getState().api.updateLivechatSettings({ store_events_enabled: next }))
              }
            />
          </div>

          {secret && (
            <div role="status" data-testid="store-secret-once" className="rounded-[12px] border border-[#E5E7EB] bg-white p-4">
              <p className="text-sm font-semibold">{t('storeMessages.secretOnce')}</p>
              <code dir="ltr" className="block break-all text-sm">
                {secret}
              </code>
            </div>
          )}

          <StoreList
            stores={settings.connections}
            onAdd={(input) => act(async () => setSecret((await storeMessagesApi.addStore(input)).secret))}
            onUpdate={(id, input) => void act(() => storeMessagesApi.updateStore(id, input))}
            onRemove={(id) => void act(() => storeMessagesApi.removeStore(id))}
            onRenew={(id) => void act(async () => setSecret((await storeMessagesApi.renewSecret(id)).secret))}
          />

          <section className="space-y-2">
            <h2 className="text-[15px] font-semibold">{t('storeMessages.automated')}</h2>
            <ul className="space-y-2">
              {settings.rules.map((rule) => (
                <StoreRuleCard
                  key={`${rule.event_type}-${JSON.stringify(rule)}`}
                  rule={rule}
                  channels={settings.channels}
                  values={settings.values}
                  askConsent={!settings.consent_statement}
                  onSave={(next) => void act(() => storeMessagesApi.saveRule(next))}
                  onTest={testStore ? () => void act(() => storeMessagesApi.test(testStore.id, rule.event_type)) : undefined}
                />
              ))}
            </ul>
          </section>

          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold">{t('storeMessages.recent')}</h2>
              {settings.queued > 0 && (
                <button
                  type="button"
                  data-testid="btn-cancel-queued"
                  className="min-h-9 cursor-pointer rounded-lg border border-[var(--omni-border)] px-3 text-sm font-medium"
                  onClick={() => void act(() => storeMessagesApi.cancelQueued())}
                >
                  {t('storeMessages.cancelQueued', { count: settings.queued })}
                </button>
              )}
            </div>
            <ul data-testid="store-event-log" className="divide-y divide-[#E5E7EB] rounded-[12px] border border-[#E5E7EB] bg-white">
              {log.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                  <span className="font-semibold">
                    {t(`storeMessages.events.${entry.event_type}`, { defaultValue: entry.event_type })}
                  </span>
                  <bdi>{entry.order_number}</bdi>
                  <span className="min-w-0 flex-1">
                    {t(`storeMessages.status.${entry.status}`)} {reason(entry.reason)}
                  </span>
                  <span>{entry.store}</span>
                  <time dateTime={entry.received_at}>{formatDateTime(entry.received_at)}</time>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
