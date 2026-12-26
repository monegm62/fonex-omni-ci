import type { TFunction } from 'i18next';
import { ApiError } from '@/app/api';

/** What the server says by a code, so that each reader gets it in their language. */
const LABELS: Record<string, string> = {
  meta_wrong_account: 'metaSafety.server.meta_wrong_account',
  meta_token_refused: 'metaSafety.server.meta_token_refused',
  meta_unreachable: 'metaSafety.server.meta_unreachable',
  meta_page_taken: 'metaSafety.server.meta_page_taken',
  meta_app_taken: 'metaSafety.server.meta_app_taken',
  meta_no_answer: 'metaSafety.server.meta_no_answer',
  meta_page_blocked: 'metaSafety.server.meta_page_blocked',
  meta_refused: 'metaSafety.server.meta_refused',
  another_system: 'metaSafety.server.another_system',
  asked_for_person: 'metaSafety.server.asked_for_person',
};

/** The words of a known code; any other text as it is. */
export function serverText(text: string | null | undefined, t: TFunction): string {
  return text && LABELS[text] ? t(LABELS[text]) : (text ?? '');
}

/** The words of a refused request: of its code where we have them, else the server's message. */
export function errorText(err: unknown, t: TFunction): string {
  const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
  if (code && LABELS[code]) return t(LABELS[code]);
  return err instanceof Error ? err.message : '';
}
