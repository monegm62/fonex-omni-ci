import type { TFunction } from 'i18next';
import { ApiError } from '@/app/api';

const LABELS: Record<string, string> = {
  customer_opted_out: 'campaigns.skip.opted_out',
  no_consent: 'campaigns.skip.no_consent',
  cooldown: 'campaigns.skip.cooldown',
  contact_blocked: 'metaSafety.blockedInWhatsapp',
  frequency_cap: 'campaigns.skip.frequency_cap',
};

/** The reason kept on a message that was not sent: one of our codes in words, anything else as it came. */
export const refusalText = (reason: string, t: TFunction): string => (LABELS[reason] ? t(LABELS[reason]) : reason);

/** Why a template did not go out, in the person's language where the reason is a known one. */
export function templateRefusal(err: unknown, t: TFunction): string {
  const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
  if (code && LABELS[code]) return t(LABELS[code]);
  return err instanceof Error ? err.message : '';
}
