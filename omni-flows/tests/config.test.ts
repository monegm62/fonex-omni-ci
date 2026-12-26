import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { processCount, shareOf, resolveAppConfig } from '../src/config.js';

/** Each of these starts a process, which is slow on a busy machine. */
const START_MS = 60_000;

describe('the start of the service', () => {
  const start = (env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts', '--check'], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      encoding: 'utf8',
      timeout: 55_000,
    });
  /** As deploy/docker-compose.server.yml starts it on a server without a name of its own. */
  const server = {
    NODE_ENV: 'production', OMNI_FLOWS_PROCESSES: '2', OMNI_FLOWS_SANDBOX: 'off',
    OMNI_OIDC_ISSUER: 'https://203.0.113.7/auth/realms/fonex-omni',
    OMNI_OIDC_JWKS_URL: 'http://keycloak:8080/auth/realms/fonex-omni/certs', OMNI_OIDC_CLIENT_ID: 'omni-web',
    DATABASE_URL: 'postgres://omni:x@postgres:5432/omni', REDIS_URL: 'redis://redis:6379/2',
    OMNI_CORE_URL: 'http://omni-core:3000', OMNI_AI_URL: 'http://omni-ai:8001',
    OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'f'.repeat(40), OMNI_SECRETS_KEY: 'a-secrets-key',
  };

  it('accepts what the server file gives it, in production', () => {
    const { status, stderr } = start(server);
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
  }, START_MS);

  it.each([
    ['OMNI_SECRETS_KEY', /OMNI_SECRETS_KEY/],
    ['OMNI_OIDC_ISSUER', /OMNI_OIDC_ISSUER/],
    ['OMNI_FLOWS_SERVICE_TOKEN_SECRET', /OMNI_FLOWS_SERVICE_TOKEN_SECRET/],
  ])('ends with one line without %s', (name, says) => {
    const { status, stderr } = start({ ...server, [name]: '' });
    expect(status).toBe(1);
    expect(stderr.trim().split('\n')).toEqual([expect.stringMatching(/^omni-flows does not start: /)]);
    expect(stderr).toMatch(says);
  }, START_MS);
});

describe('resolveAppConfig (production fail-fast)', () => {
  it('provides safe development defaults outside production', () => {
    const cfg = resolveAppConfig(undefined, { NODE_ENV: 'development' });
    expect(cfg.isProduction).toBe(false);
    expect(cfg.port).toBe(8002);
    expect(cfg.databaseUrl).toContain('postgres://');
    expect(cfg.redisUrl).toContain('redis://');
    expect(cfg.omniCoreUrl).toBe('http://localhost:3000');
    expect(cfg.omniAiUrl).toBe('http://localhost:8001');
    expect(cfg.omniFlowsServiceTokenSecret.length).toBeGreaterThanOrEqual(32);
    expect(cfg.secretsKey.length).toBe(32);
    expect(cfg.sandboxMode).toBe('off');
    expect(cfg.workspaceAccessCacheSeconds).toBe(60);
  });

  it('fails fast in production when required env vars are missing or insecure', () => {
    const validProdEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      OMNI_OIDC_ISSUER: 'https://auth.example.com/realms/fonex-omni',
      OMNI_OIDC_JWKS_URL: 'https://auth.example.com/realms/fonex-omni/protocol/openid-connect/certs',
      OMNI_OIDC_CLIENT_ID: 'omni-web',
      DATABASE_URL: 'postgres://omni:secret@db.internal:5432/fonex_omni',
      REDIS_URL: 'redis://redis.internal:6379/2',
      OMNI_CORE_URL: 'https://core.internal:3000',
      OMNI_AI_URL: 'http://ai.internal:8001',
      OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'prod-flows-service-secret-at-least-32-chars',
      OMNI_SECRETS_KEY: 'prod-secrets-master-key',
      OMNI_FLOWS_SANDBOX: 'bwrap',
    };

    const ok = resolveAppConfig(undefined, validProdEnv);
    expect(ok.isProduction).toBe(true);
    expect(ok.sandboxMode).toBe('bwrap');

    expect(() => resolveAppConfig(undefined, { ...validProdEnv, DATABASE_URL: '' })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => resolveAppConfig(undefined, { ...validProdEnv, REDIS_URL: '' })).toThrow(
      /REDIS_URL/,
    );
    for (const OMNI_AI_URL of ['', 'ftp://ai.internal']) {
      expect(() => resolveAppConfig(undefined, { ...validProdEnv, OMNI_AI_URL })).toThrow(/OMNI_AI_URL/);
    }
    expect(() => resolveAppConfig(undefined, { ...validProdEnv, OMNI_CORE_URL: '' })).toThrow(
      /OMNI_CORE_URL/,
    );
    expect(() =>
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_CORE_URL: 'ftp://core.internal' }),
    ).toThrow(/OMNI_CORE_URL/);
    // Native Ubuntu 24.04 systemd deployment permits loopback OMNI_CORE_URL
    expect(
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_CORE_URL: 'http://127.0.0.1:3000' })
        .omniCoreUrl,
    ).toBe('http://127.0.0.1:3000');
    expect(() =>
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_FLOWS_SERVICE_TOKEN_SECRET: '' }),
    ).toThrow(/OMNI_FLOWS_SERVICE_TOKEN_SECRET/);
    expect(() =>
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'too-short' }),
    ).toThrow(/32 characters/i);
    expect(() =>
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_SECRETS_KEY: '' }),
    ).toThrow(/OMNI_SECRETS_KEY/);
    expect(() =>
      resolveAppConfig(undefined, { ...validProdEnv, OMNI_FLOWS_SANDBOX: 'local' }),
    ).toThrow(/bwrap/i);
  });
});

describe('processes', () => {
  it('is one unless a number is given, and refuses what is not one', () => {
    expect(processCount({})).toBe(1);
    expect(processCount({ OMNI_FLOWS_PROCESSES: '' })).toBe(1);
    expect(processCount({ OMNI_FLOWS_PROCESSES: '3' })).toBe(3);
    for (const bad of ['0', '-1', '1.5', 'two', '17']) {
      expect(() => processCount({ OMNI_FLOWS_PROCESSES: bad })).toThrow('OMNI_FLOWS_PROCESSES');
    }
  });

  it('divide a limit of a company between them, and leave each at least one', () => {
    expect([undefined, '2', '3', '16'].map((n) => shareOf(10, { OMNI_FLOWS_PROCESSES: n }))).toEqual([10, 5, 3, 1]);
  });
});
