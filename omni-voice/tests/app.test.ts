import { spawnSync } from 'node:child_process';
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

  it('serves /v1/info only with a token, whatever its Keycloak role', async () => {
    const { app, sign } = await setupVoiceAuth();
    expect((await app.inject({ method: 'GET', url: '/v1/info' })).statusCode).toBe(401);

    const token = await sign({ omni_roles: [] });
    const res = await app.inject({ method: 'GET', url: '/v1/info', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty('actor_role');
  });

  it('rejects invalid audience claims and a missing email', async () => {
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

  it('starts in production as the server file starts it, and ends with one line when a setting is missing', () => {
    const start = (env: Record<string, string>) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts', '--check'], {
        env: { PATH: process.env['PATH'] ?? '', NODE_ENV: 'production', OMNI_OIDC_CLIENT_ID: 'omni-web', ...env },
        encoding: 'utf8',
        timeout: 25_000,
      });
    const server = {
      OMNI_OIDC_ISSUER: 'https://203.0.113.7/auth/realms/fonex-omni',
      OMNI_OIDC_JWKS_URL: 'http://keycloak:8080/auth/realms/fonex-omni/certs',
    };
    expect(start(server)).toMatchObject({ status: 0, stderr: '' });
    const { status, stderr } = start({ ...server, OMNI_OIDC_ISSUER: '' });
    expect(status).toBe(1);
    expect(stderr.trim().split('\n')).toEqual([expect.stringMatching(/^omni-voice does not start: .*OMNI_OIDC_ISSUER/)]);
  }, 60_000); // it starts two processes, which is slow on a busy machine
});
