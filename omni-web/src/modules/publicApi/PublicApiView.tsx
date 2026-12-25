import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { publicApi, type PublicApiSettings } from './api';
import { ApiKeysCard } from './ApiKeysCard';
import { WebhooksCard } from './WebhooksCard';

const ADDRESS_ERRORS = ['invalid_address', 'address_not_public', 'unknown_host'];

function errorKey(error: unknown): string {
  const code = error instanceof ApiError ? (error.body as { error?: string } | undefined)?.error : undefined;
  if (code && ADDRESS_ERRORS.includes(code)) return 'publicApi.addressRefused';
  return code === 'limit_reached' ? 'publicApi.limitReached' : 'publicApi.saveFailed';
}

/** API and webhooks (Admin only): the switch, the keys, the webhooks and the contract to download. */
export function PublicApiView() {
  const { t } = useTranslation();
  const [data, setData] = useState<PublicApiSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await publicApi.load());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = useCallback(
    async (change: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await change();
        await load();
        return true;
      } catch (error) {
        useUiStore.getState().pushToast({ type: 'error', title: t(errorKey(error)) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [load, t]
  );

  async function download() {
    const file = new Blob([JSON.stringify(await publicApi.contract(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'openapi.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div data-testid="public-api-view" className="space-y-5">
      <OmniBreadcrumbCard
        items={[{ label: t('nav.setup') }, { label: t('publicApi.title') }]}
        badge={<InfoTip text={t('publicApi.info')} testId="public-api-info" />}
      />
      {failed && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
          {t('publicApi.loadFailed')}
        </div>
      )}
      {data && (
        <>
          <OmniCard>
            <SwitchField
              layout="row"
              testId="toggle-public-api"
              label={t('publicApi.title')}
              checked={data.enabled}
              onChange={(next) => void act(() => publicApi.setEnabled(next))}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <code dir="ltr" className="rounded bg-gray-50 px-2 py-1 text-xs">
                {window.location.origin}/api/omni/public/v1
              </code>
              <OmniButton variant="secondary" onClick={() => void act(download)}>
                {t('publicApi.downloadContract')}
              </OmniButton>
            </div>
          </OmniCard>
          <ApiKeysCard keys={data.keys} permissions={data.permissions} act={act} busy={busy} />
          <WebhooksCard webhooks={data.webhooks} events={data.events} enabled={data.enabled} act={act} busy={busy} />
        </>
      )}
    </div>
  );
}
