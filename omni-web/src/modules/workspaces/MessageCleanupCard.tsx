import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { Frame } from './CompanyDialogs';
import { installationApi, type MessageCleanup } from './installationApi';

/** What the nightly clean-up of old messages found, per company, and the switch that lets it delete. */
export function MessageCleanupCard() {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<MessageCleanup | null>(null);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const api = () => installationApi(useAuthStore.getState().api);

  const load = useCallback(async () => {
    try {
      setState((await installationApi(useAuthStore.getState().api).messageCleanup()).message_cleanup);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const number = (value: number) => value.toLocaleString(i18n.language);

  async function turn(on: boolean): Promise<void> {
    try {
      setState((await api().setMessageCleanup(on, state?.messages ?? 0)).message_cleanup);
    } catch (err) {
      // Counted again meanwhile: the new number is shown before it can be turned on.
      await load();
      throw err;
    }
  }

  return (
    <OmniCard data-testid="message-cleanup-card">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {t('messageCleanup.title')}
          <InfoTip text={t('messageCleanup.info')} />
          {state && <OmniBadge tone={state.on ? 'success' : 'neutral'}>{t(state.on ? 'messageCleanup.on' : 'messageCleanup.off')}</OmniBadge>}
        </h2>
        {state?.on && (
          <OmniButton variant="secondary" onClick={() => void turn(false).catch(() => useUiStore.getState().pushToast({ type: 'error', title: t('common.error') }))}>
            {t('messageCleanup.turnOff')}
          </OmniButton>
        )}
        {state && !state.on && (
          <OmniButton disabled={!state.counted} onClick={() => setAsking(true)}>
            {t('messageCleanup.turnOn')}
          </OmniButton>
        )}
      </div>
      {failed && <p className="text-sm text-[var(--omni-text-secondary)]">{t('common.error')}</p>}
      {state && !state.on && !state.counted && <p className="text-[13px] text-[var(--omni-text-secondary)]">{t('messageCleanup.counting')}</p>}
      {state && state.workspaces.length > 0 && (
        <>
          <dl className="grid gap-3 text-[13px] sm:grid-cols-3">
            {(
              [
                ['messageCleanup.toDelete', number(state.messages)],
                ['messageCleanup.deleted', number(state.deleted)],
                ['messageCleanup.countedAt', state.counted_at ? new Date(state.counted_at).toLocaleString(i18n.language) : '-'],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-[var(--omni-text-secondary)]">{t(label)}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 max-h-64 overflow-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-[var(--omni-text-secondary)]">
                  {['installation.column.workspace', 'messageRetention.title', 'messageCleanup.toDelete'].map((key) => (
                    <th key={key} className="px-3 py-2 text-start font-medium">
                      {t(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.workspaces.map((row) => (
                  <tr key={row.id} className="border-t border-[var(--omni-border)]">
                    <td className="px-3 py-2">
                      <bdi>{row.name}</bdi>
                      {row.failing && (
                        <span className="block text-[11px] text-[var(--omni-danger)]">
                          {t('messageCleanup.failing', {
                            date: row.last_good_night ? new Date(row.last_good_night).toLocaleDateString(i18n.language) : '-',
                          })}
                        </span>
                      )}
                      {row.left_files > 0 && (
                        <span className="block text-[11px] text-[var(--omni-danger)]">
                          {t('messageCleanup.leftFiles', { files: number(row.left_files) })}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {t(`messageRetention.time.${row.months}`)}
                      {row.pending_months !== null && row.pending_at && (
                        <span className="block text-[11px] text-[var(--omni-text-secondary)]">
                          {t('messageRetention.pending', {
                            time: t(`messageRetention.time.${row.pending_months}`),
                            date: new Date(row.pending_at).toLocaleDateString(i18n.language),
                          })}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">{number(row.messages)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {asking && state && (
        <Frame
          testId="message-cleanup-dialog"
          title={t('installation.confirmTitle')}
          submitLabel={t('messageCleanup.turnOn')}
          danger
          onClose={() => setAsking(false)}
          onSubmit={() => turn(true)}
        >
          <p className="text-[13px] leading-relaxed">{t('messageCleanup.confirm', { messages: number(state.messages) })}</p>
        </Frame>
      )}
    </OmniCard>
  );
}
