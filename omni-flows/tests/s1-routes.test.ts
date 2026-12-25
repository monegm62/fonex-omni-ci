import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { decryptString, resolveSecretsKey } from '../src/secret-box.js';
import type {
  ApiKeyRecord,
  ApiKeysRepository,
  AutomationSettingsRecord,
  AutomationSettingsRepository,
} from '../src/db/repositories.js';
import type { WorkspaceAccessFetcher } from '../src/workspace.js';

function createInMemoryRepos() {
  const settingsMap = new Map<number, AutomationSettingsRecord>();
  const apiKeys: ApiKeyRecord[] = [];
  let nextKeyId = 1;

  const settingsRepo: AutomationSettingsRepository = {
    async getByAccount(accountId) {
      return settingsMap.get(accountId) ?? null;
    },
    async upsert(input) {
      const record: AutomationSettingsRecord = {
        accountId: input.accountId,
        intentConfidenceThreshold: input.intentConfidenceThreshold,
        handoverTimeoutSec: input.handoverTimeoutSec,
        languageDetection: input.languageDetection,
      };
      settingsMap.set(input.accountId, record);
      return record;
    },
  };

  const apiKeysRepo: ApiKeysRepository = {
    async listByAccount(accountId) {
      return apiKeys.filter((k) => k.accountId === accountId);
    },
    async create(input) {
      const record: ApiKeyRecord = {
        id: nextKeyId++,
        accountId: input.accountId,
        keyHash: input.keyHash,
        keyPrefix: input.keyPrefix,
        secretEnc: input.secretEnc,
        createdBy: input.createdBy,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      };
      apiKeys.push(record);
      return record;
    },
    async deleteByIdAndAccount(id, accountId) {
      const idx = apiKeys.findIndex((k) => k.id === id && k.accountId === accountId);
      if (idx < 0) return false;
      apiKeys.splice(idx, 1);
      return true;
    },
  };

  return { settingsRepo, apiKeysRepo, apiKeys };
}

let cachedKeyPair: Awaited<ReturnType<typeof generateKeyPair>> | null = null;
async function getTestKeyPair() {
  if (!cachedKeyPair) {
    cachedKeyPair = await generateKeyPair('RS256');
  }
  return cachedKeyPair;
}

async function setupS1App(options?: {
  workspaceRole?: 'admin' | 'supervisor' | 'agent' | null;
  dbOk?: boolean;
  redisOk?: boolean;
}) {
  const { publicKey, privateKey } = await getTestKeyPair();
  const jwk = await exportJWK(publicKey);
  jwk.kid = 's1-test-kid';
  const keyResolver = createLocalJWKSet({ keys: [jwk] });
  const secretsKey = resolveSecretsKey({ OMNI_SECRETS_KEY: 's1-test-key' });
  const repos = createInMemoryRepos();

  const workspaceRole = options?.workspaceRole === undefined ? 'admin' : options.workspaceRole;
  const fetcher: WorkspaceAccessFetcher = async (url) => {
    if (workspaceRole === null) {
      return { status: 404, json: async () => ({ error: 'not_found' }) };
    }
    const parsed = new URL(url);
    const sub = parsed.searchParams.get('sub');
    return {
      status: 200,
      json: async () => ({
        account_id: sub === 'sub-workspace-2' ? 2 : 1,
        user_id: 101,
        role: workspaceRole,
      }),
    };
  };

  const app = buildApp({
    config: {
      auth: { keyResolver },
      secretsKey,
    },
    workspaceFetcher: fetcher,
    settingsRepo: repos.settingsRepo,
    apiKeysRepo: repos.apiKeysRepo,
    healthChecks: {
      database: async () => options?.dbOk ?? true,
      redis: async () => options?.redisOk ?? true,
    },
  });

  const sign = async (overrides: Record<string, unknown> = {}) =>
    new SignJWT({
      sub: 'sub-workspace-1',
      azp: 'omni-web',
      email: 'admin@demo.local',
      email_verified: true,
      omni_roles: ['omni_admin'],
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 's1-test-kid' })
      .setIssuer('http://localhost:8088/auth/realms/fonex-omni')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);

  return { app, sign, repos, secretsKey };
}

