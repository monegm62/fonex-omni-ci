import type { TFunction } from 'i18next';
import { ApiError } from '@/app/api';

const KNOWN = [
  'name_mismatch', 'already_open', 'already_erased', 'export_running', 'erase_running', 'legal_hold', 'last_admin',
  'installation_owner', 'cannot_erase_self', 'other_workspace',
];

export function errorText(error: unknown, t: TFunction): string {
  const code = error instanceof ApiError ? (error.body as { error?: string } | undefined)?.error : undefined;
  return t(code && KNOWN.includes(code) ? `privacy.errors.${code}` : 'invitations.errors.sign_in_unavailable');
}
