import { useCallback, useEffect, useState } from 'react';
import type { AdminAlert } from '@/app/api';
import { pauseReason } from '@/modules/campaigns/campaignStatus';
import { useAuthStore } from '@/stores/auth.store';

const POLL_MS = 60_000;

/** What the server did that an admin must know about: a paused campaign, a refused token. */
export function useAdminAlerts() {
  const role = useAuthStore((s) => s.role);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?.id);
  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const [seen, setSeen] = useState(0);
  const key = `omni.alerts_seen.${workspaceId}`;

  useEffect(() => {
    setAlerts([]);
    if (role !== 'admin' || !workspaceId) return undefined;
    setSeen(Number(window.localStorage.getItem(key)) || 0);
    let stale = false;
    const load = async () => {
      try {
        const res = await useAuthStore.getState().api.listAdminAlerts();
        if (!stale) setAlerts(res.audit_logs ?? []);
      } catch {
        // The next round asks again.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      stale = true;
      window.clearInterval(timer);
    };
  }, [role, workspaceId, key]);

  const markSeen = useCallback(() => {
    const newest = Math.max(0, ...alerts.map((a) => a.id));
    if (newest === 0) return;
    window.localStorage.setItem(key, String(newest));
    setSeen(newest);
  }, [alerts, key]);

  return { alerts, unread: alerts.filter((a) => a.id > seen).length, markSeen };
}

/** The words and the page of one alert. */
export function alertEntry(alert: AdminAlert, t: (key: string) => string) {
  const meta = (alert.metadata ?? {}) as { name?: string; pause_reason?: string; channel?: string; template_name?: string; restriction?: string; host?: string };
  if (alert.action === 'campaign.auto_paused') {
    const reason = t(`campaigns.pause.${pauseReason({ pause_reason: meta.pause_reason ?? null })}.reason`);
    return {
      title: t('topbar.alerts.campaignPaused'),
      body: [meta.name ?? `#${alert.target_id}`, reason].join(' · '),
      to: `/setup/campaigns/${alert.target_id}`,
    };
  }
  if (alert.action === 'whatsapp.policy_violation') {
    return {
      title: t('topbar.alerts.violation'),
      body: meta.channel ?? '',
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'whatsapp.account_in_review') {
    return {
      title: t('campaigns.pause.account_review.reason'),
      body: meta.channel ?? '',
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'whatsapp.account_restricted') {
    const which = meta.restriction === 'utility' ? 'utility_restricted' : 'account_restricted';
    return {
      title: t(`campaigns.pause.${which}.reason`),
      body: meta.channel ?? '',
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'channel.health_silent') {
    return {
      title: t('topbar.alerts.channelSilent'),
      body: meta.channel ?? '',
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'channel.health_disconnected') {
    return {
      title: t('topbar.alerts.channelDisconnected'),
      body: meta.channel ?? '',
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'webhook.paused') {
    return { title: t('topbar.alerts.webhookPaused'), body: meta.host ?? '', to: '/setup/api' };
  }
  const token = alert.action === 'whatsapp.token_invalid';
  return {
    title: t(token ? 'topbar.alerts.tokenInvalid' : 'topbar.alerts.csatTemplate'),
    body: (token ? meta.channel : meta.template_name) ?? '',
    to: `/setup/channels/${alert.target_id}/edit`,
  };
}
