/**
 * The real SQL on a real Postgres, with two workspaces side by side: every check that a
 * workspace cannot see or change the other's rows fails when its `WHERE account_id` is removed.
 *
 * DESTRUCTIVE: drops and recreates every omni_flows table, so it runs only on
 * OMNI_FLOWS_TEST_DATABASE_URL (CI). Keep all live tests in this one file: Vitest runs files in
 * parallel.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from '../src/db/client.js';
import { migrateDownAll, migrateToLatest } from '../src/db/migrate.js';
import { ensureRunStepPartitions } from '../src/db/partitions.js';
import {
  KyselyApiKeysRepository,
  KyselyAutomationSettingsRepository,
} from '../src/db/repositories.js';
import { setupApp } from './helpers/auth.js';
import { assertTestDatabase } from './helpers/test-db.js';

const url = process.env.OMNI_FLOWS_TEST_DATABASE_URL;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

describe.skipIf(!url)('live Postgres', () => {
  let handle: DbHandle;
  let call: (account: number, method: Method, path: string, body?: object) => Promise<{
    statusCode: number;
    body: string;
    json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  }>;

  beforeAll(async () => {
    assertTestDatabase(url!);
    handle = createDb(url!);
    await migrateToLatest(handle.db);
    await migrateDownAll(handle.db);
    await migrateToLatest(handle.db);
    const { app, headersFor } = await setupApp({
      db: handle.db,
      settingsRepo: new KyselyAutomationSettingsRepository(handle.db),
      apiKeysRepo: new KyselyApiKeysRepository(handle.db),
    });
    call = async (account, method, path, body) =>
      app.inject({
        method,
        url: path,
        headers: await headersFor('admin', account),
        payload: body,
      });
  });

  afterAll(async () => {
    await handle?.close();
  });

  const count = async (table: string) => {
    const result = await sql<{ n: string }>`select count(*) as n from ${sql.raw(table)}`.execute(handle.db);
    return Number(result.rows[0].n);
  };

  async function seed(account: number, label: string) {
    const category = (await call(account, 'POST', '/v1/categories', { name: label })).json();
    const flow = (
      await call(account, 'POST', '/v1/flows', {
        name: `${label} flow`,
        category_id: category.id,
        type: 'web_chat',
        version_label: '1.0',
      })
    ).json();
    return { category, flow };
  }

  const table = {
    key: 'offers',
    type: 'table',
    columns: [{ name: 'Title', key: 'title', type: 'text' }],
  };

  it('keeps two workspaces apart on every studio route', async () => {
    const a = await seed(1, 'Alpha');
    const b = await seed(2, 'Beta');
    const flowA = `/v1/flows/${a.flow.id}`;

    const draft = await call(1, 'PUT', `${flowA}/draft`, {
      draft_revision: 1,
      draft: {
        steps: [
          { id: 's', type: 'start' },
          { id: 't', type: 'text' },
        ],
        edges: [{ id: 'e', source: 's', target: 't' }],
      },
      draft_configuration_schema: [table],
      draft_translations: { en: { hello: 'Hello' } },
    });
    expect(draft.statusCode, draft.body).toBe(200);
    expect(draft.json().draft_revision).toBe(2);
    expect(draft.json().draft_configuration_schema).toEqual([table]);
    expect((await call(1, 'PUT', `${flowA}/draft`, { draft_revision: 1, draft_translations: {} })).statusCode).toBe(409);

    const triggers = await call(1, 'PUT', `${flowA}/triggers`, {
      triggers: [{ trigger_key: 'NEW_MESSAGE' }],
    });
    expect(triggers.json().items).toHaveLength(1);
    const row = await call(1, 'POST', `${flowA}/tables/offers/rows`, { data: { title: 'A' } });
    expect(row.statusCode, row.body).toBe(201);
    const rowPath = `${flowA}/tables/offers/rows/${row.json().id}`;
    const backwards = await call(1, 'PATCH', rowPath, { starts_at: '2027-02-01T00:00:00Z' });
    expect(backwards.statusCode).toBe(200);
    expect((await call(1, 'PATCH', rowPath, { ends_at: '2027-01-01T00:00:00Z' })).statusCode).toBe(422);

    // Workspace 2 sees only its own.
    expect((await call(2, 'GET', '/v1/categories')).json().items.map((c: { name: string }) => c.name)).toEqual(['Beta']);
    expect((await call(2, 'GET', '/v1/flows')).json()).toMatchObject({ total: 1, items: [{ id: b.flow.id }] });
    for (const [method, path, body] of [
      ['GET', flowA],
      ['PATCH', flowA, { name: 'mine now' }],
      ['DELETE', flowA],
      ['PUT', `${flowA}/draft`, { draft_revision: 2, draft_translations: {} }],
      ['PATCH', `${flowA}/activation`, { active: false }],
      ['GET', `${flowA}/triggers`],
      ['PUT', `${flowA}/triggers`, { triggers: [] }],
      ['GET', `${flowA}/tables/offers/rows`],
      ['PATCH', rowPath, { active: false }],
      ['DELETE', rowPath],
      ['GET', `${flowA}/export`],
      ['PATCH', `/v1/categories/${a.category.id}`, { name: 'mine now' }],
      ['DELETE', `/v1/categories/${a.category.id}`],
      ['GET', `/v1/categories/${a.category.id}/export`],
    ] as Array<[Method, string, object?]>) {
      expect((await call(2, method, path, body)).statusCode, `${method} ${path}`).toBe(404);
    }
    // Another workspace's folder cannot be used, by the API or by the database.
    expect((await call(2, 'PATCH', `/v1/flows/${b.flow.id}`, { category_id: a.category.id })).statusCode).toBe(422);
    await expect(
      sql`update omni_flows.flows set category_id = ${a.category.id} where id = ${b.flow.id}`.execute(handle.db),
    ).rejects.toMatchObject({ code: '23503' });
    expect((await call(1, 'GET', flowA)).json().name).toBe('Alpha flow');
    expect(await count('omni_flows.flow_table_rows')).toBe(1);
  });

  it('exports, imports and searches', async () => {
    const list = await call(1, 'GET', '/v1/flows?q=alpha&status=inactive&type=web_chat');
    const id = list.json().items[0].id as number;
    expect((await call(1, 'GET', '/v1/flows?q=%25')).json().total).toBe(0);

    const file = (await call(1, 'GET', `/v1/flows/${id}/export`)).json();
    expect((await call(1, 'POST', '/v1/flows/import', file)).statusCode).toBe(409);
    file.flow.name = 'Alpha copy';
    file.flow.category = 'ALPHA';
    const imported = await call(1, 'POST', '/v1/flows/import', file);
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json().flow).toMatchObject({ source: 'import', active: false, category_name: 'Alpha' });
    expect(imported.json().flow.draft.edges).toHaveLength(1);

    // A bundle with one clash imports nothing.
    const bundle = {
      format: 'fonex-flows',
      format_version: 1,
      flows: [{ ...file.flow, name: 'Alpha third' }, file.flow],
    };
    expect((await call(1, 'POST', '/v1/flows/import/bulk', bundle)).statusCode).toBe(409);
    expect((await call(1, 'GET', '/v1/flows')).json().total).toBe(2);
    expect((await call(1, 'GET', '/v1/categories')).json().items[0].flow_count).toBe(2);
  });

  it('refuses to delete a flow with waiting runs, then cascades runs and steps', async () => {
    const { flow, category } = await seed(3, 'Gamma');
    const runId = randomUUID();
    await sql`
      insert into omni_flows.flow_runs (id, account_id, flow_id, trigger_key, status)
      values (${runId}, 3, ${flow.id}, 'NEW_MESSAGE', 'waiting')
    `.execute(handle.db);
    await sql`
      insert into omni_flows.flow_run_steps
        (run_id, account_id, ordinal, step_id, step_type, event, step_status)
      values (${runId}, 3, 1, 's', 'start', 'start', 'NEW')
    `.execute(handle.db);
    // Today's row lands in a monthly partition, not in the default one.
    expect(await count('omni_flows.flow_run_steps_default')).toBe(0);
    await ensureRunStepPartitions(handle.db);

    expect((await call(3, 'DELETE', `/v1/flows/${flow.id}`)).statusCode).toBe(409);
    expect((await call(3, 'DELETE', `/v1/categories/${category.id}`)).statusCode).toBe(409);
    await sql`update omni_flows.flow_runs set status = 'completed' where id = ${runId}`.execute(handle.db);
    expect((await call(3, 'DELETE', `/v1/flows/${flow.id}`)).statusCode).toBe(204);
    expect(await count('omni_flows.flow_run_steps')).toBe(0);
    expect((await call(3, 'DELETE', `/v1/categories/${category.id}`)).statusCode).toBe(204);
  });

  it('replaces triggers all or nothing, one writer at a time', async () => {
    const { flow } = await seed(4, 'Delta');
    const path = `/v1/flows/${flow.id}/triggers`;
    const set = (...values: string[]) => ({
      triggers: values.map((v) => ({ trigger_key: 'INTENT', trigger_value: v })),
    });
    const stored = async () =>
      (await call(4, 'GET', path)).json().items.map((t: { trigger_value: string }) => t.trigger_value).sort();

    expect((await call(4, 'PUT', path, set('kept'))).statusCode).toBe(200);
    // Make the insert of the replace fail after its delete has run.
    await sql`
      alter table omni_flows.flow_triggers add constraint tmp_live_test check (priority < 999)
    `.execute(handle.db);
    try {
      const failed = await call(4, 'PUT', path, {
        triggers: [{ trigger_key: 'INTENT', trigger_value: 'new', priority: 1000 }],
      });
      expect(failed.statusCode).toBe(422);
      expect(await stored()).toEqual(['kept']);
    } finally {
      await sql`alter table omni_flows.flow_triggers drop constraint tmp_live_test`.execute(handle.db);
    }

    for (let round = 0; round < 10; round += 1) {
      const both = await Promise.all([
        call(4, 'PUT', path, set('a1', 'a2')),
        call(4, 'PUT', path, set('b1', 'b2')),
      ]);
      expect(both.map((res) => res.statusCode)).toEqual([200, 200]);
      expect([['a1', 'a2'], ['b1', 'b2']]).toContainEqual(await stored());
    }
  });

  it('keeps tables that have rows, and versions trigger saves', async () => {
    const { flow } = await seed(5, 'Epsilon');
    const path = `/v1/flows/${flow.id}`;
    const save = (revision: number, schema: object[]) =>
      call(5, 'PUT', `${path}/draft`, { draft_revision: revision, draft_configuration_schema: schema });

    expect((await save(1, [table])).statusCode).toBe(200);
    const row = await call(5, 'POST', `${path}/tables/offers/rows`, { data: { title: 'A' } });
    expect(row.statusCode, row.body).toBe(201);

    for (const schema of [[], [{ ...table, key: 'deals' }]]) {
      const refused = await save(2, schema);
      expect(refused.json().error, refused.body).toBe('table_has_rows');
    }
    const renamed = { ...table, columns: [{ ...table.columns[0], name: 'Headline' }] };
    expect((await save(2, [renamed])).statusCode).toBe(200);

    const set = (revision: number) =>
      call(5, 'PUT', `${path}/triggers`, {
        triggers: [{ trigger_key: 'NEW_MESSAGE' }],
        draft_revision: revision,
      });
    expect((await set(2)).statusCode).toBe(409);
    expect((await set(3)).json().draft_revision).toBe(4);
    expect((await call(5, 'GET', `${path}/triggers`)).json().draft_revision).toBe(4);

    await call(5, 'DELETE', `${path}/tables/offers/rows/${row.json().id}`);
    expect((await save(4, [])).statusCode).toBe(200);
  });

  it('keeps settings and API keys per workspace', async () => {
    const settings = {
      intent_confidence_threshold: 65,
      handover_timeout_sec: 300,
      language_detection: true,
    };
    expect((await call(1, 'PUT', '/v1/settings', settings)).statusCode).toBe(200);
    expect((await call(1, 'GET', '/v1/settings')).json()).toMatchObject(settings);
    expect((await call(2, 'GET', '/v1/settings')).json().intent_confidence_threshold).toBe(40);

    const key = (await call(1, 'POST', '/v1/api-keys')).json();
    expect((await call(2, 'GET', '/v1/api-keys')).json().total).toBe(0);
    expect((await call(2, 'DELETE', `/v1/api-keys/${key.id}`)).statusCode).toBe(404);
    expect((await call(1, 'DELETE', `/v1/api-keys/${key.id}`)).statusCode).toBe(204);
  });

  const startOnly = (extra: object[] = [], edges: object[] = []) => ({
    steps: [{ id: 's', type: 'start' }, { id: 'e', type: 'end_typing' }, ...extra],
    edges: [{ id: '1', source: 's', target: 'e' }, ...edges],
  });
  const put = (account: number, id: number, draft_revision: number, draft: object) =>
    call(account, 'PUT', `/v1/flows/${id}/draft`, { draft_revision, draft });
  const publish = (account: number, id: number, draft_revision: number) =>
    call(account, 'POST', `/v1/flows/${id}/publish`, { draft_revision });

  it('numbers concurrent publishes without gaps, and keeps them per workspace', async () => {
    const { flow } = await seed(6, 'Zeta');
    const path = `/v1/flows/${flow.id}`;
    expect((await put(6, flow.id, 1, startOnly())).statusCode).toBe(200);

    const all = await Promise.all(Array.from({ length: 6 }, () => publish(6, flow.id, 2)));
    expect(all.map((res) => res.statusCode)).toEqual(Array(6).fill(201));
    expect(all.map((res) => res.json().number).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const listed = (await call(6, 'GET', `${path}/versions`)).json();
    expect(listed).toMatchObject({ total: 6, items: [{ number: 6 }, { number: 5 }, {}, {}, {}, { number: 1 }] });
    expect((await call(6, 'PATCH', `${path}/activation`, { active: true })).statusCode).toBe(200);

    // A publish racing a save either takes the old draft or is told it is stale.
    const [saved, raced] = await Promise.all([put(6, flow.id, 2, startOnly()), publish(6, flow.id, 2)]);
    expect(saved.statusCode).toBe(200);
    expect([201, 409]).toContain(raced.statusCode);

    for (const [method, url, body] of [
      ['POST', `${path}/publish`, { draft_revision: 3 }],
      ['GET', `${path}/versions`],
      ['GET', `${path}/versions/1`],
      ['POST', `${path}/versions/1/restore`, { draft_revision: 3 }],
    ] as Array<[Method, string, object?]>) {
      expect((await call(7, method, url, body)).statusCode, url).toBe(404);
    }
  });

  it('lets one of two concurrent restores through', async () => {
    const { flow } = await seed(8, 'Eta');
    const path = `/v1/flows/${flow.id}`;
    await put(8, flow.id, 1, startOnly());
    expect((await publish(8, flow.id, 2)).statusCode).toBe(201);
    await put(8, flow.id, 2, {});

    const both = await Promise.all(
      [1, 2].map(() => call(8, 'POST', `${path}/versions/1/restore`, { draft_revision: 3 })),
    );
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const restored = (await call(8, 'GET', path)).json();
    expect(restored).toMatchObject({ draft_revision: 4, draft: startOnly() });
  });

  it('never lets two flows publish references to each other', async () => {
    const { flow: a, category } = await seed(9, 'Theta');
    const b = (
      await call(9, 'POST', '/v1/flows', { name: 'B', category_id: category.id, type: 'general', version_label: '1' })
    ).json();
    const group = (flow_id: number) =>
      startOnly(
        [{ id: 'g', type: 'grouped', settings: { mode: 'flow', flow_id } }],
        [{ id: '2', source: 'e', target: 'g' }],
      );
    expect((await put(9, a.id, 1, group(b.id))).statusCode).toBe(200);
    expect((await put(9, b.id, 1, group(a.id))).statusCode).toBe(200);
    const both = await Promise.all([publish(9, a.id, 2), publish(9, b.id, 2)]);
    expect(both.map((res) => res.statusCode).sort()).toEqual([201, 422]);
  });
});
