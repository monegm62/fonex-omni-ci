/** Design item 36: every admin change to the studio reaches omni-core's audit log. */
import { decodeJwt } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { deliverAudit, type AuditEntry, type AuditFetcher } from '../src/audit.js';
import { resolveAppConfig } from '../src/config.js';
import type { ApiKeysRepository, AutomationSettingsRepository } from '../src/db/repositories.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, type Responder } from './helpers/fake-db.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const flow = {
  id: '7',
  account_id: '1',
  category_id: '3',
  category_name: 'Sales',
  name: 'Welcome',
  description: '',
  type: 'web_chat',
  version_label: '1.0',
  active: false,
  source: 'studio',
  draft: { steps: [], edges: [] },
  draft_configurations: {},
  draft_configuration_schema: [
    { key: 'offers', type: 'table', columns: [{ name: 'Title', key: 'title', type: 'text' }] },
  ],
  draft_translations: {},
  draft_revision: 4,
  live_version_id: null,
  created_at: NOW,
  updated_at: NOW,
};

const answers: Responder = ({ sql }) => {
  if (sql.includes('count(*)')) return [{ total: '1' }];
  if (sql.includes('max(')) return [{ last: 0 }];
  if (sql.includes('"omni_flows"."flow_versions"'))
    return [{ id: '31', number: 1, version_label: '1.0', published_at: NOW, graph: {}, configuration_schema: flow.draft_configuration_schema, configurations: {}, translations: {} }];
  if (sql.includes('"omni_flows"."flow_table_rows"'))
    return [{ id: '11', table_key: 'offers', data: {}, position: 0, active: true, updated_at: NOW }];
  if (sql.includes('"omni_flows"."flow_triggers"')) return [];
  if (/(from|into|update) "omni_flows"\."categories"/.test(sql))
    return [{ id: '3', name: 'Sales', flow_count: '1', created_at: NOW, updated_at: NOW }];
  if (sql.includes('"omni_flows"."flows"')) return [flow];
  return [];
};

const settingsRepo: AutomationSettingsRepository = {
  getByAccount: async () => null,
  upsert: async (input) => ({ ...input, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }),
};
const apiKeysRepo: ApiKeysRepository = {
  listByAccount: async () => [],
  create: async (input) => ({ ...input, id: 5, createdAt: NOW.toISOString(), lastUsedAt: null }),
  deleteByIdAndAccount: async (id) => id === 5,
};

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function studio(options: Parameters<typeof setupApp>[0] = {}, respond: Responder = answers) {
  const fake = createFakeDb(respond);
  const { app, headersFor, audited } = await setupApp({
    db: fake.db,
    settingsRepo,
    apiKeysRepo,
    ...options,
  });
  const call = async (method: Method, url: string, payload?: object) =>
    app.inject({ method, url, headers: await headersFor('admin', 1), payload });
  return { call, audited };
}

const file = {
  name: 'Imported',
  type: 'general',
  category: 'Sales',
  draft: { steps: [{ id: 's', type: 'start', data: { secret: 'DRAFT-CONTENT' } }], edges: [] },
};
const ROWS = '/v1/flows/7/tables/offers/rows';

const CHANGES: Array<[Method, string, object | undefined, string, string, string | null]> = [
  ['POST', '/v1/categories', { name: 'Sales' }, 'flows.category.created', 'flows.category', '3'],
  ['PATCH', '/v1/categories/3', { name: 'Sales' }, 'flows.category.updated', 'flows.category', '3'],
  ['DELETE', '/v1/categories/3', undefined, 'flows.category.deleted', 'flows.category', '3'],
  ['GET', '/v1/categories/3/export', undefined, 'flows.category.exported', 'flows.category', '3'],
  ['POST', '/v1/flows', { name: 'F', category_id: 3, type: 'general', version_label: '1' }, 'flows.flow.created', 'flows.flow', '7'],
  ['PATCH', '/v1/flows/7', { name: 'F2' }, 'flows.flow.updated', 'flows.flow', '7'],
  ['DELETE', '/v1/flows/7', undefined, 'flows.flow.deleted', 'flows.flow', '7'],
  ['PUT', '/v1/flows/7/draft', { draft_revision: 4, draft: file.draft }, 'flows.flow.draft_saved', 'flows.flow', '7'],
  ['POST', '/v1/flows/7/versions/1/restore', { draft_revision: 4 }, 'flows.flow.version_restored', 'flows.flow', '7'],
  ['PATCH', '/v1/flows/7/activation', { active: true }, 'flows.flow.activated', 'flows.flow', '7'],
  ['PATCH', '/v1/flows/7/activation', { active: false }, 'flows.flow.deactivated', 'flows.flow', '7'],
  ['PUT', '/v1/flows/7/triggers', { triggers: [{ trigger_key: 'NEW_MESSAGE' }] }, 'flows.flow.triggers_updated', 'flows.flow', '7'],
  ['GET', '/v1/flows/7/export', undefined, 'flows.flow.exported', 'flows.flow', '7'],
  ['POST', '/v1/flows/import', { format: 'fonex-flow', format_version: 1, flow: file }, 'flows.flow.imported', 'flows.flow', '7'],
  ['POST', '/v1/flows/import/bulk', { format: 'fonex-flows', format_version: 1, flows: [file, { ...file, name: 'Other' }] }, 'flows.flow.imported', 'flows.flow', null],
  ['POST', ROWS, { data: { title: 'ROW-DATA' } }, 'flows.table_row.created', 'flows.table_row', '11'],
  ['PATCH', `${ROWS}/11`, { data: { title: 'ROW-DATA' } }, 'flows.table_row.updated', 'flows.table_row', '11'],
  ['DELETE', `${ROWS}/11`, undefined, 'flows.table_row.deleted', 'flows.table_row', '11'],
  ['PUT', '/v1/settings', { intent_confidence_threshold: 50, handover_timeout_sec: 60, language_detection: true }, 'flows.settings.updated', 'flows.settings', null],
  ['POST', '/v1/api-keys', undefined, 'flows.api_key.created', 'flows.api_key', '5'],
  ['DELETE', '/v1/api-keys/5', undefined, 'flows.api_key.deleted', 'flows.api_key', '5'],
];

