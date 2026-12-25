import { describe, expect, it } from 'vitest';
import type { OmniRole } from '../src/auth.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const category = { id: '3', account_id: '1', name: 'Sales', flow_count: '2', created_at: NOW, updated_at: NOW };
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
    { key: 'greeting', type: 'text' },
  ],
  draft_translations: {},
  draft_revision: 4,
  live_version_id: null,
  last_run_at: null,
  created_at: NOW,
  updated_at: NOW,
};
const row = {
  id: '11',
  account_id: '1',
  flow_id: '7',
  table_key: 'offers',
  data: { title: 'A' },
  position: 0,
  active: true,
  starts_at: null,
  ends_at: null,
  updated_at: NOW,
};

/** Happy-path answers; `overrides` decides first. */
const answers =
  (overrides: Responder = () => undefined): Responder =>
  (query) => {
    const given = overrides(query);
    if (given) return given;
    const { sql } = query;
    if (sql.includes('count(*)')) return [{ total: '1' }];
    if (sql.includes('"omni_flows"."flow_table_rows"')) return [row];
    if (sql.includes('"omni_flows"."flow_triggers"'))
      return sql.startsWith('select') ? [{ id: '1', trigger_key: 'INTENT', trigger_value: 'buy', priority: 2 }] : [];
    if (/(from|into|update) "omni_flows"\."categories"/.test(sql)) return [category];
    if (sql.includes('"omni_flows"."flows"')) return [flow];
    return [];
  };

async function studio(overrides?: Responder) {
  const fake = createFakeDb(answers(overrides));
  const { app, headersFor } = await setupApp({ db: fake.db });
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
    role: OmniRole = 'admin',
  ) => app.inject({ method, url, headers: await headersFor(role, 1), payload });
  return { ...fake, call };
}

const none = (fragment: string): Responder => (q) => (q.sql.includes(fragment) ? [] : undefined);
const pgError = (fragment: string, code: string): Responder => (q) => {
  if (q.sql.includes(fragment)) throw Object.assign(new Error('raw database text'), { code });
  return undefined;
};

type Call = [Parameters<Awaited<ReturnType<typeof studio>>['call']>[0], string, object?];

const ADMIN_ONLY: Call[] = [
  ['POST', '/v1/categories', { name: 'New' }],
  ['PATCH', '/v1/categories/3', { name: 'New' }],
  ['DELETE', '/v1/categories/3'],
  ['GET', '/v1/categories/3/export'],
  ['POST', '/v1/flows', { name: 'F', category_id: 3, type: 'general', version_label: '1' }],
  ['PATCH', '/v1/flows/7', { name: 'F2' }],
  ['DELETE', '/v1/flows/7'],
  ['PUT', '/v1/flows/7/draft', { draft_revision: 4, draft_translations: {} }],
  ['PATCH', '/v1/flows/7/activation', { active: false }],
  ['GET', '/v1/flows/7/triggers'],
  ['PUT', '/v1/flows/7/triggers', { triggers: [] }],
  ['GET', '/v1/flows/7/export'],
  ['POST', '/v1/flows/import', {}],
  ['POST', '/v1/flows/import/bulk', {}],
];
const SUPERVISOR: Call[] = [
  ['GET', '/v1/categories'],
  ['GET', '/v1/flows'],
  ['GET', '/v1/flows/7'],
  ['GET', '/v1/flows/7/tables/offers/rows'],
  ['POST', '/v1/flows/7/tables/offers/rows', { data: { title: 'B' } }],
  ['PATCH', '/v1/flows/7/tables/offers/rows/11', { active: false }],
  ['DELETE', '/v1/flows/7/tables/offers/rows/11'],
];

