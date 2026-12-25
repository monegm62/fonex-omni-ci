import type { MonitorStatusKey } from '@/app/api';

export const MEDIA_KIND_OPTIONS = [
  'webchat',
  'whatsapp_cloud',
  'messenger',
  'facebook_comments',
  'instagram_dm',
  'instagram_comments',
  'email',
] as const;

export const MONITOR_STATUS_ORDER: MonitorStatusKey[] = [
  'with_operator',
  'queued',
  'pending',
  'active',
  'snoozed',
  'resolved',
];

export interface StatusVisualStyle {
  iconBg: string;
  iconColor: string;
  badgeBg: string;
  badgeText: string;
}

export const OVERVIEW_ALL_STYLE: StatusVisualStyle = {
  iconBg: 'bg-[#F3E8FF]',
  iconColor: 'text-[#8B5CF6]',
  badgeBg: 'bg-[#F3E8FF]',
  badgeText: 'text-[#7C3AED]',
};

export const STATUS_VISUAL_STYLES: Record<MonitorStatusKey, StatusVisualStyle> = {
  with_operator: {
    iconBg: 'bg-[#E0F2FE]',
    iconColor: 'text-[#0284C7]',
    badgeBg: 'bg-[#E0F2FE]',
    badgeText: 'text-[#0369A1]',
  },
  queued: {
    iconBg: 'bg-[#FEF3C7]',
    iconColor: 'text-[#EA580C]',
    badgeBg: 'bg-[#FEF3C7]',
    badgeText: 'text-[#C2410C]',
  },
  pending: {
    iconBg: 'bg-[#FEF9C3]',
    iconColor: 'text-[#CA8A04]',
    badgeBg: 'bg-[#FEF9C3]',
    badgeText: 'text-[#A16207]',
  },
  active: {
    iconBg: 'bg-[#DCFCE7]',
    iconColor: 'text-[#16A34A]',
    badgeBg: 'bg-[#DCFCE7]',
    badgeText: 'text-[#15803D]',
  },
  snoozed: {
    iconBg: 'bg-[#E5E7EB]',
    iconColor: 'text-[#4B5563]',
    badgeBg: 'bg-[#E5E7EB]',
    badgeText: 'text-[#374151]',
  },
  resolved: {
    iconBg: 'bg-[#CCFBF1]',
    iconColor: 'text-[#0D9488]',
    badgeBg: 'bg-[#CCFBF1]',
    badgeText: 'text-[#0F766E]',
  },
};

/**
 * Formats non-negative elapsed seconds into `HH:MM:SS` matching [01] / [02].
 */
export function formatDurationHms(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

export function formatShortTimestamp(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function memberPresenceDotClass(state: string): string {
  switch (state) {
    case 'ready':
      return 'bg-[var(--omni-ready)]';
    case 'not_ready':
      return 'bg-[#F59E0B]';
    case 'offline':
      return 'bg-[#DC3545]';
    case 'disconnected':
    default:
      return 'bg-[#9CA3AF]';
  }
}