describe('admin audit log', () => {
  it.each(CHANGES)('%s %s records exactly one %#', async (method, url, body, action, type, id) => {
    const { call, audited } = await studio();
    const res = await call(method, url, body);
    expect(res.statusCode, res.body).toBeLessThan(300);

    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      account_id: 1,
      actor_user_id: 101,
      action,
      target_type: type,
      target_id: id,
    });
    // Ids, names and counts only.
    for (const value of Object.values(audited[0].metadata)) {
      expect(['string', 'number']).toContain(typeof value);
    }
    expect(JSON.stringify(audited[0])).not.toMatch(/DRAFT-CONTENT|ROW-DATA|fxk_|"secret"/);
  });

  it('records nothing for reads and for changes that did not happen', async () => {
    const { call, audited } = await studio();
    for (const url of ['/v1/categories', '/v1/flows', '/v1/flows/7', ROWS, '/v1/settings']) {
      await call('GET', url);
    }
    await call('POST', '/v1/categories', { name: ' ' });
    await call('DELETE', '/v1/api-keys/6');
    const gone = await studio({}, () => []);
    await gone.call('DELETE', '/v1/flows/7');
    await gone.call('PUT', '/v1/flows/7/draft', { draft_revision: 4, draft_translations: {} });
    expect([...audited, ...gone.audited]).toEqual([]);
  });

  it('sends a token signed for omni-core and the caller workspace', async () => {
    const fetcher = vi.fn<AuditFetcher>(async () => ({ status: 201 }));
    const { call } = await studio({ audit: { fetcher } });
    await call('POST', '/v1/api-keys');

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toMatch(/\/api\/omni\/internal\/v1\/audit-logs$/);
    expect(init.method).toBe('POST');
    expect(decodeJwt(init.headers.Authorization.slice(7))).toMatchObject({
      iss: 'omni-flows',
      aud: 'omni-core',
      account_id: 1,
    });
  });
});