describe('studio roles (design section 10)', () => {
  it.each(ADMIN_ONLY)('%s %s is admin only', async (method, url, body) => {
    const { call, log } = await studio();
    expect((await call(method, url, body, 'supervisor')).statusCode).toBe(403);
    expect(log).toEqual([]);
  });

  it.each(SUPERVISOR)('%s %s: supervisor yes, agent no, tenant scoped', async (method, url, body) => {
    const denied = await studio();
    expect((await denied.call(method, url, body, 'agent')).statusCode).toBe(403);
    expect(denied.log).toEqual([]);

    const allowed = await studio();
    const res = await allowed.call(method, url, body, 'supervisor');
    expect(res.statusCode, res.body).toBeLessThan(300);
    expectTenantScoped(allowed.log, 1);
  });

  it.each(ADMIN_ONLY.filter(([, url]) => !url.includes('import')))(
    '%s %s filters every statement by the workspace',
    async (method, url, body) => {
      const { call, log } = await studio();
      const res = await call(method, url, body);
      // Activation of a flow with no live version and the like still query first.
      expect(res.statusCode, res.body).toBeLessThan(500);
      expectTenantScoped(log, 1);
    },
  );

  it('registers no studio, settings or key route without its storage', async () => {
    const { app, headersFor } = await setupApp();
    for (const url of ['/v1/flows', '/v1/categories', '/v1/settings', '/v1/api-keys']) {
      const res = await app.inject({ method: 'GET', url, headers: await headersFor() });
      expect(res.statusCode, url).toBe(404);
    }
  });
});

describe('categories', () => {
  it('lists folders with their flow counts', async () => {
    const { call } = await studio();
    const res = await call('GET', '/v1/categories');
    expect(res.json()).toMatchObject({
      items: [{ id: 3, name: 'Sales', flow_count: 2 }],
      total: 1,
      page: 1,
    });
  });

  it('creates and renames with a trimmed name', async () => {
    const { call, log } = await studio();
    const created = await call('POST', '/v1/categories', { name: '  Support ' });
    expect(created.statusCode).toBe(201);
    expect(log[0].params).toContain('Support');
    expect((await call('PATCH', '/v1/categories/3', { name: 'Help' })).statusCode).toBe(200);
  });

  it.each([
    [{}],
    [{ name: '   ' }],
    [{ name: 5 }],
    [{ name: 'x', account_id: 2 }],
    [{ name: 'a\u0000b' }],
  ])('refuses the body %j', async (body) => {
    const { call, log } = await studio();
    expect((await call('POST', '/v1/categories', body)).statusCode).toBe(422);
    expect(log).toEqual([]);
  });

  it('answers 409 for a taken name and for deleting a folder that is not empty', async () => {
    const taken = await studio(pgError('insert into', '23505'));
    const clash = await taken.call('POST', '/v1/categories', { name: 'Sales' });
    expect(clash.statusCode).toBe(409);
    expect(clash.body).not.toContain('raw database text');

    const full = await studio(pgError('delete from', '23503'));
    const res = await full.call('DELETE', '/v1/categories/3');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('Only an empty category can be deleted');
  });

  it('answers 404 for another workspace’s folder and 400 for a bad id', async () => {
    const { call } = await studio(none('"omni_flows"."categories"'));
    expect((await call('PATCH', '/v1/categories/3', { name: 'x' })).statusCode).toBe(404);
    expect((await call('DELETE', '/v1/categories/3')).statusCode).toBe(404);
    expect((await call('GET', '/v1/categories/3/export')).statusCode).toBe(404);
    expect((await call('DELETE', '/v1/categories/0x1')).statusCode).toBe(400);
  });
});

