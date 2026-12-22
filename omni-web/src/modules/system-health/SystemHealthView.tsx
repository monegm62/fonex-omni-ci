import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Cookie,
  Cpu,
  Database,
  HardDrive,
  Info,
  Monitor,
  RefreshCw,
  Wifi,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import type { HealthServiceEntry } from '@/app/api';
import { resolvePipeLocaleText } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';

function checkStorage(storage: Storage): boolean {
  try {
    const key = '__omni_probe__';
    storage.setItem(key, '1');
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function SystemHealthView() {
  const { t } = useTranslation();

  const [lastUpdated, setLastUpdated] = useState('');
  const [services, setServices] = useState<HealthServiceEntry[]>([]);
  const [online, setOnline] = useState(true);
  const [cookieEnabled, setCookieEnabled] = useState(true);
  const [localStorageOk, setLocalStorageOk] = useState(true);
  const [sessionStorageOk, setSessionStorageOk] = useState(true);
  const [serviceWorkerOk, setServiceWorkerOk] = useState(false);
  const [notifPermission, setNotifPermission] = useState<
    'default' | 'denied' | 'granted' | 'unsupported'
  >('default');

  const runChecks = useCallback(async () => {
    setLastUpdated(new Date().toLocaleString());
    setOnline(typeof navigator !== 'undefined' ? navigator.onLine : true);
    setCookieEnabled(typeof navigator !== 'undefined' ? navigator.cookieEnabled : false);
    setLocalStorageOk(typeof window !== 'undefined' ? checkStorage(window.localStorage) : false);
    setSessionStorageOk(
      typeof window !== 'undefined' ? checkStorage(window.sessionStorage) : false
    );
    setServiceWorkerOk(typeof navigator !== 'undefined' && 'serviceWorker' in navigator);
    setNotifPermission(
      typeof window !== 'undefined' && 'Notification' in window
        ? window.Notification.permission
        : 'unsupported'
    );

    try {
      const res = await useAuthStore.getState().api.getHealth();
      setServices([
        ...(res.services ?? [{ name: res.service, version: res.version, status: res.status }]),
        { name: 'omni-web', version: '0.1.0', status: 'ok' },
      ]);
    } catch {
      setServices([{ name: 'omni-web', version: '0.1.0', status: 'ok' }]);
    }
  }, []);

  useEffect(() => {
    void runChecks();
  }, [runChecks]);

  const capabilities = [
    {
      id: 'network',
      Icon: Wifi,
      title: t('systemHealth.networkStatus'),
      ok: online,
      detail: online ? t('systemHealth.online') : t('systemHealth.offline'),
    },
    {
      id: 'cookies',
      Icon: Cookie,
      title: t('systemHealth.cookieSupport'),
      ok: cookieEnabled,
      detail: cookieEnabled
        ? t('systemHealth.cookiesEnabled')
        : t('systemHealth.cookiesDisabled'),
    },
    {
      id: 'local-storage',
      Icon: Database,
      title: t('systemHealth.localStorage'),
      ok: localStorageOk,
      detail: localStorageOk
        ? t('systemHealth.storageAvailable')
        : t('systemHealth.storageUnavailable'),
    },
    {
      id: 'session-storage',
      Icon: HardDrive,
      title: t('systemHealth.sessionStorage'),
      ok: sessionStorageOk,
      detail: sessionStorageOk
        ? t('systemHealth.storageAvailable')
        : t('systemHealth.storageUnavailable'),
    },
    {
      id: 'service-worker',
      Icon: Cpu,
      title: t('systemHealth.serviceWorker'),
      ok: serviceWorkerOk,
      detail: serviceWorkerOk ? t('systemHealth.swAvailable') : t('systemHealth.swUnavailable'),
    },
    {
      id: 'notifications',
      Icon: Bell,
      title: t('systemHealth.notifications'),
      ok: notifPermission === 'granted',
      detail:
        notifPermission === 'granted'
          ? resolvePipeLocaleText(t('systemHealth.notifGranted'))
          : notifPermission === 'denied'
            ? resolvePipeLocaleText(t('systemHealth.notifDenied'))
            : notifPermission === 'default'
              ? resolvePipeLocaleText(t('systemHealth.notifDefault'))
              : t('systemHealth.notifUnsupported'),
    },
  ];

  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const scr = typeof window !== 'undefined' ? window.screen : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const browserInfoRows = [
    { label: t('systemHealth.userAgent'), value: nav?.userAgent ?? '-' },
    { label: t('systemHealth.platform'), value: nav?.platform ?? '-' },
    { label: t('systemHealth.language'), value: nav?.language ?? '-' },
    {
      label: t('systemHealth.screenResolution'),
      value: scr ? `${scr.width} × ${scr.height}` : '-',
    },
    {
      label: t('systemHealth.viewportSize'),
      value:
        typeof window !== 'undefined' ? `${window.innerWidth} × ${window.innerHeight}` : '-',
    },
    { label: t('systemHealth.timezone'), value: tz },
    {
      label: t('systemHealth.onlineLabel'),
      value: online ? t('systemHealth.yes') : t('systemHealth.noLabel'),
    },
  ];

  return (
    <div data-testid="system-health-view" className="space-y-5">
      {/* Top Header matching [25] */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 text-[var(--omni-primary)]">
            <Monitor className="h-6 w-6" />
            <h1 className="text-2xl font-bold">{t('systemHealth.title')}</h1>
          </div>
          <p className="text-sm text-[var(--omni-text-secondary)] mt-1">
            {t('systemHealth.subtitle')}
          </p>
          <p className="text-xs text-[var(--omni-text-muted)] mt-1">
            {t('systemHealth.lastUpdated', { time: lastUpdated })}
          </p>
        </div>
        <OmniButton
          variant="secondary"
          data-testid="health-refresh-btn"
          onClick={() => void runChecks()}
        >
          <RefreshCw className="h-4 w-4" />
          <span>{t('app.refresh')}</span>
        </OmniButton>
      </div>

      {/* Browser Capabilities Grid matching [25] */}
      <OmniCard>
        <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
          <CheckCircle2 className="h-4 w-4 text-[var(--omni-primary)]" />
          <h2>{t('systemHealth.browserCapabilities')}</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
          {capabilities.map((cap) => (
            <div
              key={cap.id}
              className={clsx(
                'rounded-lg border border-[var(--omni-border)] p-3.5 border-s-4',
                cap.ok ? 'border-s-[var(--omni-accent)]' : 'border-s-[var(--omni-danger)]'
              )}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--omni-text-primary)]">
                  <cap.Icon className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                  <span>{cap.title}</span>
                </span>
                <OmniBadge tone={cap.ok ? 'success' : 'danger'}>
                  {cap.ok ? t('systemHealth.ok') : t('systemHealth.no')}
                </OmniBadge>
              </div>
              <p className="text-xs text-[var(--omni-text-secondary)] leading-snug">
                {cap.detail}
              </p>
            </div>
          ))}
        </div>
      </OmniCard>

      {/* Services Versions + Browser Info 2-column grid matching [25] */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <OmniCard>
          <h2 className="text-sm font-semibold text-[var(--omni-text-primary)] mb-4">
            {t('systemHealth.servicesVersions')}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {services.map((svc) => (
              <div
                key={svc.name}
                className="flex items-center justify-between rounded-lg border border-[var(--omni-border)] px-3.5 py-2.5"
              >
                <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide">
                  <span
                    className={clsx(
                      'h-2 w-2 rounded-full',
                      svc.status === 'ok'
                        ? 'bg-[var(--omni-primary)]'
                        : 'bg-[var(--omni-warning)]'
                    )}
                  />
                  <span>{svc.name}</span>
                </span>
                <span className="rounded bg-[var(--omni-primary)] px-2 py-0.5 text-[11px] font-semibold text-white">
                  v{svc.version}
                </span>
              </div>
            ))}
          </div>
        </OmniCard>

        <OmniCard>
          <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
            <Info className="h-4 w-4 text-[var(--omni-primary)]" />
            <h2>{t('systemHealth.browserInfo')}</h2>
          </div>
          <dl className="divide-y divide-[var(--omni-border)] text-xs">
            {browserInfoRows.map((row) => (
              <div key={row.label} className="py-2.5 grid grid-cols-3 gap-3">
                <dt className="font-medium text-[var(--omni-text-secondary)]">{row.label}</dt>
                <dd className="col-span-2 text-[var(--omni-text-primary)] break-all">
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </OmniCard>
      </div>
    </div>
  );
}
