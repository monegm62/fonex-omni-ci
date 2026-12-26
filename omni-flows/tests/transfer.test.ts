import { describe, expect, it } from 'vitest';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';

const NOW = new Date('2026-12-22T10:00:00Z');

const flow = {
  id: '7',
  account_id: '1',
  category_id: '3',
  category_name: 'Sales',
  name: 'Welcome',
  description: 'd',
  type: 'whatsapp',
  version_label: '2.0',
  active: true,
  source: 'studio',
  draft: {
    steps: [
      { id: 'a', type: 'start' },
      {
        id: 'b',
        type: 'api',
        data: {
          url: 'https://api.example.com',
          headers: { Authorization: 'Bearer TOPSECRET', 'X-API-Key': 'KEY-SECRET', Accept: 'json' },
          rows: [
            { key: 'cookie', value: 'COOKIE-SECRET' },
            { key: '1', name: 'Authorization', value: 'Bearer NAMED-SECRET' },
            { key: 'x-api-key', name: 'partner', value: 'KEYED-SECRET' },
            { key: 'X-Auth-Token', value: 'TOKEN-SECRET' },
            { key: 'client_secret', value: 'CLIENT-SECRET' },
          ],
        },
      },
      {
        id: 'g',
        type: 'grouped',
        steps: [{ id: 'inner', type: 'text' }],
        edges: [],
      },
    ],
    edges: [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: 'b', target: 'g', sourceHandle: 'out' },
    ],
  },
  draft_configurations: { request: { Authorization: 'CONFIG-SECRET' }, greeting: 'hi' },
  draft_configuration_schema: [
    { key: 'request', type: 'object' },
    { key: 'greeting', type: 'text' },
  ],
  draft_translations: { en: { hello: 'Hello' } },
  draft_revision: 9,
  live_version_id: '5',
  last_run_at: NOW,
  created_at: NOW,
  updated_at: NOW,
};

const answers =
  (overrides: Responder = () => undefined): Responder =>
  (q) => {
    const given = overrides(q);
    if (given) return given;
    if (q.sql.includes('"omni_flows"."flow_triggers"'))
      return q.sql.startsWith('select') ? [{ flow_id: '7', trigger_key: 'NEW_MESSAGE', trigger_value: '', priority: 0 }] : [];
    if (/(from|into) "omni_flows"\."categories"/.test(q.sql)) return [{ id: '3', name: 'Sales' }];
    if (q.sql.startsWith('insert into "omni_flows"."flows"')) return [{ ...flow, id: '8', active: false }];
    if (q.sql.startsWith('select') && q.sql.includes('"f"."id" = ') && q.params.includes('8'))
      return [{ ...flow, id: '8', active: false }];
    if (q.sql.includes('"omni_flows"."flows"')) return [flow];
    return [];
  };