describe('flows', () => {
  it('lists without draft bodies, with filters, escaped search and paging', async () => {
    const { call, log } = await studio();
    const res = await call(
      'GET',
      '/v1/flows?status=inactive&category_id=3&type=web_chat&q=50%25_&page=2&per_page=500',
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 1, page: 2, per_page: 200 });
    expect(res.json().items[0]).toMatchObject({ id: 7, category_id: 3, category_name: 'Sales' });
    const select = log.find((q) => !q.sql.includes('count(*)'))!;
    expect(select.sql).not.toContain('draft_configurations');
    expect(select.params).toEqual(expect.arrayContaining([false, '3', 'web_chat', '%50\\%\\_%', 200]));
  });

  it.each(['status=x', 'type=voice', 'page=0', 'category_id=abc', 'unknown=1'])(
    'refuses the query %s',
    async (query) => {
      const { call } = await studio();
      expect((await call('GET', `/v1/flows?${query}`)).statusCode).toBe(422);
    },
  );

  it('refuses a null character in the query before it reaches Postgres', async () => {
    const { call, log } = await studio();
    expect((await call('GET', '/v1/flows?q=a%00')).statusCode).toBe(422);
    expect(log).toEqual([]);
  });

  it('returns the whole draft for one flow, and 404 when it is not in the workspace', async () => {
    const { call } = await studio();
    expect((await call('GET', '/v1/flows/7')).json()).toMatchObject({
      id: 7,
      draft_revision: 4,
      draft: { steps: [], edges: [] },
      live_version_id: null,
    });
    const other = await studio(none('"omni_flows"."flows"'));
    expect((await other.call('GET', '/v1/flows/7')).statusCode).toBe(404);
  });

  it('creates a flow only inside one of the workspace’s own folders', async () => {
    const body = { name: 'F', category_id: 3, type: 'general', version_label: '1.0' };
    const ok = await studio();
    const res = await ok.call('POST', '/v1/flows', body);
    expect(res.statusCode, res.body).toBe(201);

    const foreign = await studio(none('"omni_flows"."categories"'));
    const refused = await foreign.call('POST', '/v1/flows', body);
    expect(refused.statusCode).toBe(422);
    expect(foreign.log.some((q) => q.sql.startsWith('insert'))).toBe(false);

    const taken = await studio(pgError('insert into', '23505'));
    const clash = await taken.call('POST', '/v1/flows', body);
    expect(clash.statusCode).toBe(409);
    expect(clash.json().message).toBe('Please enter a different descriptive name');
  });

  it.each([
    [{ name: 'F', type: 'general', version_label: '1' }],
    [{ name: 'F', category_id: '3', type: 'general', version_label: '1' }],
    [{ name: 'F', category_id: 3, type: 'voice', version_label: '1' }],
    [{ name: 'F', category_id: 3, type: 'general' }],
  ])('refuses to create from %j', async (body) => {
    const { call } = await studio();
    expect((await call('POST', '/v1/flows', body)).statusCode).toBe(422);
  });

  it('renames and moves, but takes neither activation nor draft through PATCH', async () => {
    const { call, log } = await studio();
    expect((await call('PATCH', '/v1/flows/7', { name: 'F2', category_id: 3 })).statusCode).toBe(200);
    log.length = 0;
    for (const body of [{ active: true }, { draft_configurations: {} }, {}]) {
      expect((await call('PATCH', '/v1/flows/7', body)).statusCode).toBe(422);
    }
    expect(log).toEqual([]);
    const gone = await studio(none('update "omni_flows"."flows"'));
    expect((await gone.call('PATCH', '/v1/flows/7', { name: 'x' })).statusCode).toBe(404);
  });

  it('does not delete while runs wait, and says to deactivate', async () => {
    const free = await studio();
    expect((await free.call('DELETE', '/v1/flows/7')).statusCode).toBe(204);
    expect(free.log[0].sql).toContain('not exists');

    const busy = await studio(none('delete from'));
    const res = await busy.call('DELETE', '/v1/flows/7');
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('Deactivate');

    const missing = await studio(none('"omni_flows"."flows"'));
    expect((await missing.call('DELETE', '/v1/flows/7')).statusCode).toBe(404);
  });
});

