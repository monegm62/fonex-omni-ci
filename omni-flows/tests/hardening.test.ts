import { describe, expect, it, vi } from 'vitest';
import { resolveAppConfig } from '../src/config.js';
import { createCoreCheck, secretsConfigured, type CoreProbeFetcher } from '../src/health.js';
import { setupApp } from './helpers/auth.js';
import { verifyToken } from './helpers/verify-token.js';

const boom = () => {
  throw Object.assign(new Error('duplicate key value (customer@secret.example)'), {
    code: '08006',
  });
};

const settingsRepo = { getByAccount: boom, upsert: boom };

describe('errors and logs', () => {
  it('answers a generic 500 without database text, and logs no token, body or row value', async () => {
    const lines: string[] = [];
    const { app, headersFor } = await setupApp({
      settingsRepo: { getByAccount: boom, upsert: boom },
      logStream: { write: (line: string) => void lines.push(line) },
    });
    const headers = await headersFor();

    const res = await app.inject({
      method: 'PUT',
      url: '/v1/settings?q=private-search',
      headers,
      payload: {
        intent_confidence_threshold: 5,
        handover_timeout_sec: 5,
        language_detection: true,
      },
    });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal_error', message: 'Internal server error' });
    const log = lines.join('');
    expect(log).toContain('/v1/settings');
    expect(log).toContain('08006');
    for (const secret of [
      headers.authorization.slice(7),
      'customer@secret.example',
      'private-search',
      'intent_confidence_threshold',
    ]) {
      expect(log).not.toContain(secret);
    }
  });

  it('uses the {error, message} shape for unknown routes and broken JSON', async () => {
    const { app, headersFor } = await setupApp({ settingsRepo });
    const missing = await app.inject({ method: 'GET', url: '/v1/nothing' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'not_found', message: 'Route not found' });

    const broken = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { ...(await headersFor()), 'content-type': 'application/json' },
      payload: '{"a":',
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error).toBe('bad_request');
  });

  it('authenticates before reading the body', async () => {
    const { app } = await setupApp({ settingsRepo });
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { 'content-type': 'application/json' },
      payload: '{"a":',
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('health: omni-core URL and secrets', () => {
  const config = resolveAppConfig({ omniCoreUrl: 'http://core.test:3000' }, {});
  const answer = (status: number, body: unknown) =>
    vi.fn<CoreProbeFetcher>(async () => ({ status, json: async () => body }));

  it('is healthy when omni-core accepts our token (unknown subject -> not_found)', async () => {
    const fetcher = answer(404, { error: 'not_found' });
    expect(await createCoreCheck(config, fetcher)()).toBe(true);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toContain('http://core.test:3000/api/omni/internal/v1/workspace-access?');
    await verifyToken(
      init.headers.Authorization.slice(7),
      config.omniFlowsServiceTokenSecret,
    );
  });

  it('is healthy when the workspace it asks about is suspended', async () => {
    expect(await createCoreCheck(config, answer(404, { error: 'workspace_suspended' }))()).toBe(true);
  });

  it.each([
    ['a wrong secret', 401, { error: 'unauthorized' }],
    ['a wrong URL', 404, {}],
    ['a broken core', 500, {}],
  ])('is unhealthy with %s', async (_name, status, body) => {
    expect(await createCoreCheck(config, answer(status, body))()).toBe(false);
  });

  it('is unhealthy when omni-core cannot be reached, and caches the answer briefly', async () => {
    let now = 0;
    const fetcher = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const check = createCoreCheck(config, fetcher, () => now);
    expect(await check()).toBe(false);
    expect(await check()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now = 60_000;
    await check();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('knows whether both secrets were really configured', () => {
    const env = { OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'a', OMNI_SECRETS_KEY: 'b' };
    expect(secretsConfigured(env)).toBe(true);
    expect(secretsConfigured({ ...env, OMNI_SECRETS_KEY: ' ' })).toBe(false);
    expect(secretsConfigured({ ...env, OMNI_FLOWS_SERVICE_TOKEN_SECRET: '' })).toBe(false);
    expect(
      secretsConfigured({ OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'a', OMNI_SECRETS_KEY_FILE: '/k' }),
    ).toBe(true);
  });

  it('reports degraded (503) when the core or secrets check fails', async () => {
    const { app } = await setupApp({
      healthChecks: { core: async () => false, secrets: async () => true },
    });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      status: 'degraded',
      checks: { core: 'error', secrets: 'ok' },
    });
  });
});