async function setup(overrides?: Responder) {
  const fake = createFakeDb(answers(overrides));
  const { app, headersFor } = await setupApp({ db: fake.db });
  const headers = await headersFor();
  const get = (url: string) => app.inject({ method: 'GET', url, headers });
  const post = (url: string, payload: object) =>
    app.inject({ method: 'POST', url, headers, payload });
  const upload = async (url: string, text: string, field = 'file') => {
    const form = new FormData();
    form.append(field, new Blob([text], { type: 'application/json' }), 'flow.json');
    const request = new Request('http://x', { method: 'POST', body: form });
    return app.inject({
      method: 'POST',
      url,
      headers: { ...headers, 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    });
  };
  return { ...fake, get, post, upload };
}

const exported = async () => (await (await setup()).get('/v1/flows/7/export')).json();

describe('export', () => {
  it('carries the draft and triggers, and no secret', async () => {
    const { get, log } = await setup();
    const res = await get('/v1/flows/7/export');
    expect(res.statusCode).toBe(200);
    for (const secret of ['TOPSECRET', 'KEY-SECRET', 'COOKIE-SECRET', 'CONFIG-SECRET', 'NAMED-SECRET', 'KEYED-SECRET', 'TOKEN-SECRET', 'CLIENT-SECRET']) {
      expect(res.body).not.toContain(secret);
    }
    expect(res.json()).toMatchObject({
      format: 'fonex-flow',
      format_version: 1,
      flow: {
        name: 'Welcome',
        category: 'Sales',
        type: 'whatsapp',
        draft_configurations: { request: { Authorization: '••••' }, greeting: 'hi' },
        triggers: [{ trigger_key: 'NEW_MESSAGE', trigger_value: '', priority: 0 }],
      },
    });
    expect(res.json().flow.id).toBeUndefined();
    expect(res.json().flow.draft.steps[1].data.headers.Accept).toBe('json');
    expectTenantScoped(log, 1);
  });

  it('bundles a whole category', async () => {
    const { get, log } = await setup();
    const res = await get('/v1/categories/3/export');
    expect(res.json()).toMatchObject({ format: 'fonex-flows', category: 'Sales' });
    expect(res.json().flows).toHaveLength(1);
    expect(res.body).not.toContain('TOPSECRET');
    expectTenantScoped(log, 1);
  });
});

describe('import', () => {
  it.each(['multipart', 'json'])(
    'round-trips an export (%s) as an inactive draft with new ids',
    async (transport) => {
      const file = await exported();
      const { upload, post, log } = await setup();
      const res =
        transport === 'multipart'
          ? await upload('/v1/flows/import', JSON.stringify(file))
          : await post('/v1/flows/import', file);
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().flow).toMatchObject({ id: 8, active: false });
      expect(res.json().problems).toEqual([
        { flow: 'Welcome', message: 'Secrets are not exported; set the masked (••••) values again' },
      ]);
      expectTenantScoped(log, 1);

      const insert = log.find((q) => q.sql.startsWith('insert into "omni_flows"."flows"'))!;
      expect(insert.params).toContain('import');
      expect(insert.params).not.toContain(true);
      const draft = JSON.parse(
        insert.params.find((p) => typeof p === 'string' && p.startsWith('{"steps"')) as string,
      ) as { steps: Array<{ id: string; steps?: Array<{ id: string }> }>; edges: Array<Record<string, string>> };
      const ids = draft.steps.map((s) => s.id);
      expect(ids).not.toContain('a');
      expect(draft.steps[2].steps![0].id).not.toBe('inner');
      expect(draft.edges.map((e) => [e.source, e.target])).toEqual([
        [ids[0], ids[1]],
        [ids[1], ids[2]],
      ]);
      expect(draft.edges[0].id).not.toBe('e1');
    },
  );

  it('creates the category when the workspace does not have it', async () => {
    const file = await exported();
    const { post, log } = await setup((q) =>
      q.sql.startsWith('select') && q.sql.includes('from "omni_flows"."categories"') ? [] : undefined,
    );
    expect((await post('/v1/flows/import', file)).statusCode).toBe(201);
    expect(log.some((q) => q.sql.startsWith('insert into "omni_flows"."categories"'))).toBe(true);
  });

  it('imports a bundle in one go', async () => {
    const file = (await (await setup()).get('/v1/categories/3/export')).json() as object;
    const { upload } = await setup();
    const res = await upload('/v1/flows/import/bulk', JSON.stringify(file));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ total: 1, items: [{ id: 8, name: 'Welcome' }] });
  });

  it('answers 409 on a name clash', async () => {
    const file = await exported();
    const { post } = await setup((q) => {
      if (q.sql.startsWith('insert into "omni_flows"."flows"'))
        throw Object.assign(new Error('x'), { code: '23505' });
      return undefined;
    });
    const res = await post('/v1/flows/import', file);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('Please enter a different descriptive name');
  });

  type File = { format: string; flow: Record<string, unknown> };
  it.each<[string, (file: File) => unknown]>([
    ['another format', (f) => ({ ...f, format: 'other' })],
    ['an unknown key', (f) => ({ ...f, flow: { ...f.flow, account_id: 2 } })],
    ['an unknown node type', (f) => ({ ...f, flow: { ...f.flow, draft: { steps: [{ id: 'x', type: 'shell' }], edges: [] } } })],
    ['a dangling edge', (f) => ({ ...f, flow: { ...f.flow, draft: { steps: [], edges: [{ id: 'e', source: 'x', target: 'y' }] } } })],
    ['a bad trigger', (f) => ({ ...f, flow: { ...f.flow, triggers: [{ trigger_key: 'SYSTEM_EVENT', trigger_value: 'no' }] } })],
    ['not an object', () => [1, 2]],
  ])('refuses %s without writing', async (_name, change) => {
    const file = (await exported()) as File;
    const { upload, log } = await setup();
    const res = await upload('/v1/flows/import', JSON.stringify(change(file)));
    expect(res.statusCode, res.body).toBe(422);
    expect(log.filter((q) => !q.sql.startsWith('select'))).toEqual([]);
  });

  it.each([
    ['broken JSON', '{'],
    ['a prototype key', '{"__proto__":{"a":1}}'],
    ['a constructor key', '{"constructor":{"prototype":{}}}'],
  ])('refuses %s', async (_name, text) => {
    const { upload, log } = await setup();
    expect((await upload('/v1/flows/import', text)).statusCode).toBe(422);
    expect(log).toEqual([]);
  });

  it('refuses a missing file field and files over 5 MB', async () => {
    const { upload } = await setup();
    expect((await upload('/v1/flows/import', '{}', 'other')).statusCode).toBe(422);
    expect((await upload('/v1/flows/import', ' '.repeat(5 * 1024 * 1024 + 1))).statusCode).toBe(413);
  });
});

