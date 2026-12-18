import { jwtVerify, SignJWT, type JWTPayload } from 'jose';

/**
 * Short-lived HS256 inter-service tokens signed with omni-flows' own secret
 * (OMNI_FLOWS_SERVICE_TOKEN_SECRET — never the shared OMNI_SERVICE_TOKEN_SECRET).
 * 60s lifetime, 10s clock leeway. issueServiceToken only issues iss=omni-flows.
 */

export type ServiceName = 'omni-core' | 'omni-ai' | 'omni-flows';

export const ALLOWED_SERVICES: ReadonlySet<string> = new Set<ServiceName>([
  'omni-core',
  'omni-ai',
  'omni-flows',
]);

export const SERVICE_TOKEN_LIFETIME_SECONDS = 60;
export const SERVICE_TOKEN_CLOCK_LEEWAY_SECONDS = 10;

export class ServiceTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceTokenError';
  }
}

export interface IssueServiceTokenOptions {
  issuer?: ServiceName;
  audience: ServiceName;
  accountId: number;
  extra?: Record<string, unknown>;
}

export interface VerifyServiceTokenOptions {
  issuer: ServiceName;
  audience: ServiceName;
}

export interface ServiceTokenClaims extends JWTPayload {
  iss: string;
  aud: string;
  account_id: number;
  iat: number;
  exp: number;
}

export async function issueServiceToken(
  secret: string,
  options: IssueServiceTokenOptions,
): Promise<string> {
  if (!secret) {
    throw new ServiceTokenError('OMNI_FLOWS_SERVICE_TOKEN_SECRET is not set');
  }
  const issuer: ServiceName = options.issuer ?? 'omni-flows';
  if (issuer !== 'omni-flows') {
    throw new ServiceTokenError("omni-flows may only issue tokens with issuer 'omni-flows'");
  }
  if (!ALLOWED_SERVICES.has(options.audience)) {
    throw new ServiceTokenError('Unknown service name');
  }
  if (!Number.isInteger(options.accountId) || options.accountId <= 0) {
    throw new ServiceTokenError('Service token requires a positive integer account_id');
  }

  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {};
  if (options.extra) {
    for (const [key, value] of Object.entries(options.extra)) {
      if (!['iss', 'aud', 'account_id', 'iat', 'exp'].includes(key)) {
        payload[key] = value;
      }
    }
  }
  payload['account_id'] = options.accountId;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience(options.audience)
    .setIssuedAt(now)
    .setExpirationTime(now + SERVICE_TOKEN_LIFETIME_SECONDS)
    .sign(new TextEncoder().encode(secret));
}

export async function verifyServiceToken(
  token: string,
  secret: string,
  options: VerifyServiceTokenOptions,
): Promise<ServiceTokenClaims> {
  if (!secret) {
    throw new ServiceTokenError('OMNI_FLOWS_SERVICE_TOKEN_SECRET is not set');
  }
  if (!ALLOWED_SERVICES.has(options.issuer) || !ALLOWED_SERVICES.has(options.audience)) {
    throw new ServiceTokenError('Unknown service name');
  }

  let payload: JWTPayload;
  try {
    const result = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      issuer: options.issuer,
      audience: options.audience,
      clockTolerance: SERVICE_TOKEN_CLOCK_LEEWAY_SECONDS,
      requiredClaims: ['exp', 'iat', 'iss', 'aud', 'account_id'],
    });
    payload = result.payload;
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown error';
    throw new ServiceTokenError(`Invalid service token: ${detail}`);
  }

  const accountId = payload['account_id'];
  if (typeof accountId !== 'number' || !Number.isInteger(accountId) || accountId <= 0) {
    throw new ServiceTokenError('Service token has no valid account_id');
  }

  return payload as ServiceTokenClaims;
}