describe('admin audit log when omni-core is unavailable', () => {
  const down: AuditFetcher = async () => {
    throw new Error('connect ECONNREFUSED');
  };

  async function change(fetcher: AuditFetcher, retry?: (entry: AuditEntry) => Promise<unknown>) {
    const lines: string[] = [];
    const logStream = { write: (line: string) => void lines.push(line) };
    const { call } = await studio({ audit: { fetcher, retry }, logStream });
    const res = await call('POST', '/v1/categories', { name: 'PRIVATE-NAME' });
    await new Promise((resolve) => setImmediate(resolve));
    return { res, log: lines.join('') };
  }

  it.each([
    ['unreachable', down],
    ['answering 500', (async () => ({ status: 500 })) as AuditFetcher],
  ])('keeps the change, logs and queues a retry when the core is %s', async (_name, fetcher) => {
    const retry = vi.fn(async () => undefined);
    const { res, log } = await change(fetcher, retry);

    expect(res.statusCode).toBe(201);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(retry.mock.calls[0]).toMatchObject([
      { action: 'flows.category.created', metadata: { occurred_at: expect.any(String) } },
    ]);
    expect(log).toContain('audit entry not delivered');
    expect(log).not.toContain('PRIVATE-NAME');
  });

  it('does not retry an entry omni-core refuses as invalid', async () => {
    const retry = vi.fn(async () => undefined);
    const { res, log } = await change(async () => ({ status: 422 }), retry);
    expect(res.statusCode).toBe(201);
    expect(retry).not.toHaveBeenCalled();
    expect(log).toContain('audit entry rejected');
  });

  it('answers without waiting for a queue that hangs, and logs one that fails', async () => {
    const hung = await change(down, () => new Promise(() => {}));
    expect(hung.res.statusCode).toBe(201);

    const broken = await change(down, async () => {
      throw new Error('redis down');
    });
    expect(broken.res.statusCode).toBe(201);
    expect(broken.log).toContain('audit entry lost');
  });

  it('keeps the change with no retry queue', async () => {
    const { res, log } = await change(down);
    expect(res.statusCode).toBe(201);
    expect(log).toContain('audit entry lost');
  });

  it('delivery job: done when sent or refused for good, thrown (retried) otherwise', async () => {
    const config = resolveAppConfig();
    const entry: AuditEntry = {
      account_id: 1,
      actor_user_id: 101,
      action: 'flows.api_key.created',
      target_type: 'flows.api_key',
      target_id: '5',
      metadata: {},
    };
    const answering = (status: number) => async () => ({ status });
    await expect(deliverAudit(config, entry, answering(201))).resolves.toBeUndefined();
    await expect(deliverAudit(config, entry, answering(422))).resolves.toBeUndefined();
    await expect(deliverAudit(config, entry, answering(500))).rejects.toThrow('omni-core');
    await expect(deliverAudit(config, entry, down)).rejects.toThrow('omni-core');
  });
});

describe('the response of a change', () => {
  const triggers = [{ trigger_key: 'NEW_MESSAGE' }];

  it.each([
    ['POST', '/v1/flows', { name: 'F', category_id: 3, type: 'general', version_label: '1' }],
    ['PATCH', '/v1/flows/7', { name: 'F2' }],
    ['PUT', '/v1/flows/7/draft', { draft_revision: 4, draft_translations: {} }],
    ['PATCH', '/v1/flows/7/activation', { active: false }],
    ['PUT', '/v1/flows/7/triggers', { triggers, draft_revision: 4 }],
  ] as Array<[Method, string, object]>)(
    "%s %s never carries another writer's later revision",
    async (method, url, body) => {
      let revision = 4;
      const fake = createFakeDb((q) => {
        if (q.sql.startsWith('update "omni_flows"."flows"')) return [{ id: '7', draft_revision: revision }];
        if (q.sql.startsWith('select') && q.sql.includes('"omni_flows"."flows"')) {
          return [{ ...flow, draft_revision: revision }];
        }
        return answers(q);
      });
      // Someone else saves while we wait for omni-core.
      const { app, headersFor } = await setupApp({
        db: fake.db,
        audit: {
          fetcher: async () => {
            revision = 99;
            return { status: 201 };
          },
        },
      });
      const res = await app.inject({ method, url, headers: await headersFor(), payload: body });

      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(res.json().draft_revision).toBe(4);
      // And what it carries is read under the lock of the write, not after it.
      const lastWrite = fake.log.map((q) => /^(insert|update|delete)/.test(q.sql)).lastIndexOf(true);
      const after = fake.log.slice(lastWrite + 1);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((q) => q.inTransaction)).toBe(true);
    },
  );
});

describe('bulk import entry', () => {
  it('lists whole flow ids only, however many there are', async () => {
    let next = 100_000_000_000;
    const { call, audited } = await studio({}, (q) => {
      if (q.sql.startsWith('insert into "omni_flows"."flows"')) return [{ id: String(next++) }];
      if (q.sql.includes('"f"."id" = ')) return [{ ...flow, id: String(q.params.at(-1)) }];
      return answers(q);
    });
    const flows = Array.from({ length: 30 }, (_, i) => ({ ...file, name: `F${i}` }));
    const res = await call('POST', '/v1/flows/import/bulk', { format: 'fonex-flows', format_version: 1, flows });
    expect(res.statusCode, res.body).toBe(201);

    const listed = String(audited[0].metadata.flow_ids);
    expect(listed.length).toBeLessThanOrEqual(200);
    for (const id of listed.split(',')) expect(id).toMatch(/^1000000000\d\d$/);
  });
});

describe('delivery job that omni-core refuses', () => {
  it('is logged by ids only', async () => {
    const log = vi.fn();
    const entry: AuditEntry = {
      account_id: 1,
      actor_user_id: 101,
      action: 'flows.flow.created',
      target_type: 'flows.flow',
      target_id: '7',
      metadata: { name: 'PRIVATE-NAME' },
    };
    await deliverAudit(resolveAppConfig(), entry, async () => ({ status: 422 }), log);
    expect(log).toHaveBeenCalledWith(
      'audit entry rejected by omni-core: flows.flow.created account=1 actor=101 target=7',
    );
  });
});
