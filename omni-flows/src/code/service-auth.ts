/**
 * Checks a service token sent to omni-flows. As design and the wire contract have it for
 * omni-core, traffic to omni-flows is signed with OMNI_FLOWS_SERVICE_TOKEN_SECRET, never with
 * the secret omni-core and omni-ai share.
 */
import { jwtVerify } from 'jose';
import type { ServiceName } from '../service-token.js';

const CLOCK_LEEWAY_SECONDS = 10;

/** The workspace the token acts for, or null. */
export async function serviceAccountId(
  authorization: string | undefined,
  secret: string,
  issuer: ServiceName,
): Promise<number | null> {
  if (!authorization?.startsWith('Bearer ')) return null;
  try {
    const { payload } = await jwtVerify(authorization.slice(7).trim(), new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      issuer,
      audience: 'omni-flows',
      requiredClaims: ['exp', 'iat'],
      // Callers issue them for 60 s; a longer `exp` does not keep one alive.
      maxTokenAge: '5m',
      clockTolerance: CLOCK_LEEWAY_SECONDS,
    });
    const account = payload.account_id;
    return typeof account === 'number' && Number.isSafeInteger(account) && account > 0 ? account : null;
  } catch {
    return null; // every reason is answered the same way
  }
}
