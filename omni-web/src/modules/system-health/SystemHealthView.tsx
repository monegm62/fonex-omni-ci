import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  Activity,
  Bell,
  Camera,
  CheckCircle2,
  Cookie,
  Cpu,
  Database,
  HardDrive,
  Info,
  Monitor,
  Radio,
  RefreshCw,
  Wifi,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import type { ChannelHealthItem, HealthServiceEntry } from '@/app/api';
import { resolvePipeLocaleText } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { capturePageScreenshot } from './screenshot';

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

function serviceTone(status: string): 'success' | 'danger' | 'neutral' {
  if (status === 'ok') return 'success';
  if (status === 'not_installed') return 'neutral';
  return 'danger';
}

function channelTone(status: ChannelHealthItem['status']): 'success' | 'warning' | 'danger' {
  if (status === 'ok') return 'success';
  if (status === 'silent') return 'warning';
  return 'danger';
}

export function SystemHealthView() {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const isAdmin = role === 'admin';
  // Services and versions are the owner's; an Admin keeps the health of the channels.
  const isOwner = useAuthStore((s) => s.installationOwner);

  const [lastUpdated, setLastUpdated] = useState('');
  const [services, setServices] = useState<HealthServiceEntry[]>([]);
  const [channels, setChannels] = useState<ChannelHealthItem[]>([]);
  const [backendError, setBackendError] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [cookieEnabled, setCookieEnabled] = useState(true);
  const [localStorageOk, setLocalStorageOk] = useState(true);
  const [sessionStorageOk, setSessionStorageOk] = useState(true);
  const [serviceWorkerOk, setServiceWorkerOk] = useState(false);
  const [notifPermission, setNotifPermission] = useState<
    'default' | 'denied' | 'granted' | 'unsupported'
  >('default');
  const requestIdRef = useRef(0);

  const runChecks = useCallback(async () => {
    const requestId = ++requestIdRef.current;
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

    if (!isAdmin && !isOwner) {
      setServices([]);
      setChannels([]);
      setBackendError(false);
      return;
    }

    setBackendError(false);
    try {
      const api = useAuthStore.getState().api;
      const [healthRes, chRes] = await Promise.all([
        isOwner ? api.getHealth() : null,
        isAdmin ? api.listChannelHealth() : null,
      ]);
      if (requestId !== requestIdRef.current) return;
      setServices(healthRes?.services ?? []);
      setChannels(chRes?.channels ?? []);
    } catch {
      if (requestId !== requestIdRef.current) return;
      setBackendError(true);
    }
  }, [isAdmin, isOwner]);

  useEffect(() => {
    void runChecks();
  }, [runChecks]);

  async function handleScreenshot(): Promise<void> {
    setScreenshotError(null);
    try {
      await capturePageScreenshot();
    } catch {
      setScreenshotError(t('systemHealth.screenshotError'));
    }
  }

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
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 text-[var(--omni-primary)]">
            <Monitor className="h-6 w-6" aria-hidden="true" />
            <h1 className="text-2xl font-bold">{t('systemHealth.title')}</h1>
          </div>
          <p className="text-sm text-[var(--omni-text-secondary)] mt-1">
            {t('systemHealth.subtitle')}
          </p>
          <p className="text-xs text-[var(--omni-text-muted)] mt-1">
            {t('systemHealth.lastUpdated', { time: lastUpdated })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OmniButton
            variant="secondary"
            data-testid="health-screenshot-btn"
            onClick={() => void handleScreenshot()}
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            <span>{t('systemHealth.screenshot')}</span>
          </OmniButton>
          <OmniButton
            variant="secondary"
            data-testid="health-refresh-btn"
            onClick={() => void runChecks()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{t('app.refresh')}</span>
          </OmniButton>
        </div>
      </div>

      {screenshotError && (
        <div
          role="alert"
          data-testid="health-screenshot-error"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-[var(--omni-danger)]"
        >
          {screenshotError}
        </div>
      )}

      <OmniCard>
        <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
          <CheckCircle2 className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
          <h2>{t('systemHealth.browserCapabilities')}</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
          {capabilities.map((cap) => (
            <div
              key={cap.id}
              className={clsx(
                'rounded-lg border border-[var(--omni-border)] p-3.5 border-s-4',
                cap.ok ? 'border-s-[var(--omni-ready)]' : 'border-s-[var(--omni-danger)]'
              )}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--omni-text-primary)]">
                  <cap.Icon className="h-3.5 w-3.5 text-[var(--omni-primary)]" aria-hidden="true" />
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

      {(isAdmin || isOwner) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {isOwner && (
          <OmniCard data-testid="backend-services-card">
            <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
              <Activity className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
              <h2>{t('systemHealth.servicesVersions')}</h2>
            </div>

            {backendError ? (
              <p role="alert" className="text-sm text-[var(--omni-danger)]">
                {t('systemHealth.backendLoadError')}
              </p>
            ) : (
              <div className="divide-y divide-[var(--omni-border)]">
                {services.map((svc) => (
                  <div
                    key={svc.name}
                    data-testid={`service-row-${svc.name}`}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--omni-text-primary)]">
                        {svc.name}
                      </div>
                      <div className="text-[11px] text-[var(--omni-text-muted)]">
                        {svc.version ? `v${svc.version}` : '—'}
                        {(svc.name === 'omni-core-worker' || svc.name === 'omni-ai-worker') && (
                          <span>
                            {' · '}
                            {typeof svc.queue_latency_sec === 'number'
                              ? t('systemHealth.queueDelay', { seconds: svc.queue_latency_sec })
                              : t('systemHealth.queueDelayUnknown')}
                          </span>
                        )}
                      </div>
                      {Array.isArray(svc.missing_queues) && svc.missing_queues.length > 0 && (
                        <div className="text-[11px] text-[var(--omni-danger)] mt-0.5" data-testid={`service-missing-${svc.name}`}>
                          {svc.missing_queues
                            .map((q) => t(`systemHealth.missingWorker.${q}`, { defaultValue: q }))
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                    <OmniBadge tone={serviceTone(svc.status)}>
                      {t(`systemHealth.serviceStatus.${svc.status}`, svc.status)}
                    </OmniBadge>
                  </div>
                ))}
              </div>
            )}
          </OmniCard>
          )}

          {isAdmin && (
          <OmniCard data-testid="channel-health-card">
            <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
              <Radio className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
              <h2>{t('systemHealth.channelHealth')}</h2>
            </div>

            {channels.length === 0 ? (
              <p className="text-xs text-[var(--omni-text-secondary)]" data-testid="channel-health-empty">
                {t('systemHealth.noChannels')}
              </p>
            ) : (
              <div className="divide-y divide-[var(--omni-border)]">
                {channels.map((ch) => (
                  <div
                    key={ch.id}
                    data-testid={`channel-health-row-${ch.id}`}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--omni-text-primary)] truncate">
                        {ch.name}
                      </div>
                      <div className="text-[11px] text-[var(--omni-text-muted)]">
                        {ch.last_inbound_at
                          ? t('systemHealth.lastInboundAt', {
                              time: new Date(ch.last_inbound_at).toLocaleString(),
                            })
                          : t('systemHealth.noMessagesYet')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <OmniBadge tone={channelTone(ch.status)}>
                        {t(`systemHealth.channelStatus.${ch.status}`)}
                      </OmniBadge>
                      {ch.status !== 'ok' && (
                        <Link
                          to={ch.edit_path}
                          data-testid={`channel-reconnect-${ch.id}`}
                          className="text-xs font-medium text-[var(--omni-primary)] hover:underline"
                        >
                          {t('systemHealth.reconnect')}
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </OmniCard>
          )}
        </div>
      )}

      <OmniCard>
        <div className="flex items-center gap-2 mb-4 font-semibold text-sm text-[var(--omni-text-primary)]">
          <Info className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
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
  );
}
