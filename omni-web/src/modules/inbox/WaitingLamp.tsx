import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { shortAge } from './relativeTime';

/** The lamp is full when the customer has waited this long. */
export const LAMP_FULL_MINUTES = 10;

export function lampLevel(waitingSince: string, now: number): number {
  const minutes = (now - Date.parse(waitingSince)) / 60_000;
  if (!Number.isFinite(minutes)) return 0;
  // A customer who just wrote already shows: 10% is the smallest visible light.
  return Math.round(Math.min(1, Math.max(0.1, minutes / LAMP_FULL_MINUTES)) * 100);
}

/** The line lamp of an old switchboard: it rises while a customer waits for an answer. */
export function WaitingLamp({ since }: { since: string }) {
  const { t, i18n } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // Under one minute reads as one minute.
  const label = t('inbox.waitingSince', {
    time: shortAge(since, i18n.language, Math.max(now, Date.parse(since) + 60_000)),
  });
  return (
    <span data-testid="waiting-lamp" title={label} className="absolute inset-y-0 start-0 w-2.5">
      <span aria-hidden="true" className="h-full w-1 bg-[var(--omni-primary)] flex flex-col justify-end">
        <span
          className="block w-full bg-[var(--omni-accent)] transition-[height] duration-500 motion-reduce:transition-none"
          style={{ height: `${lampLevel(since, now)}%` }}
        />
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
