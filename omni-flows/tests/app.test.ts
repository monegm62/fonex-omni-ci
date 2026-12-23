import { describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { resolveAuthConfig } from '../src/auth.js';

async function setupAuth() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'flows-test-kid';
  const keyResolver = createLocalJWKSet({ keys: [jwk] });

  const sign = async (overrides: Record<string, unknown> = {}) => {
    return new SignJWT({
      sub: 'demo-user-1',
      azp: 'omni-web',
      email: 'admin@demo.local',
      email_verified: true,
      omni_roles: ['omni_admin'],
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'flows-test-kid' })
      .setIssuer('http://localhost:8088/auth/realms/fonex-omni')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  };

  return { app: buildApp({ keyResolver }), sign };
}

describe('omni-flows service', () => {
  it('returns ok on /health without auth', async () => {
    const { app } = await setupAuth();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe('omni-flows');
  });

  it('rejects unauthenticated requests to /v1/info', async () => {
    const { app } = await setupAuth();
    const res = await app.inject({ method: 'GET', url: '/v1/info' });
    expect(res.statusCode).toBe(401);
  });

  it('verifies JWT and enforces RBAC on /v1/admin/status', async () => {
    const { app, sign } = await setupAuth();
    const adminToken = await sign({ omni_roles: ['omni_admin'] });

    const infoRes = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(infoRes.statusCode).toBe(200);
    expect(infoRes.json().actor_role).toBe('admin');

    const adminRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/status',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(adminRes.statusCode).toBe(200);

    const agentToken = await sign({
      omni_roles: [],
      realm_access: { roles: ['omni_agent'] },
      email: 'agent@demo.local',
    });
    const forbiddenRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/status',
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(forbiddenRes.statusCode).toBe(403);
  });

  it('rejects mismatched audience and missing email', async () => {
    const { app, sign } = await setupAuth();
    const wrongAud = await sign({ azp: 'other-app', aud: 'other-app' });
    const res1 = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${wrongAud}` },
    });
    expect(res1.statusCode).toBe(401);

    const noEmail = await sign({ email: '' });
    const res2 = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${noEmail}` },
    });
    expect(res2.statusCode).toBe(401);
  });

  it('rejects unverified email and realm users without omni_* roles with 403', async () => {
    const { app, sign } = await setupAuth();
    const unverified = await sign({ email_verified: false });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/info',
          headers: { authorization: `Bearer ${unverified}` },
        })
      ).statusCode,
    ).toBe(403);

    const noRole = await sign({ omni_roles: [], realm_access: { roles: ['offline_access'] } });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/info',
          headers: { authorization: `Bearer ${noRole}` },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('refuses missing or localhost OIDC config in production', () => {
    expect(() => resolveAuthConfig(undefined, { NODE_ENV: 'production' })).toThrow(/OMNI_OIDC_ISSUER/);
    expect(() =>
      resolveAuthConfig(undefined, {
        NODE_ENV: 'production',
        OMNI_OIDC_ISSUER: 'http://localhost:8088/auth/realms/fonex-omni',
        OMNI_OIDC_JWKS_URL: 'https://auth.example.com/certs',
        OMNI_OIDC_CLIENT_ID: 'omni-web',
      }),
    ).toThrow(/localhost/i);

    const ok = resolveAuthConfig(undefined, {
      NODE_ENV: 'production',
      OMNI_OIDC_ISSUER: 'https://auth.example.com/realms/fonex-omni',
      OMNI_OIDC_JWKS_URL: 'https://auth.example.com/realms/fonex-omni/protocol/openid-connect/certs',
      OMNI_OIDC_CLIENT_ID: 'omni-web',
    });
    expect(ok.clientId).toBe('omni-web');
  });
});
