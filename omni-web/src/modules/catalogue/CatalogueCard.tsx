import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { catalogueApi, catalogueError, type CatalogueSettings } from '@/modules/catalogue/catalogueApi';

const inputClass =
  'w-full rounded-lg border border-[var(--omni-border)] bg-white px-3 py-2 text-sm text-[var(--omni-text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';
const labelClass = 'mb-1 block text-sm font-medium text-[var(--omni-text-primary)]';

/** The Meta product catalogue of one WhatsApp channel. */
export function CatalogueCard({ channelId }: { channelId: number }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<CatalogueSettings | null>(null);
  const [catalogId, setCatalogId] = useState('');
  const [header, setHeader] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let current = true;
    catalogueApi
      .show(channelId)
      .then(({ catalogue }) => {
        if (!current) return;
        setSettings(catalogue);
        setHeader(catalogue.header_text);
      })
      .catch((err) => current && setLoadError(catalogueError(err, t)));
    return () => {
      current = false;
    };
  }, [channelId, t]);

  async function run(action: () => Promise<{ catalogue: CatalogueSettings }>) {
    setBusy(true);
    setError('');
    try {
      setSettings((await action()).catalogue);
    } catch (err) {
      setError(catalogueError(err, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <OmniCard>
      <div data-testid="channel-catalogue">
        <div className="mb-4 flex items-center gap-1.5">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('catalogue.title')}</h2>
          <InfoTip testId="catalogue-info" text={t('catalogue.info')} />
        </div>

        {/* Not an alert: the page's own alerts must not compete with a card that only failed to load. */}
        {loadError && <p className="text-sm text-[var(--omni-text-muted)]">{loadError}</p>}
        {error && (
          <p role="alert" className="mb-3 text-sm text-[var(--omni-danger)]">
            {error}
          </p>
        )}

        {settings && !settings.connected && (
          <form
            noValidate
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => catalogueApi.connect(channelId, catalogId.trim()));
            }}
          >
            <div className="min-w-64 flex-1">
              <label htmlFor="catalogue-id" className={labelClass}>
                {t('catalogue.catalogId')}
              </label>
              <input
                id="catalogue-id"
                className={inputClass}
                dir="ltr"
                inputMode="numeric"
                value={catalogId}
                onChange={(e) => setCatalogId(e.target.value)}
              />
            </div>
            <OmniButton type="submit" disabled={busy || !catalogId.trim()}>
              {t('catalogue.connect')}
            </OmniButton>
          </form>
        )}

        {settings?.connected && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[var(--omni-text-primary)]">{settings.catalog_name}</p>
                <p className="text-xs text-[var(--omni-text-muted)]" dir="ltr">
                  {settings.catalog_id}
                </p>
              </div>
              <OmniButton variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>
                {t('catalogue.disconnect')}
              </OmniButton>
            </div>
            <SwitchField
              label={t('catalogue.enable')}
              checked={settings.enabled}
              disabled={busy}
              onChange={(enabled) => void run(() => catalogueApi.update(channelId, { enabled }))}
            />
            <SwitchField
              label={t('catalogue.allowCart')}
              info={t('catalogue.allowCartInfo')}
              checked={settings.cart_enabled === true}
              disabled={busy}
              onChange={(cart) => void run(() => catalogueApi.update(channelId, { cart_enabled: cart }))}
            />
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void run(() => catalogueApi.update(channelId, { header_text: header.trim() }));
              }}
            >
              <div className="min-w-64 flex-1">
                <label htmlFor="catalogue-header" className={labelClass}>
                  {t('catalogue.header')}
                </label>
                <input
                  id="catalogue-header"
                  className={inputClass}
                  dir="auto"
                  maxLength={60}
                  value={header}
                  onChange={(e) => setHeader(e.target.value)}
                />
              </div>
              <OmniButton type="submit" disabled={busy}>
                {t('catalogue.save')}
              </OmniButton>
            </form>
          </div>
        )}
      </div>

      {confirming && (
        <Modal
          open
          onClose={() => setConfirming(false)}
          testId="catalogue-disconnect-confirm"
          ariaLabel={t('catalogue.disconnectAsk')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl border border-[var(--omni-border)]"
        >
          <p className="text-sm font-medium text-[var(--omni-text-primary)]">{t('catalogue.disconnectAsk')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <OmniButton variant="ghost" onClick={() => setConfirming(false)}>
              {t('catalogue.cancel')}
            </OmniButton>
            <OmniButton
              variant="danger"
              onClick={() => {
                setConfirming(false);
                void run(() => catalogueApi.disconnect(channelId));
              }}
            >
              {t('catalogue.disconnect')}
            </OmniButton>
          </div>
        </Modal>
      )}
    </OmniCard>
  );
}