describe('S1 routes: /health, /v1/settings, /v1/api-keys', () => {
  it('reports health check status for database and redis (200 ok, 503 degraded)', async () => {
    const okCtx = await setupS1App({ dbOk: true, redisOk: true });
    const okRes = await okCtx.app.inject({ method: 'GET', url: '/health' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({
      status: 'ok',
      service: 'omni-flows',
      checks: { database: 'ok', redis: 'ok' },
    });

    const badCtx = await setupS1App({ dbOk: false, redisOk: true });
    const badRes = await badCtx.app.inject({ method: 'GET', url: '/health' });
    expect(badRes.statusCode).toBe(503);
    expect(badRes.json()).toMatchObject({
      status: 'degraded',
      checks: { database: 'error', redis: 'ok' },
    });
  });

  it('enforces workspace header, workspace membership, and admin RBAC on /v1/settings', async () => {
    const { app, sign } = await setupS1App({ workspaceRole: 'admin' });
    const adminToken = await sign();

    // Missing workspace header -> 400
    const missingWs = await app.inject({
      method: 'GET',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(missingWs.statusCode).toBe(400);

    // Defaults returned before any PUT
    const defaultsRes = await app.inject({
      method: 'GET',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${adminToken}`, 'x-omni-workspace-id': '1' },
    });
    expect(defaultsRes.statusCode).toBe(200);
    expect(defaultsRes.json()).toEqual({
      account_id: 1,
      intent_confidence_threshold: 40,
      handover_timeout_sec: 0,
      language_detection: false,
    });

    // Validation error for threshold > 100
    const invalidRes = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${adminToken}`, 'x-omni-workspace-id': '1' },
      payload: {
        intent_confidence_threshold: 120,
        handover_timeout_sec: 60,
        language_detection: true,
      },
    });
    expect(invalidRes.statusCode).toBe(422);

    // Valid PUT persists and returns updated settings
    const putRes = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${adminToken}`, 'x-omni-workspace-id': '1' },
      payload: {
        intent_confidence_threshold: 75,
        handover_timeout_sec: 300,
        language_detection: true,
      },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toEqual({
      account_id: 1,
      intent_confidence_threshold: 75,
      handover_timeout_sec: 300,
      language_detection: true,
    });

    // Supervisor rejected (403)
    const supCtx = await setupS1App({ workspaceRole: 'supervisor' });
    const supToken = await supCtx.sign({ omni_roles: ['omni_supervisor'] });
    const supRes = await supCtx.app.inject({
      method: 'GET',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${supToken}`, 'x-omni-workspace-id': '1' },
    });
    expect(supRes.statusCode).toBe(403);

    // Non-member rejected (403)
    const deniedCtx = await setupS1App({ workspaceRole: null });
    const deniedToken = await deniedCtx.sign();
    const deniedRes = await deniedCtx.app.inject({
      method: 'GET',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${deniedToken}`, 'x-omni-workspace-id': '1' },
    });
    expect(deniedRes.statusCode).toBe(403);
  });

  it('creates API keys once, encrypts with SecretBox, hides secrets on list, and isolates tenants on delete', async () => {
    const { app, sign, repos, secretsKey } = await setupS1App({ workspaceRole: 'admin' });
    const token1 = await sign({ sub: 'sub-workspace-1' });
    const token2 = await sign({ sub: 'sub-workspace-2' });

    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/api-keys',
      headers: { authorization: `Bearer ${token1}`, 'x-omni-workspace-id': '1' },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json();
    expect(created.key).toMatch(/^fxk_/);
    expect(created.key_prefix).toBe(created.key.slice(0, 8));

    // Stored record has SHA-256 hash and SecretBox-encrypted copy
    expect(repos.apiKeys).toHaveLength(1);
    expect(repos.apiKeys[0].keyHash).toBe(
      createHash('sha256').update(created.key, 'utf8').digest('hex'),
    );
    expect(decryptString(repos.apiKeys[0].secretEnc, secretsKey)).toBe(created.key);

    // GET list never exposes raw key, key_hash, or secret_enc
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/api-keys',
      headers: { authorization: `Bearer ${token1}`, 'x-omni-workspace-id': '1' },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json();
    expect(listed.total).toBe(1);
    expect(listed.items[0].key_prefix).toBe(created.key_prefix);
    expect(listed.items[0].key).toBeUndefined();
    expect(listed.items[0].key_hash).toBeUndefined();
    expect(listed.items[0].secret_enc).toBeUndefined();

    // Another workspace cannot delete workspace 1's key
    const crossDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/api-keys/${created.id}`,
      headers: { authorization: `Bearer ${token2}`, 'x-omni-workspace-id': '2' },
    });
    expect(crossDelete.statusCode).toBe(404);

    // Owner workspace can delete its own key
    const ownDelete = await app.inject({
      method: 'DELETE',
      url: `/v1/api-keys/${created.id}`,
      headers: { authorization: `Bearer ${token1}`, 'x-omni-workspace-id': '1' },
    });
    expect(ownDelete.statusCode).toBe(204);

    // Invalid key id returns 400 (including hex/scientific notation)
    for (const bad of ['not-a-number', '0x1', '1e2']) {
      const badId = await app.inject({
        method: 'DELETE',
        url: `/v1/api-keys/${bad}`,
        headers: { authorization: `Bearer ${token1}`, 'x-omni-workspace-id': '1' },
      });
      expect(badId.statusCode).toBe(400);
    }
  });

  it('validates all /v1/settings fields including int32 upper bound', async () => {
    const { app, sign } = await setupS1App({ workspaceRole: 'admin' });
    const token = await sign();

    const badTimeout = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${token}`, 'x-omni-workspace-id': '1' },
      payload: {
        intent_confidence_threshold: 50,
        handover_timeout_sec: -1,
        language_detection: true,
      },
    });
    expect(badTimeout.statusCode).toBe(422);

    const overflowTimeout = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${token}`, 'x-omni-workspace-id': '1' },
      payload: {
        intent_confidence_threshold: 50,
        handover_timeout_sec: 2_147_483_648,
        language_detection: true,
      },
    });
    expect(overflowTimeout.statusCode).toBe(422);

    const badLang = await app.inject({
      method: 'PUT',
      url: '/v1/settings',
      headers: { authorization: `Bearer ${token}`, 'x-omni-workspace-id': '1' },
      payload: {
        intent_confidence_threshold: 50,
        handover_timeout_sec: 10,
        language_detection: 'yes',
      },
    });
    expect(badLang.statusCode).toBe(422);
  });
});

describe('GET /v1/api-keys paging', () => {
  it('pages like the other lists', async () => {
    const { app, sign } = await setupS1App();
    const headers = { authorization: `Bearer ${await sign()}`, 'x-omni-workspace-id': '1' };
    for (let i = 0; i < 3; i += 1) {
      await app.inject({ method: 'POST', url: '/v1/api-keys', headers });
    }
    const get = (query: string) => app.inject({ method: 'GET', url: `/v1/api-keys${query}`, headers });

    expect((await get('')).json()).toMatchObject({ total: 3, page: 1, per_page: 200 });
    const second = (await get('?page=2&per_page=2')).json();
    expect(second).toMatchObject({ total: 3, page: 2, per_page: 2 });
    expect(second.items).toHaveLength(1);
    expect((await get('?page=0')).statusCode).toBe(422);
  });
});
