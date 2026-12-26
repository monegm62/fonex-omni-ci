import { ApiError } from '@/app/api';
import { licenceErrorKey } from '@/app/licenceErrors';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** A refusal in the reader's language. The server's own words are the fallback. */
export function invitationErrorText(err: unknown, t: Translate, fallback = t('common.error')): string {
  if (!(err instanceof ApiError)) return fallback;
  const licence = licenceErrorKey(err);
  if (licence) return t(licence);
  const code = (err.body as { error?: string } | undefined)?.error;
  return code ? t(`invitations.errors.${code}`, { defaultValue: err.message }) : err.message;
}
