import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';

export type OmniRole = 'admin' | 'supervisor' | 'agent';

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export interface AuthenticatedActor {
  subject: string;
  email: string;
  role: OmniRole;
}

export interface AuthConfig {
  issuer: string;
  jwksUrl: string;
  clientId: string;
  keyResolver?: JWTVerifyGetKey;
}

const LOCALHOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i;
const DEV_ISSUER = 'http://localhost:8088/auth/realms/fonex-omni';
const DEV_JWKS_URL = 'http://localhost:8080/auth/realms/fonex-omni/protocol/openid-connect/certs';
const DEV_CLIENT_ID = 'omni-web';

export function resolveAuthConfig(
  overrides?: Partial<AuthConfig>,
  env: NodeJS.ProcessEnv = process.env,
): AuthConfig {
  const isProd = (env.NODE_ENV ?? '').toLowerCase() === 'production';
  const issuer = (overrides?.issuer ?? env.OMNI_OIDC_ISSUER ?? '').trim();
  const jwksUrl = (overrides?.jwksUrl ?? env.OMNI_OIDC_JWKS_URL ?? '').trim();
  const clientId = (overrides?.clientId ?? env.OMNI_OIDC_CLIENT_ID ?? '').trim();

  if (isProd) {
    const missing: string[] = [];
    if (!issuer) missing.push('OMNI_OIDC_ISSUER');
    if (!jwksUrl) missing.push('OMNI_OIDC_JWKS_URL');
    if (!clientId) missing.push('OMNI_OIDC_CLIENT_ID');
    if (missing.length > 0) {
      throw new Error(`Missing required OIDC env vars in production: ${missing.join(', ')}`);
    }
    if (LOCALHOST_RE.test(issuer)) {
      throw new Error('OMNI_OIDC_ISSUER cannot point to localhost in production');
    }
    if (LOCALHOST_RE.test(jwksUrl)) {
      throw new Error('OMNI_OIDC_JWKS_URL cannot point to localhost in production');
    }
    return { issuer, jwksUrl, clientId, keyResolver: overrides?.keyResolver };
  }

  return {
    issuer: issuer || DEV_ISSUER,
    jwksUrl: jwksUrl || DEV_JWKS_URL,
    clientId: clientId || DEV_CLIENT_ID,
    keyResolver: overrides?.keyResolver,
  };
}

const ROLE_RANK: Record<OmniRole, number> = {
  agent: 1,
  supervisor: 2,
  admin: 3,
};

const ROLE_PRIORITY: ReadonlyArray<readonly [string, OmniRole]> = [
  ['omni_admin', 'admin'],
  ['omni_supervisor', 'supervisor'],
  ['omni_agent', 'agent'],
];

export function hasMinimumRole(role: OmniRole, minimum: OmniRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function extractRole(payload: JWTPayload): OmniRole | null {
  const roles: string[] = [];
  const omniRoles = payload['omni_roles'];
  if (Array.isArray(omniRoles)) {
    roles.push(...omniRoles.map(String));
  }
  const realmAccess = payload['realm_access'] as { roles?: unknown } | undefined;
  if (realmAccess && Array.isArray(realmAccess.roles)) {
    roles.push(...realmAccess.roles.map(String));
  }
  for (const [kcRole, omniRole] of ROLE_PRIORITY) {
    if (roles.includes(kcRole)) {
      return omniRole;
    }
  }
  return null;
}

export class JwtVerifier {
  private readonly keyResolver: JWTVerifyGetKey;
  private readonly issuer: string;
  private readonly clientId: string;

  constructor(config: AuthConfig) {
    this.issuer = config.issuer;
    this.clientId = config.clientId;
    this.keyResolver = config.keyResolver ?? createRemoteJWKSet(new URL(config.jwksUrl));
  }

  async verify(token: string): Promise<AuthenticatedActor> {
    if (!token) {
      throw new Error('Missing bearer token');
    }
    const { payload } = await jwtVerify(token, this.keyResolver, {
      issuer: this.issuer,
      algorithms: ['RS256'],
    });

    const azp = typeof payload['azp'] === 'string' ? payload['azp'] : '';
    const aud = Array.isArray(payload.aud)
      ? payload.aud
      : typeof payload.aud === 'string'
        ? [payload.aud]
        : [];
    if (this.clientId && azp !== this.clientId && !aud.includes(this.clientId)) {
      throw new Error('Token client/audience mismatch');
    }

    const subject = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    const email = typeof payload['email'] === 'string' ? payload['email'].trim().toLowerCase() : '';
    if (!subject || !email) {
      throw new Error('Token missing required sub or email claim');
    }

    if (payload['email_verified'] !== true) {
      throw new ForbiddenError('Email address must be verified');
    }

    const role = extractRole(payload);
    if (!role) {
      throw new ForbiddenError('No Fonex Omni role assigned to this account');
    }

    return { subject, email, role };
  }
}
