import { useCallback, useEffect, useState } from 'react';
import type { AdminAlert } from '@/app/api';
import { pauseReason } from '@/modules/campaigns/campaignStatus';
import { mailServerApi } from '@/modules/organization/mailServerApi';
import { useAuthStore } from '@/stores/auth.store';

const POLL_MS = 60_000;

/** What the server did that an admin must know about: a paused campaign, a refused token. */
export function useAdminAlerts() {
  const role = useAuthStore((s) => s.role);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?.id);
  const owner = useAuthStore((s) => s.installationOwner);
  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const [seen, setSeen] = useState(0);
  const key = `omni.alerts_seen.${workspaceId}`;

  useEffect(() => {
    setAlerts([]);
    const admin = role === 'admin' && Boolean(workspaceId);
    if (!admin && !owner) return undefined;
    setSeen(Number(window.localStorage.getItem(key)) || 0);
    let stale = false;
    const load = async () => {
      try {
        const res = admin ? await useAuthStore.getState().api.listAdminAlerts() : null;
        const own = owner ? await installationMailAlert().catch(() => []) : [];
        if (!stale) setAlerts([...own, ...(res?.audit_logs ?? [])]);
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
  }, [role, workspaceId, key, owner]);

  const markSeen = useCallback(() => {
    const newest = Math.max(0, ...alerts.map((a) => a.id));
    if (newest === 0) return;
    window.localStorage.setItem(key, String(newest));
    setSeen(newest);
  }, [alerts, key]);

  return { alerts, unread: alerts.filter((a) => a.id > seen).length, markSeen };
}

/** The installation's mail server belongs to no workspace: its owner hears of it here. */
async function installationMailAlert(): Promise<AdminAlert[]> {
  const res = await mailServerApi(useAuthStore.getState().api, 'installation').get();
  const failing = res.mail_server?.failing;
  if (!failing?.alert_id) return [];
  const alert = { id: failing.alert_id, action: 'mail_server.failed', metadata: { reason: failing.reason, installation: true } };
  return [alert as unknown as AdminAlert];
}

/** The words and the page of one alert. */
export function alertEntry(alert: AdminAlert, t: (key: string) => string) {
  const meta = (alert.metadata ?? {}) as { reason?: string; installation?: boolean; name?: string; pause_reason?: string; channel?: string; template_name?: string; restriction?: string; host?: string; action?: string; origin?: string; quality_rating?: string; event_type?: string; new_category?: string; on?: string };
  if (alert.action === 'mail_server.failed') {
    return {
      title: t('topbar.alerts.mailServer'),
      body: t(`mailServer.reason.${meta.reason}`),
      to: meta.installation ? '/workspaces' : '/organization/email',
    };
  }
  if (alert.action === 'campaign.auto_paused') {
    const reason = t(`campaigns.pause.${pauseReason({ pause_reason: meta.pause_reason ?? null })}.reason`);
    return {
      title: t(meta.origin === 'store_event' ? 'storeMessages.title' : 'topbar.alerts.campaignPaused'),
      body: [meta.name ?? `#${alert.target_id}`, reason].join(' · '),
      // A store's campaign has no page of its own.
      to: meta.origin === 'store_event' ? '/setup/store-messages' : `/setup/campaigns/${alert.target_id}`,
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
  if (alert.action === 'store_events.template_unusable') {
    return {
      title: t('storeMessages.reasons.template_not_approved'),
      body: [t(`storeMessages.events.${meta.event_type}`), meta.template_name].join(' · '),
      to: '/setup/store-messages',
    };
  }
  if (alert.action === 'store_events.template_category_notice') {
    const category = meta.new_category === 'MARKETING' ? t('campaigns.template.marketing') : meta.new_category;
    return {
      title: t('metaSafety.alerts.templateCategory'),
      body: [meta.template_name, category, meta.on].filter(Boolean).join(' · '),
      to: '/setup/store-messages',
    };
  }
  if (alert.action === 'whatsapp.quality_dropped') {
    const colour = ['YELLOW', 'RED'].includes(meta.quality_rating ?? '') ? t(`campaigns.health.${meta.quality_rating}`) : '';
    return {
      title: t('metaSafety.alerts.qualityDropped'),
      body: [meta.channel, colour].filter(Boolean).join(' · '),
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'whatsapp.app_webhook_missing') {
    return { title: t('channels.appWebhook.missing'), body: meta.channel ?? '', to: `/setup/channels/${alert.target_id}/edit` };
  }
  if (alert.action === 'whatsapp.account_restricted') {
    const which = meta.restriction === 'utility' ? 'utility_restricted' : meta.restriction === 'account' ? 'account_restricted' : meta.restriction;
    return {
      title: t(`campaigns.pause.${pauseReason({ pause_reason: which ?? null })}.reason`),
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
  if (alert.action === 'meta.page_policy_enforcement') {
    return {
      title: t(meta.action === 'warning' ? 'metaSafety.alerts.pageWarning' : 'metaSafety.alerts.pageBlocked'),
      // Meta's own word for a restriction we have no text for.
      body: [meta.channel, meta.restriction].filter(Boolean).join(' · '),
      to: `/setup/channels/${alert.target_id}/edit`,
    };
  }
  if (alert.action === 'comment_rule.paused') {
    return { title: t('metaSafety.alerts.rulePaused'), body: [meta.name, meta.channel].filter(Boolean).join(' · '), to: '/setup/auto-private-replies' };
  }
  if (alert.action === 'webhook.paused') {
    return { title: t('topbar.alerts.webhookPaused'), body: meta.host ?? '', to: '/setup/api' };
  }
  if (alert.action.startsWith('ai.cost_limit.')) {
    const reached = alert.action === 'ai.cost_limit.reached';
    return { title: t(reached ? 'topbar.alerts.aiLimitReached' : 'topbar.alerts.aiLimitWarning'), body: '', to: '/account-settings' };
  }
  const token = alert.action === 'whatsapp.token_invalid';
  return {
    title: t(token ? 'topbar.alerts.tokenInvalid' : 'topbar.alerts.csatTemplate'),
    body: (token ? meta.channel : meta.template_name) ?? '',
    to: `/setup/channels/${alert.target_id}/edit`,
  };
}
