import { describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildVoiceApp } from '../src/app.js';
import { resolveVoiceAuthConfig } from '../src/auth.js';

async function setupVoiceAuth() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'voice-test-kid';
  const keyResolver = createLocalJWKSet({ keys: [jwk] });

  const sign = async (overrides: Record<string, unknown> = {}) => {
    return new SignJWT({
      sub: 'demo-voice-1',
      azp: 'omni-web',
      email: 'supervisor@demo.local',
      email_verified: true,
      omni_roles: ['omni_supervisor'],
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'voice-test-kid' })
      .setIssuer('http://localhost:8088/auth/realms/fonex-omni')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  };

  return { app: buildVoiceApp({ keyResolver }), sign };
}

describe('omni-voice service', () => {
  it('returns ok and test-only pbx mode on /health', async () => {
    const { app } = await setupVoiceAuth();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe('omni-voice');
    expect(res.json().pbx_mode).toBe('test-only');
  });

  it('rejects unauthenticated requests and enforces supervisor RBAC', async () => {
    const { app, sign } = await setupVoiceAuth();
    expect((await app.inject({ method: 'GET', url: '/v1/info' })).statusCode).toBe(401);

    const supToken = await sign();
    const supRes = await app.inject({
      method: 'GET',
      url: '/v1/supervisor/status',
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(supRes.statusCode).toBe(200);
    expect(supRes.json().actor_role).toBe('supervisor');

    const agentToken = await sign({ omni_roles: ['omni_agent'], email: 'agent@demo.local' });
    const forbidden = await app.inject({
      method: 'GET',
      url: '/v1/supervisor/status',
      headers: { authorization: `Bearer ${agentToken}` },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it('rejects invalid audience claims, missing email, unverified email, and users without omni_* role', async () => {
    const { app, sign } = await setupVoiceAuth();
    const badToken = await sign({ azp: 'unknown', aud: 'unknown' });
    const res = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${badToken}` },
    });
    expect(res.statusCode).toBe(401);

    const noEmail = await sign({ email: '' });
    const resNoEmail = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${noEmail}` },
    });
    expect(resNoEmail.statusCode).toBe(401);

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

    const realmSup = await sign({
      omni_roles: [],
      realm_access: { roles: ['omni_supervisor'] },
      email: 'sup2@demo.local',
    });
    const infoOk = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${realmSup}` },
    });
    expect(infoOk.statusCode).toBe(200);
    expect(infoOk.json().actor_role).toBe('supervisor');

    const noRole = await sign({
      omni_roles: [],
      realm_access: { roles: ['unrelated'] },
      email: 'agent2@demo.local',
    });
    const noRoleRes = await app.inject({
      method: 'GET',
      url: '/v1/info',
      headers: { authorization: `Bearer ${noRole}` },
    });
    expect(noRoleRes.statusCode).toBe(403);
  });

  it('refuses missing or localhost OIDC config in production', () => {
    expect(() => resolveVoiceAuthConfig(undefined, { NODE_ENV: 'production' })).toThrow(/OMNI_OIDC_ISSUER/);
    expect(() =>
      resolveVoiceAuthConfig(undefined, {
        NODE_ENV: 'production',
        OMNI_OIDC_ISSUER: 'http://127.0.0.1:8088/auth/realms/fonex-omni',
        OMNI_OIDC_JWKS_URL: 'https://auth.example.com/certs',
        OMNI_OIDC_CLIENT_ID: 'omni-web',
      }),
    ).toThrow(/localhost/i);

    const ok = resolveVoiceAuthConfig(undefined, {
      NODE_ENV: 'production',
      OMNI_OIDC_ISSUER: 'https://auth.example.com/realms/fonex-omni',
      OMNI_OIDC_JWKS_URL: 'https://auth.example.com/realms/fonex-omni/protocol/openid-connect/certs',
      OMNI_OIDC_CLIENT_ID: 'omni-web',
    });
    expect(ok.clientId).toBe('omni-web');
  });
});
