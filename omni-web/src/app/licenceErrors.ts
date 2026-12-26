import { ApiError } from '@/app/api';

const KEYS: Record<string, string> = {
  licence_ended: 'licence.refused',
  licence_seats_full: 'licence.maxSeats',
  companies_limit_reached: 'licence.maxWorkspaces',
  channels_limit_reached: 'licence.maxChannels',
};

/** The text key when the licence of the installation refused an addition, else null. */
export function licenceErrorKey(err: unknown): string | null {
  const body = err instanceof ApiError ? (err.body as { code?: string; error?: string } | undefined) : undefined;
  return KEYS[body?.code ?? ''] ?? KEYS[body?.error ?? ''] ?? null;
}
