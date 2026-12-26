import { getOidcManager } from '@/app/oidc';
import { useAuthStore } from '@/stores/auth.store';

const LONGEST_WAIT_MS = 60_000;

let renewing: Promise<boolean> | null = null;

/** 1, 2, 4 … 60 seconds, a little different in every tab: they must not all ask in the same moment. */
export function growingDelay(failures: number): number {
  return Math.min(LONGEST_WAIT_MS, 1000 * 2 ** failures) * (0.5 + Math.random() / 2);
}

/** False when there is no login token to go on with. Whoever asks at the same time shares one request. */
export function renewSignIn(): Promise<boolean> {
  renewing ??= renew()
    .catch(() => false)
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

async function renew(): Promise<boolean> {
  const manager = getOidcManager();
  const held = await manager.getUser();
  const user = held && (held.expires_in ?? 0) > 60 ? held : await manager.signinSilent();
  if (!user?.access_token) return false;
  // Signed out meanwhile: this token must not sign the person in again.
  if (!useAuthStore.getState().accessToken) return false;
  useAuthStore.setState({ accessToken: user.access_token });
  return true;
}