describe('shared limits and clashes', () => {
  it('refuses to export a category that bulk import would refuse', async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ ...flow, id: String(1000 + i) }));
    const { get } = await setup((q) =>
      q.sql.startsWith('select') && q.sql.includes('"f"."category_id" = ') ? many : undefined,
    );
    const res = await get('/v1/categories/3/export');
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain('200');
  });

  it('names the category when another import created it first', async () => {
    const file = await exported();
    const { post } = await setup((q) => {
      if (q.sql.startsWith('insert into "omni_flows"."categories"')) {
        throw Object.assign(new Error('raw database text'), { code: '23505' });
      }
      return q.sql.includes('from "omni_flows"."categories"') ? [] : undefined;
    });
    const res = await post('/v1/flows/import', file);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('category "Sales"');
  });
});

describe('the S3 graph shape', () => {
  const option = (id: string) => ({ id, title: id, description: '', payload: [] });
  const port = (source: string, target: string, source_port: string) => ({ id: `${source}${target}`, source, target, source_port });
  const s3 = {
    steps: [
      { id: 'q', type: 'quick_replies', settings: { buttons: [option('o1')] } },
      { id: 'c', type: 'carousel', settings: { cards: [{ id: 'card', buttons: [{ ...option('o2'), kind: 'flow', url: '' }] }] } },
      { id: 'l', type: 'interactive_list', settings: { rows: [option('o3')] } },
      { id: 'd', type: 'dynamic_interactive_list', settings: { button: { id: 'typed-by-user' } } },
      { id: 'h', type: 'api', settings: { headers: [{ id: 'h1', key: 'Authorization', value: 'Bearer ROW-SECRET' }] } },
    ],
    edges: [port('q', 'c', 'option:o1'), port('c', 'l', 'option:o2'), port('l', 'd', 'option:o3'), port('d', 'h', 'failure')],
  };
  const file = { format: 'fonex-flow', format_version: 1, flow: { name: 'New', type: 'general', category: 'Sales', draft: s3 } };

  it('gives options new ids and fixes the ports that name them', async () => {
    const { post, log } = await setup();
    const res = await post('/v1/flows/import', file);
    expect(res.statusCode, res.body).toBe(201);
    const insert = log.find((q) => q.sql.startsWith('insert into "omni_flows"."flows"'))!;
    const draft = JSON.parse(insert.params.find((p) => typeof p === 'string' && p.startsWith('{"steps"')) as string) as typeof s3;
    const [q, c, l, d] = draft.steps as Array<{ settings: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const ids = [q.settings.buttons[0].id, c.settings.cards[0].buttons[0].id, l.settings.rows[0].id];
    expect(ids).not.toContain('o1');
    expect(ids).not.toContain('o2');
    expect(ids).not.toContain('o3');
    expect(draft.edges.map((e) => e.source_port)).toEqual([...ids.map((id) => `option:${id}`), 'failure']);
    expect(d.settings.button.id).toBe('typed-by-user');
  });

  it('masks a KV header row in an export', async () => {
    const { get } = await setup((q) => (q.sql.includes('"omni_flows"."flows"') ? [{ ...flow, draft: s3 }] : undefined));
    const res = await get('/v1/flows/7/export');
    expect(res.body).not.toContain('ROW-SECRET');
  });

  it('imports a draft with nothing in it', async () => {
    const { post } = await setup();
    const res = await post('/v1/flows/import', { ...file, flow: { ...file.flow, draft: {} } });
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe('flows and agents chosen in a file', () => {
  const chosen = {
    steps: [
      { id: 'g', type: 'grouped', settings: { mode: 'flow', flow_id: 9 } },
      { id: 'a', type: 'trigger_agent', settings: { agent_id: 3 } },
      { id: 'c', type: 'grouped', settings: { mode: 'canvas', flow_id: null }, edges: [], steps: [
        { id: 'in', type: 'trigger_agent', settings: { agent_id: 4 } },
      ] },
    ],
    edges: [],
  };
  const fileFrom = async () =>
    (await (await setup((q) => (q.sql.includes('"omni_flows"."flows"') ? [{ ...flow, draft: chosen }] : undefined)))
      .get('/v1/flows/7/export')).json() as { workspace?: string; flow: object };
  const imported = async (file: object) => {
    const { post, log } = await setup();
    const res = await post('/v1/flows/import', file);
    expect(res.statusCode, res.body).toBe(201);
    const insert = log.find((q) => q.sql.startsWith('insert into "omni_flows"."flows"'))!;
    const draft = insert.params.find((p) => typeof p === 'string' && p.startsWith('{"steps"')) as string;
    const found = [...draft.matchAll(/"(?:flow|agent)_id":(\w+)/g)].map((m) => m[1]);
    // The fixture's configurations hold a secret, so its own warning is always there.
    const problems = (res.json().problems as Array<{ message: string }>).filter((p) => !p.message.startsWith('Secrets'));
    return { found, problems };
  };

  it('are kept when the export is from this workspace', async () => {
    const file = await fileFrom();
    expect(file.workspace).toMatch(/^[0-9a-f]{32}$/);
    expect(await imported(file)).toEqual({ found: ['9', '3', 'null', '4'], problems: [] });
  });

  it.each([undefined, 'another'])('are cleared, with a warning, when the marker is %s', async (workspace) => {
    const { found, problems } = await imported({ ...(await fileFrom()), workspace });
    expect(found).toEqual(['null', 'null', 'null', 'null']);
    expect(problems).toEqual([
      { flow: 'Welcome', message: 'Flows and agents chosen in another workspace were cleared; choose them again' },
    ]);
  });

  it('keeps them through a bundle of this workspace', async () => {
    const bundle = (await (await setup()).get('/v1/categories/3/export')).json() as { workspace?: string };
    expect(bundle.workspace).toBe((await fileFrom()).workspace);
    expect((await (await setup()).post('/v1/flows/import/bulk', bundle)).statusCode).toBe(201);
  });
});

describe('header names with spaces around them', () => {
  it('are masked all the same', async () => {
    const headers = [{ id: 'h', key: ' Authorization ', value: 'PADDED-SECRET' }];
    const draft = { steps: [{ id: 'a', type: 'api', settings: { headers }, data: { ' cookie': 'PADDED-TOO' } }], edges: [] };
    const { get } = await setup((q) => (q.sql.includes('"omni_flows"."flows"') ? [{ ...flow, draft }] : undefined));
    expect((await get('/v1/flows/7/export')).body).not.toContain('PADDED');
  });
});
