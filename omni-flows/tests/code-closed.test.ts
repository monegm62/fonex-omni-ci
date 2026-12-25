import { SignJWT } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { CodeUnavailableError, createCodeRunner } from '../src/code/index.js';
import { resolveAppConfig } from '../src/config.js';
import { PublicOnlyHttpClient } from '../src/net.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb } from './helpers/fake-db.js';

const prod: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  OMNI_OIDC_ISSUER: 'https://auth.example.com/realms/fonex-omni',
  OMNI_OIDC_JWKS_URL: 'https://auth.example.com/certs',
  OMNI_OIDC_CLIENT_ID: 'omni-web',
  DATABASE_URL: 'postgres://omni:secret@db.internal:5432/fonex_omni',
  REDIS_URL: 'redis://redis.internal:6379/2',
  OMNI_CORE_URL: 'https://core.internal:3000',
  OMNI_AI_URL: 'http://ai.internal:8001',
  OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'prod-flows-service-secret-at-least-32-chars',
  OMNI_SECRETS_KEY: 'prod-secrets-master-key',
};

describe('OMNI_FLOWS_SANDBOX', () => {
  it('is off when unset, in production and elsewhere', () => {
    expect(resolveAppConfig(undefined, prod).sandboxMode).toBe('off');
    expect(resolveAppConfig(undefined, { NODE_ENV: 'development' }).sandboxMode).toBe('off');
    expect(resolveAppConfig(undefined, { OMNI_FLOWS_SANDBOX: 'lcoal' }).sandboxMode).toBe('off');
  });

  it('runs without bubblewrap only when told to, never in production', () => {
    expect(resolveAppConfig(undefined, { OMNI_FLOWS_SANDBOX: 'local' }).sandboxMode).toBe('local');
    for (const value of ['local', 'lcoal']) {
      expect(() => resolveAppConfig(undefined, { ...prod, OMNI_FLOWS_SANDBOX: value })).toThrow(/bwrap/);
    }
  });

  it('runs no code when off', async () => {
    const lines: string[] = [];
    const sandbox = createCodeRunner({ sandbox: 'off', log: (line) => lines.push(line) });
    expect(sandbox.status()).toBe('off');
    await expect(sandbox.forAccount(1).runAction('return 1', {})).rejects.toThrow(CodeUnavailableError);
    await expect(sandbox.forAccount(1).evaluate('return true', {})).rejects.toThrow(CodeUnavailableError);
    expect(lines).toEqual([]);
    sandbox.close();
  });

  it.skipIf(process.platform === 'linux')('says once that bubblewrap does not work', async () => {
    const lines: string[] = [];
    const sandbox = createCodeRunner({ sandbox: 'bwrap', log: (line) => lines.push(line) });
    await sandbox.start();
    await expect(sandbox.forAccount(1).evaluate('return true', {})).rejects.toThrow(CodeUnavailableError);
    await expect(sandbox.forAccount(2).evaluate('return true', {})).rejects.toThrow(CodeUnavailableError);
    expect(sandbox.status()).toBe('unavailable');
    expect(lines).toHaveLength(1);
    sandbox.close();
  });
});

describe('the service without a sandbox', () => {
  const row = {
    id: '4',
    name: 'f',
    description: '',
    params_schema: { type: 'object', properties: {} },
    call_function: 'return 1',
    created_at: new Date(),
    updated_at: new Date(),
  };
  const modes = process.platform === 'linux' ? (['off'] as const) : (['off', 'bwrap'] as const);

  it.each(modes)('starts, stays healthy and answers 503 to runs: %s', async (sandboxMode) => {
    const { db } = createFakeDb(() => [row]);
    const { app, headersFor } = await setupApp({ db, config: { sandboxMode } });
    await app.ready();
    await vi.waitFor(async () => {
      const health = await app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json().checks.sandbox).toBe(sandboxMode === 'off' ? 'off' : 'unavailable');
    });

    const headers = await headersFor('admin', 1);
    expect((await app.inject({ method: 'GET', url: '/v1/functions/4', headers })).statusCode).toBe(200);
    const token = await new SignJWT({ account_id: 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('omni-ai')
      .setAudience('omni-flows')
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(new TextEncoder().encode(process.env['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] ?? 'omni-dev-flows-service-token-secret-0123456789'));
    for (const [url, auth, payload] of [
      ['/v1/functions/4/run', headers, {}],
      ['/internal/v1/functions/4/invoke', { authorization: `Bearer ${token}` }, { account_id: 1, args: {} }],
    ] as const) {
      const res = await app.inject({ method: 'POST', url, headers: auth, payload });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe('code_unavailable');
    }
    await app.close();
  });
});

describe('one workspace', () => {
  it('uses at most two of the four workers, and the others are not held up', async () => {
    let held = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const http = new PublicOnlyHttpClient({
      resolver: async () => ['93.184.216.34'],
      transport: async () => {
        held += 1;
        await gate;
        return { status: 200, headers: {}, body: '' };
      },
    });
    const sandbox = createCodeRunner({ sandbox: 'local', size: 4, http, limits: { wallMs: 20_000 } });
    const busy = [1, 2, 3, 4].map(() =>
      sandbox.forAccount(1).runAction('await http("https://api.example.com/"); return 1', {}),
    );
    await vi.waitFor(() => expect(held).toBe(2), { timeout: 10_000 });
    await expect(sandbox.forAccount(2).evaluate('return true', {})).resolves.toBe(true);
    expect(held).toBe(2);
    open();
    expect((await Promise.all(busy)).map((out) => out.result)).toEqual([1, 1, 1, 1]);
    sandbox.close();
  }, 30_000);
});