describe('draft save', () => {
  const draft = {
    steps: [{ id: 's1', type: 'start' }],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  };

  it('bumps the revision it was given and stores arrays as JSON text', async () => {
    const { call, log } = await studio();
    const res = await call('PUT', '/v1/flows/7/draft', {
      draft_revision: 4,
      draft,
      draft_configurations: { greeting: 'hi' },
      draft_configuration_schema: flow.draft_configuration_schema,
      draft_translations: { ar: { hello: 'أهلا' } },
    });
    expect(res.statusCode, res.body).toBe(200);
    const update = log.find((q) => q.sql.startsWith('update'))!;
    expect(update.sql).toContain('"draft_revision" = "draft_revision" + ');
    expect(update.params).toContain(4);
    expect(update.params).toContain(JSON.stringify(flow.draft_configuration_schema));
  });

  it('answers 409 to a stale revision and 404 to an unknown flow', async () => {
    const stale = await studio(none('update "omni_flows"."flows"'));
    const res = await stale.call('PUT', '/v1/flows/7/draft', { draft_revision: 1, draft });
    expect(res.statusCode).toBe(409);
    const missing = await studio(none('"omni_flows"."flows"'));
    expect(
      (await missing.call('PUT', '/v1/flows/7/draft', { draft_revision: 1, draft })).statusCode,
    ).toBe(404);
  });

  const table = (columns: number) => ({
    key: 't',
    type: 'table',
    columns: Array.from({ length: columns }, (_, i) => ({ name: `c${i}`, key: `c${i}`, type: 'text' })),
  });

  it.each([
    ['no revision', { draft }],
    ['nothing to save', { draft_revision: 4 }],
    ['unknown node type', { draft_revision: 4, draft: { steps: [{ id: 'a', type: 'rm' }], edges: [] } }],
    ['duplicate step id', { draft_revision: 4, draft: { steps: [draft.steps[0], draft.steps[0]], edges: [] } }],
    ['edge to nowhere', { draft_revision: 4, draft: { steps: draft.steps, edges: [{ id: 'e', source: 's1', target: 'zz' }] } }],
    ['six columns', { draft_revision: 4, draft_configuration_schema: [table(6)] }],
    ['table without columns', { draft_revision: 4, draft_configuration_schema: [table(0)] }],
    ['duplicate key', { draft_revision: 4, draft_configuration_schema: [table(1), table(1)] }],
    ['a secret flag (no encrypted type yet, Q8-17)', { draft_revision: 4, draft_configuration_schema: [{ key: 'k', type: 'text', secret: true }] }],
    ['more edges than the limit', { draft_revision: 4, draft: { steps: draft.steps, edges: Array.from({ length: 10_001 }, () => ({ source: 's1', target: 's1' })) } }],
    ['translation not text', { draft_revision: 4, draft_translations: { en: { a: 1 } } }],
  ])('refuses %s', async (_name, body) => {
    const { call, log } = await studio();
    const res = await call('PUT', '/v1/flows/7/draft', body);
    expect(res.statusCode, res.body).toBe(422);
    expect(log).toEqual([]);
  });

  it('refuses prototype keys', async () => {
    const { call, log } = await studio();
    const res = await call(
      'PUT',
      '/v1/flows/7/draft',
      JSON.parse('{"draft_revision":4,"draft_configurations":{"constructor":{"a":1}}}') as object,
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(log).toEqual([]);
  });
});

describe('activation', () => {
  it('needs a live version to switch on, never to switch off', async () => {
    const draftOnly = await studio(none('update "omni_flows"."flows"'));
    const res = await draftOnly.call('PATCH', '/v1/flows/7/activation', { active: true });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('no published version');
    expect(draftOnly.log[0].sql).toContain('"live_version_id" is not null');

    const off = await studio();
    expect((await off.call('PATCH', '/v1/flows/7/activation', { active: false })).statusCode).toBe(200);
    expect(off.log[0].sql).not.toContain('"live_version_id" is not null');
    expect((await off.call('PATCH', '/v1/flows/7/activation', {})).statusCode).toBe(422);
  });
});

describe('triggers', () => {
  it('replaces the whole set', async () => {
    const { call, log } = await studio();
    const res = await call('PUT', '/v1/flows/7/triggers', {
      triggers: [
        { trigger_key: 'SYSTEM_EVENT', trigger_value: 'conversation_resolved', priority: 1 },
        { trigger_key: 'NEW_MESSAGE', trigger_value: '' },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ items: [{ trigger_key: 'INTENT', priority: 2 }], total: 1 });
    expect(log.map((q) => q.sql.split(' ')[0])).toEqual(['select', 'delete', 'insert', 'update', 'select']);
    expectTenantScoped(log, 1);
  });

  it.each([
    [{ trigger_key: 'welcome', trigger_value: '' }],
    [{ trigger_key: 'SYSTEM_EVENT', trigger_value: 'nope' }],
    [{ trigger_key: 'INTENT', trigger_value: ' ' }],
    [{ trigger_key: 'REMINDER_EXPIRATION' }],
  ])('refuses %j', async (trigger) => {
    const { call, log } = await studio();
    expect((await call('PUT', '/v1/flows/7/triggers', { triggers: [trigger] })).statusCode).toBe(422);
    expect(log).toEqual([]);
  });

  it('refuses duplicates and a flow outside the workspace', async () => {
    const dup = await studio();
    const twice = { trigger_key: 'INTENT', trigger_value: 'buy' };
    expect((await dup.call('PUT', '/v1/flows/7/triggers', { triggers: [twice, twice] })).statusCode).toBe(422);
    const gone = await studio(none('"omni_flows"."flows"'));
    expect((await gone.call('PUT', '/v1/flows/7/triggers', { triggers: [] })).statusCode).toBe(404);
    expect(gone.log.some((q) => q.sql.startsWith('delete'))).toBe(false);
    expect((await gone.call('GET', '/v1/flows/7/triggers')).statusCode).toBe(404);
  });
});

describe('table rows', () => {
  it('writes rows only for the table’s own columns', async () => {
    const { call, log } = await studio();
    const ok = await call(
      'POST',
      '/v1/flows/7/tables/offers/rows',
      { data: { title: 'B' }, starts_at: '2027-01-01T00:00:00Z', ends_at: '2027-02-01T00:00:00Z' },
      'supervisor',
    );
    expect(ok.statusCode, ok.body).toBe(201);
    expect(log.at(-1)!.params).toContain(101); // updated_by

    for (const body of [
      {},
      { data: { nope: 'x' } },
      { data: { title: 'x' }, starts_at: 'tomorrow' },
      { data: { title: 'x' }, starts_at: '2027-02-01T00:00:00Z', ends_at: '2027-01-01T00:00:00Z' },
    ]) {
      expect((await call('POST', '/v1/flows/7/tables/offers/rows', body)).statusCode).toBe(422);
    }
    expect((await call('PATCH', '/v1/flows/7/tables/offers/rows/11', { data: { nope: 1 } })).statusCode).toBe(422);
    expect((await call('PATCH', '/v1/flows/7/tables/offers/rows/11', {})).statusCode).toBe(422);
  });

  it('answers 404 for a key that is not a table, a missing row or a foreign flow', async () => {
    const { call } = await studio();
    for (const key of ['greeting', 'nothing']) {
      expect((await call('GET', `/v1/flows/7/tables/${key}/rows`)).statusCode).toBe(404);
    }
    const noRow = await studio(none('"omni_flows"."flow_table_rows"'));
    expect((await noRow.call('PATCH', '/v1/flows/7/tables/offers/rows/11', { active: true })).statusCode).toBe(404);
    expect((await noRow.call('DELETE', '/v1/flows/7/tables/offers/rows/11')).statusCode).toBe(404);
    const foreign = await studio(none('"omni_flows"."flows"'));
    expect((await foreign.call('GET', '/v1/flows/7/tables/offers/rows')).statusCode).toBe(404);
  });

  it('pages rows in position order', async () => {
    const { call, log } = await studio();
    const res = await call('GET', '/v1/flows/7/tables/offers/rows?page=3&per_page=10');
    expect(res.json()).toMatchObject({ items: [{ id: 11, data: { title: 'A' } }], total: 1, page: 3 });
    expect(log.at(-1)!.sql).toContain('order by "position", "id"');
    expect(log.at(-1)!.params).toContain(20);
  });
});

describe('review findings', () => {
  const big = (bytes: number) => ({
    draft_revision: 4,
    draft: { steps: [{ id: 's', type: 'text', data: { text: 'x'.repeat(bytes) } }], edges: [] },
  });

  it('saves a draft as large as an import may be, and no larger', async () => {
    const { call } = await studio();
    expect((await call('PUT', '/v1/flows/7/draft', big(3 * 1024 * 1024))).statusCode).toBe(200);
    expect((await call('PUT', '/v1/flows/7/draft', big(6 * 1024 * 1024))).statusCode).toBe(413);
  });

  it('locks the flow row before replacing its triggers', async () => {
    const { call, log } = await studio();
    await call('PUT', '/v1/flows/7/triggers', { triggers: [{ trigger_key: 'NEW_MESSAGE' }] });
    expect(log[0].sql).toMatch(/from "omni_flows"\."flows" where "account_id" = \$1 .* for update$/);
    expect(log[1].sql).toMatch(/^delete from "omni_flows"\."flow_triggers"/);
  });

  it.each([
    ['a value', { name: 'a\ud800' }],
    ['a key', { name: 'a', ['k\udc00']: 1 }],
  ])('refuses a lone surrogate in %s with 422 before any query', async (_what, body) => {
    const { call, log } = await studio();
    const res = await call('POST', '/v1/categories', body);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain(_what === 'a key' ? 'property' : 'characters');
    expect(log).toEqual([]);
  });

  it('accepts a paired surrogate', async () => {
    const { call } = await studio();
    expect((await call('POST', '/v1/categories', { name: 'Sales \u{1F600}' })).statusCode).toBe(201);
  });

  it('masks secret headers for supervisors, not for the admin who edits them', async () => {
    const secretive = {
      ...flow,
      draft: { steps: [{ id: 'a', type: 'api', data: { headers: { Authorization: 'Bearer SEEN' } } }], edges: [] },
      draft_configurations: { rows: [{ key: '1', name: 'cookie', value: 'SEEN-TOO' }] },
    };
    const { call } = await studio((q) => (q.sql.includes('"omni_flows"."flows"') ? [secretive] : undefined));
    const supervisor = await call('GET', '/v1/flows/7', undefined, 'supervisor');
    expect(supervisor.statusCode).toBe(200);
    expect(supervisor.body).not.toContain('SEEN');
    expect(supervisor.json().draft.steps[0].data.headers.Authorization).toBe('••••');
    expect((await call('GET', '/v1/flows/7')).body).toContain('Bearer SEEN');
  });
});

describe('a table that has rows', () => {
  const column = { name: 'Title', key: 'title', type: 'text' };
  const offers = { key: 'offers', type: 'table', columns: [column] };
  const save = (...entries: object[]) => ({ draft_revision: 4, draft_configuration_schema: entries });

  it.each([
    ['removing the table', [{ key: 'greeting', type: 'text' }]],
    ['changing its key', [{ ...offers, key: 'deals' }]],
    ['turning it into another type', [{ key: 'offers', type: 'text' }]],
    ['changing a column key', [{ ...offers, columns: [{ ...column, key: 'headline' }] }]],
    ['changing a column type', [{ ...offers, columns: [{ ...column, type: 'integer' }] }]],
  ])('refuses %s', async (_what, entries) => {
    const { call, log } = await studio();
    const res = await call('PUT', '/v1/flows/7/draft', save(...entries));
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error).toBe('table_has_rows');
    expect(res.json().message).toContain('"offers"');
    expect(log[0].sql).toMatch(/for update$/);
    expect(log.some((q) => q.sql.startsWith('update'))).toBe(false);
    expectTenantScoped(log, 1);
  });

  it.each([
    ['renaming a column', [{ ...offers, columns: [{ ...column, name: 'Headline' }] }]],
    ['adding a column', [{ ...offers, columns: [column, { name: 'Price', key: 'price', type: 'number' }] }]],
  ])('allows %s', async (_what, entries) => {
    const { call, log } = await studio();
    expect((await call('PUT', '/v1/flows/7/draft', save(...entries))).statusCode).toBe(200);
    expectTenantScoped(log, 1);
  });

  it('allows any change while the table is empty', async () => {
    const { call } = await studio(none('"omni_flows"."flow_table_rows"'));
    expect((await call('PUT', '/v1/flows/7/draft', save())).statusCode).toBe(200);
  });

  it('answers a stale save as stale, not as a table clash', async () => {
    // The real update matches no row at a stale revision.
    const { call } = await studio(none('update "omni_flows"."flows"'));
    const res = await call('PUT', '/v1/flows/7/draft', { ...save(), draft_revision: 3 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('conflict');
  });

  it.each([
    ['POST', '/v1/flows/7/tables/offers/rows', { data: { title: 'B' } }],
    ['PATCH', '/v1/flows/7/tables/offers/rows/11', { active: false }],
  ] as const)('%s of a row holds the schema still', async (method, url, body) => {
    const { call, log } = await studio();
    await call(method, url, body);
    expect(log[0].sql).toMatch(/"draft_configuration_schema" from .* for share$/);
  });
});

describe('trigger revision', () => {
  const triggers = [{ trigger_key: 'NEW_MESSAGE' }];
  const answer: Responder = (q) =>
    q.sql.startsWith('update "omni_flows"."flows"') ? [{ draft_revision: 5 }] : undefined;

  it('is returned by GET and bumped by PUT', async () => {
    const { call, log } = await studio(answer);
    expect((await call('GET', '/v1/flows/7/triggers')).json().draft_revision).toBe(4);
    log.length = 0;
    for (const body of [{ triggers }, { triggers, draft_revision: 4 }]) {
      const res = await call('PUT', '/v1/flows/7/triggers', body);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().draft_revision).toBe(5);
    }
    expect(log.some((q) => q.sql.includes('"draft_revision" = "draft_revision" + '))).toBe(true);
    expectTenantScoped(log.filter((q) => !q.sql.startsWith('insert')), 1);
  });

  it('refuses a stale save before deleting anything', async () => {
    const { call, log } = await studio(answer);
    const res = await call('PUT', '/v1/flows/7/triggers', { triggers, draft_revision: 3 });
    expect(res.statusCode).toBe(409);
    expect(log).toHaveLength(1);
  });
});
