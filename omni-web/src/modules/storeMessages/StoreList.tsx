import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { SwitchField } from '@/design-system/SwitchField';
import { ORDER_EVENTS, OWN_SECRET, PLATFORMS, type ConnectionInput, type Platform, type StoreConnection } from './api';

const FIELD = 'min-h-9 w-full rounded-lg border border-[var(--omni-border)] bg-white px-2 text-sm';
const BUTTON = 'min-h-9 rounded-lg border border-[var(--omni-border)] px-3 text-sm font-medium cursor-pointer';
const MAPPED: Platform[] = ['woocommerce', 'salla', 'zid'];

/** A platform's key changes on its side: the Admin pastes the new one. */
function KeyField({ store, onSave }: { store: StoreConnection; onSave: (secret: string) => void }) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState('');

  return (
    <div className="mt-3 flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1">
        <label htmlFor={`${store.id}-key`} className="text-sm">
          {t('storeMessages.secret')}
        </label>
        <input
          id={`${store.id}-key`}
          type="password"
          autoComplete="off"
          className={FIELD}
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      </div>
      <button
        type="button"
        className={BUTTON}
        disabled={!secret.trim()}
        onClick={() => {
          onSave(secret);
          setSecret('');
        }}
      >
        {t('common.save')}
      </button>
    </div>
  );
}

/** The company's own store statuses for each of the four order events. */
function StatusMap({ store, onSave }: { store: StoreConnection; onSave: (map: Record<string, string>) => void }) {
  const { t } = useTranslation();
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      ORDER_EVENTS.map((event) => [
        event,
        Object.keys(store.status_map)
          .filter((status) => store.status_map[status] === event)
          .join(', '),
      ])
    )
  );

  const save = () =>
    onSave(
      Object.fromEntries(
        ORDER_EVENTS.flatMap((event) =>
          (texts[event] ?? '')
            .split(/[,،]/)
            .map((status) => status.trim())
            .filter(Boolean)
            .map((status) => [status, event])
        )
      )
    );

  return (
    <div className="mt-3 space-y-2">
      <div className="flex items-center gap-1.5">
        <h4 className="text-sm font-semibold">{t('storeMessages.statuses')}</h4>
        <InfoTip text={t('storeMessages.statusesInfo')} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {ORDER_EVENTS.map((event) => (
          <div key={event}>
            <label htmlFor={`${store.id}-${event}`} className="text-sm">
              {t(`storeMessages.events.${event}`)}
            </label>
            <input
              id={`${store.id}-${event}`}
              className={FIELD}
              value={texts[event]}
              onChange={(e) => setTexts({ ...texts, [event]: e.target.value })}
            />
          </div>
        ))}
      </div>
      <button type="button" className={BUTTON} onClick={save}>
        {t('common.save')}
      </button>
    </div>
  );
}

interface Props {
  stores: StoreConnection[];
  onAdd: (input: ConnectionInput) => Promise<boolean>;
  onUpdate: (id: number, input: ConnectionInput) => void;
  onRemove: (id: number) => void;
  onRenew: (id: number) => void;
}

export function StoreList({ stores, onAdd, onUpdate, onRemove, onRenew }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<Platform>('shopify');
  const [secret, setSecret] = useState('');

  async function add(): Promise<void> {
    if (await onAdd({ name, platform, ...(OWN_SECRET.includes(platform) ? { secret } : {}) })) {
      setName('');
      setSecret('');
    }
  }

  return (
    <section className="space-y-2">
      <h2 className="text-[15px] font-semibold">{t('storeMessages.stores')}</h2>
      <div className="grid gap-2 rounded-[12px] border border-[#E5E7EB] bg-white p-4 sm:grid-cols-4">
        <div>
          <label htmlFor="store-name" className="text-sm">
            {t('storeMessages.name')}
          </label>
          <input id="store-name" className={FIELD} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="store-platform" className="text-sm">
            {t('storeMessages.platform')}
          </label>
          <select
            id="store-platform"
            className={FIELD}
            value={platform}
            onChange={(e) => setPlatform(e.target.value as Platform)}
          >
            {PLATFORMS.map((item) => (
              <option key={item} value={item}>
                {t(`storeMessages.platforms.${item}`)}
              </option>
            ))}
          </select>
        </div>
        {OWN_SECRET.includes(platform) && (
          <div>
            <label htmlFor="store-secret" className="text-sm">
              {t('storeMessages.secret')}
            </label>
            <input
              id="store-secret"
              type="password"
              autoComplete="off"
              className={FIELD}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
        )}
        <button type="button" data-testid="btn-add-store" className={`${BUTTON} self-end`} onClick={() => void add()}>
          {t('storeMessages.addStore')}
        </button>
      </div>
      <ul className="space-y-2">
        {stores.map((store) => (
          <li key={store.id} data-testid={`store-${store.id}`} className="rounded-[12px] border border-[#E5E7EB] bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <SwitchField
                  label={`${store.name} - ${t(`storeMessages.platforms.${store.platform}`)}`}
                  checked={store.enabled}
                  onChange={(enabled) => onUpdate(store.id, { enabled })}
                />
              </div>
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  if (window.confirm(t('storeMessages.removeConfirm'))) onRemove(store.id);
                }}
              >
                {t('common.delete')}
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-sm">
              <span>{t('storeMessages.address')}</span>
              <InfoTip text={t(`storeMessages.addressInfo.${store.platform}`)} />
            </div>
            <code dir="ltr" className="block break-all text-sm">
              {window.location.origin}
              {store.path}
            </code>
            {store.user && (
              <p className="text-sm">
                {t('storeMessages.user')}: <code>{store.user}</code>
              </p>
            )}
            {OWN_SECRET.includes(store.platform) ? (
              <KeyField store={store} onSave={(value) => onUpdate(store.id, { secret: value })} />
            ) : (
              <button type="button" data-testid={`renew-secret-${store.id}`} className={BUTTON} onClick={() => onRenew(store.id)}>
                {t('storeMessages.newSecret')}
              </button>
            )}
            {MAPPED.includes(store.platform) && (
              <StatusMap store={store} onSave={(status_map) => onUpdate(store.id, { status_map })} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
