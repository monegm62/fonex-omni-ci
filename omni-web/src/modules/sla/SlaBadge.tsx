import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { SlaClock } from '@/app/api';
import { shortAge } from '@/modules/inbox/relativeTime';

export type SlaLevel = 'late' | 'soon' | 'running' | 'paused';

export function slaLevel(clock: SlaClock, now: number): SlaLevel {
  if (clock.due_at && Date.parse(clock.due_at) <= now) return 'late';
  if (clock.paused || !clock.due_at) return 'paused';
  return clock.warn_at && Date.parse(clock.warn_at) <= now ? 'soon' : 'running';
}

const TONE: Record<SlaLevel, string> = {
  late: 'bg-red-50 text-red-700',
  soon: 'bg-amber-50 text-amber-800',
  running: 'bg-gray-100 text-[var(--omni-text-secondary)]',
  paused: 'bg-gray-50 text-[var(--omni-text-muted)]',
};

const KIND_KEY = {
  first_response: 'sla.firstResponse',
  next_response: 'sla.nextResponse',
  resolution: 'sla.resolution',
} as const;

/** Due in, due soon or breached: the stored due time compared with now. */
export function SlaBadge({ clock }: { clock: SlaClock }) {
  const { t, i18n } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const level = slaLevel(clock, now);
  // Under one minute left reads as one minute.
  const left = () =>
    shortAge(new Date(now).toISOString(), i18n.language, Math.max(Date.parse(clock.due_at as string), now + 60_000));
  const text =
    level === 'late'
      ? t('sla.badge.late')
      : level === 'paused'
        ? t('sla.badge.paused')
        : level === 'soon'
          ? t('sla.badge.dueSoon')
          : t('sla.badge.dueIn', { time: left() });
  return (
    <span
      data-testid="sla-badge"
      data-level={level}
      title={`${clock.policy} · ${t(KIND_KEY[clock.kind])}`}
      className={clsx('inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium', TONE[level])}
    >
      {text}
    </span>
  );
}
