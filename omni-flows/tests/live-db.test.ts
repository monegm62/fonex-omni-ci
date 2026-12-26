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
import { Redis } from 'ioredis';
import { Engine, type DispatchInput } from '../src/engine/engine.js';
import { createScheduler, startWorkers } from '../src/engine/jobs.js';
import { KyselyStore } from '../src/engine/kysely-store.js';
import { createRedisLocks } from '../src/engine/locks.js';
import type { CoreClient } from '../src/engine/ports.js';
import { createWorkspaceSync } from '../src/engine/workspace-sync.js';
import { createQueueHandle } from '../src/queue.js';
import { createRedisWebhookGuard } from '../src/webhooks/guard.js';
import { exportPerson, purgePerson } from '../src/privacy/person.js';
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

  it('refuses a table entry saved over a newer one, comparing times to the millisecond', async () => {
    const { flow } = await seed(31, 'Rows');
    const drafted = await call(31, 'PUT', `/v1/flows/${flow.id}/draft`, {
      draft_configuration_schema: [{ key: 'offers', type: 'table', columns: [{ name: 'Title', key: 'title', type: 'text' }] }],
      draft_revision: 1,
    });
    expect(drafted.statusCode, drafted.body).toBe(200);
    const path = `/v1/flows/${flow.id}/tables/offers/rows`;
    const row = (await call(31, 'POST', path, { data: { title: 'A' } })).json();
    // A new row's time comes from PostgreSQL, with microseconds the answer does not carry.
    await sql`update omni_flows.flow_table_rows set updated_at = '2027-01-01 10:00:00.123456+00' where id = ${row.id}`.execute(handle.db);
    const stale = '2027-01-01T10:00:00.123Z';
    const first = await call(31, 'PATCH', `${path}/${row.id}`, { data: { title: 'B' }, updated_at: stale });
    expect(first.statusCode, first.body).toBe(200);
    const second = await call(31, 'PATCH', `${path}/${row.id}`, { data: { title: 'C' }, updated_at: stale });
    expect(second.statusCode).toBe(409);
    const next = await call(31, 'PATCH', `${path}/${row.id}`, { data: { title: 'D' }, updated_at: first.json().updated_at });
    expect(next.statusCode, next.body).toBe(200);
    expect((await call(31, 'PATCH', `${path}/999999`, { active: false, updated_at: stale })).statusCode).toBe(404);
  });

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

  // The engine on the real store; Redis too, where CI gives one.
  const redisUrl = process.env.REDIS_URL;

  it('empties the runs of an erased person and leaves every other run as it was', async () => {
    const flowOf = async (account: number) =>
      (
        await handle.db
          .insertInto('omni_flows.flows')
          .values({
            account_id: account, category_id: null, name: 'Privacy', description: '', type: 'general', version_label: '1.0', source: 'studio',
            draft: '{}', draft_configurations: '{}', draft_configuration_schema: '[]', draft_translations: '{}',
            live_version_id: null, last_run_at: null, created_by: null, updated_by: null,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const words = JSON.stringify({ params: { name: 'Mona' } });
    const runs: Record<string, string> = {};
    for (const [key, account, conversation, status] of [
      ['done', 71, 7, 'completed'], ['waiting', 71, 7, 'waiting'], ['other', 71, 8, 'completed'], ['company', 72, 7, 'waiting'],
    ] as const) {
      const id = randomUUID();
      runs[key] = id;
      const known = await handle.db.selectFrom('omni_flows.flows').select('id').where('account_id', '=', account).executeTakeFirst();
      await handle.db
        .insertInto('omni_flows.flow_runs')
        .values({
          id, account_id: account, flow_id: known?.id ?? (await flowOf(account)), flow_version_id: null, conversation_id: conversation,
          contact_id: 1, inbox_id: 1, trigger_key: 'NEW_MESSAGE', trigger_value: '', status, waiting_step_id: null, context: words,
          state: words, parent_run_id: null, error_type: null, error_message: 'Mona is not known', finished_at: null, duration_ms: null,
          wake_at: null, expires_at: null,
        })
        .execute();
      await handle.db
        .insertInto('omni_flows.flow_run_steps')
        .values({
          run_id: id, account_id: account, ordinal: 1, step_id: 's', step_type: 'text', block_name: 'Ask', event: 'reply', step_status: 'EXCUTED',
          input_excerpt: words, output_excerpt: words, duration_ms: null,
        })
        .execute();
      await handle.db
        .insertInto('omni_flows.flow_inbox')
        .values({ account_id: account, kind: 'message', external_id: `${conversation}${status}`, conversation_id: conversation, body: words, response: words })
        .execute();
    }
    const rows = async () => ({
      runs: await handle.db.selectFrom('omni_flows.flow_runs').selectAll().where('account_id', 'in', [71, 72]).orderBy('id').execute(),
      steps: await handle.db.selectFrom('omni_flows.flow_run_steps').selectAll().where('account_id', 'in', [71, 72]).orderBy('id').execute(),
      inbox: await handle.db.selectFrom('omni_flows.flow_inbox').selectAll().where('account_id', 'in', [71, 72]).orderBy('id').execute(),
    });
    const before = await rows();
    expect((await exportPerson(handle.db, 71, [7], null)).items).toHaveLength(2);

    expect(await purgePerson(handle.db, 71, [7], [])).toBe(true);
    await handle.db.updateTable('omni_flows.flow_inbox').set({ external_id: '700' }).where('external_id', '=', '7completed').execute();
    expect(await purgePerson(handle.db, 71, [], [700])).toBe(true);

    const after = await rows();
    const mine = [runs['done'], runs['waiting']];
    const others = (part: Array<{ id?: string; run_id?: string }>, key: 'id' | 'run_id') => part.filter((row) => !mine.includes(row[key]!));
    expect(others(after.runs, 'id')).toEqual(others(before.runs, 'id'));
    expect(others(after.steps, 'run_id')).toEqual(others(before.steps, 'run_id'));
    const emptied = after.runs.filter((row) => mine.includes(row.id));
    expect(JSON.stringify([emptied, after.steps.filter((row) => mine.includes(row.run_id))])).not.toContain('Mona');
    expect(emptied.map((row) => row.status).sort()).toEqual(['cancelled', 'completed']);
    expect(after.inbox.map((row) => JSON.stringify(row).includes('Mona'))).toEqual([false, true, true, true]);
    expect(await purgePerson(handle.db, 71, [7], [])).toBe(true);
  });

  it('audits live runs only, filtered, by index, and purges old ones', async () => {
    const { flow } = await seed(14, 'Delta');
    const old = randomUUID();
    const [failed, debug] = [randomUUID(), randomUUID()];
    await sql`
      insert into omni_flows.flow_runs (id, account_id, flow_id, trigger_key, status, mode, conversation_id, started_at)
      values (${old}, 14, ${flow.id}, 'NEW_MESSAGE', 'completed', 'live', 7, now() - interval '100 days'),
             (${failed}, 14, ${flow.id}, 'NEW_MESSAGE', 'failed', 'live', 8, now()),
             (${debug}, 14, ${flow.id}, 'NEW_MESSAGE', 'waiting', 'debug', -9, now())
    `.execute(handle.db);
    await sql`
      insert into omni_flows.flow_run_steps (run_id, account_id, ordinal, step_id, step_type, event, step_status)
      values (${failed}, 14, 1, 's', 'start', 'end', 'EXCUTED')
    `.execute(handle.db);
    const ids = async (query: string) =>
      (await call(14, 'GET', `/v1/flow-runs${query}`)).json().items.map((r: { id: string }) => r.id);
    expect(await ids('')).toEqual([failed, old]);
    expect(await ids('?failed=true')).toEqual([failed]);
    expect(await ids(`?flow_id=${flow.id}&status=completed`)).toEqual([old]);
    expect(await ids('?q=delta')).toEqual([failed, old]);
    expect(await ids('?q=8')).toContain(failed);
    expect(await ids('?q=100%25')).toEqual([]);
    expect(await ids(`?to=${new Date(Date.now() - 86_400_000).toISOString()}`)).toEqual([old]);
    expect((await call(14, 'GET', `/v1/flow-runs/${failed}`)).json()).toMatchObject({ steps_total: 1 });
    expect((await call(15, 'GET', `/v1/flow-runs/${failed}`)).statusCode).toBe(404);
    expect((await call(14, 'GET', `/v1/flow-runs/${debug}`)).statusCode).toBe(404);

    // Enough rows that the planner has a real choice (S7: fast at 500,000 runs).
    const second = (await seed(14, 'Epsilon')).flow;
    await sql`
      insert into omni_flows.flow_runs (id, account_id, flow_id, trigger_key, status, conversation_id, started_at)
      select gen_random_uuid(), 14, case when n % 20 = 0 then ${second.id}::bigint else ${flow.id}::bigint end, 'NEW_MESSAGE',
             case when n % 50 = 0 then 'expired' else 'completed' end, 1000 + n, now() - n * interval '1 second'
      from generate_series(1, 20000) n
    `.execute(handle.db);
    await sql`analyze omni_flows.flow_runs`.execute(handle.db);
    for (const [where, index] of [
      ['', 'audit'],
      [`and flow_id = ${Number(second.id)}`, 'audit_flow'],
      [`and status = 'expired'`, 'audit_status'],
      [`and (flow_id in (${Number(second.id)}) or conversation_id = 1005)`, ''],
    ]) {
      const { rows } = await sql<Record<string, string>>`explain select id from omni_flows.flow_runs
        where account_id = 14 and mode = 'live' ${sql.raw(where!)}
        order by started_at desc, id desc limit 20`.execute(handle.db);
      const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).not.toContain('Seq Scan');
      if (index) expect(plan, plan).toMatch(new RegExp(`idx_omni_flows_flow_runs_${index}\\b`));
    }

    // What must survive the purge, and what the live engine must not see.
    const [waits, timed] = [randomUUID(), randomUUID()];
    await sql`
      insert into omni_flows.flow_runs (id, account_id, flow_id, trigger_key, status, conversation_id, started_at)
      values (${waits}, 14, ${flow.id}, 'NEW_MESSAGE', 'waiting', 11, now() - interval '100 days'),
             (${timed}, 14, ${flow.id}, 'NEW_MESSAGE', 'completed', 12, now() - interval '100 days')
    `.execute(handle.db);
    await sql`
      insert into omni_flows.flow_timers (account_id, conversation_id, run_id, identifier, event_name, fires_at)
      values (14, 12, ${timed}, 'later', 'REMINDER_EXPIRATION', now() + interval '20 days'),
             (14, -9, ${debug}, 'debug', 'REMINDER_EXPIRATION', now() - interval '1 minute')
    `.execute(handle.db);
    // Past its expiry, so only its mode keeps the sweeper away.
    await sql`update omni_flows.flow_runs set expires_at = now() - interval '1 minute' where id = ${debug}`.execute(handle.db);
    // The purge looks for a run's timers by index.
    const purgePlan = await handle.db.transaction().execute(async (trx) => {
      await sql`set local enable_seqscan = off`.execute(trx);
      return sql<Record<string, string>>`explain select 1 from omni_flows.flow_timers t
        where t.account_id = 14 and t.run_id = ${timed} and t.status = 'pending'`.execute(trx);
    });
    expect(JSON.stringify(purgePlan.rows)).toContain('idx_omni_flows_flow_timers_run');

    const store = new KyselyStore(handle.db);
    await store.purge(new Date(Date.now() - 90 * 86_400_000));
    expect((await call(14, 'GET', `/v1/flow-runs/${old}`)).statusCode).toBe(404);
    expect((await call(14, 'GET', `/v1/flow-runs/${failed}`)).statusCode).toBe(200);
    for (const kept of [waits, timed]) expect((await call(14, 'GET', `/v1/flow-runs/${kept}`)).statusCode).toBe(200);
    expect(await store.pendingTimers(new Date())).toEqual([]);
    expect(await store.stalled(new Date(Date.now() + 90_000_000), new Date())).not.toContainEqual(
      expect.objectContaining({ conversationId: -9 }),
    );
  });

  /**
   * PostgreSQL thinks that a company it has no figures about yet has one run. Every index that starts with the
   * company then looks as good as the right one, and each message reads all the company's runs.
   */
  it('reads a few rows for a message, however many runs a company has made since the last statistics', async () => {
    const account = 35;
    const { flow } = await seed(account, 'Busy');
    await sql`analyze omni_flows.flow_runs, omni_flows.flow_inbox`.execute(handle.db);
    const rowsOf: Record<string, number> = {};
    const undo = new Error('undo');
    const measured = handle.db.transaction().execute(async (trx) => {
      await sql`insert into omni_flows.flow_runs (id, account_id, flow_id, conversation_id, trigger_key, status)
        select gen_random_uuid(), ${account}, ${flow.id}, n, 'NEW_MESSAGE', case when n % 2 = 0 then 'waiting' else 'completed' end
        from generate_series(1, 3000) n`.execute(trx);
      await sql`insert into omni_flows.flow_inbox (account_id, kind, external_id, conversation_id, body, done)
        select ${account}, 'message', 'x' || n, n, '{}', n < 2990 from generate_series(1, 3000) n`.execute(trx);
      const store = new KyselyStore(trx);
      const read = async () => {
        const { rows } = await sql<{ n: string }>`select sum(coalesce(idx_tup_fetch, 0) + seq_tup_read) as n
          from pg_stat_xact_user_tables where relname in ('flow_runs', 'flow_inbox')`.execute(trx);
        return Number(rows[0]!.n);
      };
      const now = new Date();
      const [run] = await store.activeRuns(account, 1500);
      const next = (await store.nextInbox(account, 2995))!;
      const step = {
        runId: run!.id, accountId: account, ordinal: 1, stepId: 's', stepType: 'start', blockName: '',
        event: 'start' as const, status: 'NEW' as const,
      };
      const calls: Record<string, () => Promise<unknown>> = {
        arrival: () => store.arrival(account, 1500, now),
        receive: () => store.receive({ accountId: account, kind: 'message', externalId: 'y', conversationId: 1500, body: {} }),
        activeRuns: () => store.activeRuns(account, 1500),
        nextInbox: () => store.nextInbox(account, 2995),
        createRun: () => store.createRun({ ...run!, id: randomUUID(), triggerValue: 'x' }, { max: 30, since: new Date(0) }),
        take: () => store.take(account, 1500, null, now),
        getRun: () => store.getRun(account, run!.id),
        claim: () => store.claim(account, [run!.id], 1_000_000_000),
        saveRun: () => store.saveRun(run!, 1_000_000_001, { steps: [step], touch: true }),
        resume: () => store.resume({ ...run!, status: 'running' }, next.id, 1_000_000_002, now),
        answerInbox: () => store.answerInbox(account, next.id, null, true),
        hasWork: () => store.hasWork(account, 1500, now),
        conversationRuns: () => store.conversationRuns(account, 1500),
      };
      for (const [name, call] of Object.entries(calls)) {
        const before = await read();
        await call();
        rowsOf[name] = (await read()) - before;
      }
      throw undo;
    });
    await expect(measured).rejects.toBe(undo);
    expect(rowsOf.saveRun).toBeGreaterThan(0);
    expect(Object.entries(rowsOf).filter(([, rows]) => rows > 40)).toEqual([]);
  }, 30_000);

  it('can save a run without writing to every index: none holds what each save changes', async () => {
    const { rows } = await sql<{ indexdef: string }>`
      select indexdef from pg_indexes where schemaname = 'omni_flows' and tablename = 'flow_runs'`.execute(handle.db);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.filter((r) => /updated_at|fence|wake_at|executed_steps/.test(r.indexdef))).toEqual([]);
  });

  describe.skipIf(!redisUrl)('the run engine', () => {
    let redis: Redis;
    let queues: ReturnType<typeof createQueueHandle>;
    let workers: ReturnType<typeof startWorkers>;
    let engine: Engine;
    const sent: Array<{ batchId: string; text: string }> = [];
    const core: CoreClient = {
      messages: async ({ batchId, items }) => {
        for (const item of items) if (item.kind === 'text') sent.push({ batchId, text: item.text });
      },
      conversation: async () => Promise.reject(new Error('not used')),
      action: async () => ({}),
      lookups: async () => [],
      release: async () => {},
    };

    beforeAll(async () => {
      redis = new Redis(redisUrl!);
      queues = createQueueHandle(redisUrl!);
      await Promise.all([queues.delays.obliterate({ force: true }), queues.timers.obliterate({ force: true })]);
      engine = new Engine({
        store: new KyselyStore(handle.db),
        locks: createRedisLocks(redis),
        core,
        scheduler: createScheduler(queues),
        http: { request: async () => ({ status: 200, headers: {}, body: '' }) },
      });
      workers = startWorkers(redisUrl!, engine);
    });

    afterAll(async () => {
      await engine?.idle();
      await workers?.close();
      await queues?.close();
      redis?.disconnect();
    });

    async function liveFlow(account: number, steps: object[], edges: object[]) {
      const { flow } = await seed(account, `Engine ${account}`);
      const path = `/v1/flows/${flow.id}`;
      const drafted = await put(account, flow.id, 1, { steps, edges });
      expect(drafted.statusCode, drafted.body).toBe(200);
      const saved = await call(account, 'PUT', `${path}/triggers`, { triggers: [{ trigger_key: 'NEW_MESSAGE' }] });
      expect(saved.statusCode, saved.body).toBe(200);
      const published = await publish(account, flow.id, saved.json().draft_revision);
      expect(published.statusCode, published.body).toBe(201);
      expect((await call(account, 'PATCH', `${path}/activation`, { active: true })).statusCode).toBe(200);
    }

    const message = (account: number, id: string, text: string): DispatchInput => ({
      accountId: account, conversationId: 500, contactId: 1, inboxId: 1, channel: 'web_chat', inboxChannelId: '1',
      language: 'en', message: { id, text, payload: null, attachments: [] }, contact: {}, mayStart: true,
    });
    const statuses = async (account: number) =>
      (await engine.conversationRuns(account, 500)).map((run) => run.status);
    const eventually = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(check()).toBe(true);
    };

    const ask = { id: 'ask', type: 'user_input', settings: { question: 'Name?', parameter: 'name', retry_count: 1, error_message: 'Again' } };
    const thanks = { id: 't', type: 'text', settings: { responses: [{ id: 'r', text: 'Thanks {{params.name}}', delay: 1 }] } };

    it('runs one message once, waits, and wakes a delayed reply through its job', async () => {
      await liveFlow(20, [{ id: 's', type: 'start' }, ask, thanks], [
        { id: '1', source: 's', target: 'ask' },
        { id: '2', source: 'ask', target: 't' },
      ]);
      const [a, b] = await Promise.all([
        engine.dispatch(message(20, 'm1', 'hi')),
        engine.dispatch(message(20, 'm1', 'hi')),
      ]);
      expect(b).toEqual(a);
      expect(a.status).toBe('handled');
      await engine.idle();
      expect(sent.map((m) => m.text)).toEqual(['Name?']);
      expect(await statuses(20)).toEqual(['waiting']);
      // Another workspace with the same conversation id sees none of it.
      expect(await statuses(21)).toEqual([]);

      await engine.dispatch(message(20, 'm2', 'Nour'));
      // The delayed text is sent by the BullMQ worker.
      await eventually(() => sent.some((m) => m.text === 'Thanks Nour'));
      await engine.idle();
      await eventually(() => sent.length === 2);
      expect(new Set(sent.map((m) => m.batchId)).size).toBe(2);
    });

    it('counts webhook requests of a key and remembers a used signature', async () => {
      const guard = createRedisWebhookGuard(redis);
      const id = randomUUID();
      const first = await guard.hit(id);
      // The second may turn between the two.
      expect([first + 1, 1]).toContain(await guard.hit(id));
      expect(await guard.claim(id, 5)).toBe(true);
      expect(await guard.claim(id, 5)).toBe(false);
      await guard.release(id);
      expect(await guard.claim(id, 5)).toBe(true);
    });

    it('lets one holder of a conversation lock in', async () => {
      const locks = createRedisLocks(redis);
      const first = await locks.acquire('live');
      expect(await locks.acquire('live')).toBeNull();
      await first!.release();
      const second = await locks.acquire('live');
      expect(second).not.toBeNull();
      await second!.release();
    });

    it('fires a due timer once, however many try', async () => {
      const store = new KyselyStore(handle.db);
      const timer = await store.setTimer({
        accountId: 20, conversationId: 500, runId: null, identifier: 'later', firesAt: new Date(Date.now() - 1_000),
      });
      expect((await store.pendingTimers(new Date())).map((t) => t.id)).toContain(timer.id);
      expect(await store.fireTimer(21, timer.id, new Date())).toBeUndefined();
      const fired = await Promise.all([1, 2, 3].map(() => store.fireTimer(20, timer.id, new Date())));
      expect(fired.filter(Boolean)).toHaveLength(1);
      // The sweeper's own queries are valid SQL.
      await expect(store.stalled(new Date(), new Date())).resolves.toBeInstanceOf(Array);
      await engine.sweep();
    });

    it('refuses a write from an older activation', async () => {
      const store = new KyselyStore(handle.db);
      const [run] = await engine.conversationRuns(20, 500);
      const saved = (await store.getRun(20, run.id))!;
      const older = await store.nextFence();
      const newer = await store.nextFence();
      await store.claim(20, [run.id], newer);
      expect(await store.saveRun(saved, older)).toBe(false);
      expect(await store.saveRun(saved, newer)).toBe(true);
    });

    const askFlow = (account: number) =>
      liveFlow(account, [{ id: 's', type: 'start' }, ask, thanks], [
        { id: '1', source: 's', target: 'ask' },
        { id: '2', source: 'ask', target: 't' },
      ]);

    it('takes a whole conversation from older activations before it is read', async () => {
      await askFlow(30);
      await engine.dispatch(message(30, 'm1', 'hi'));
      await engine.idle();
      const store = new KyselyStore(handle.db);
      const older = await store.nextFence();
      await store.claim(30, 500, await store.nextFence());
      const [run] = await store.activeRuns(30, 500);
      expect(await store.saveRun(run!, older)).toBe(false);
    });

    it('queues a message behind an older unread one', async () => {
      await askFlow(31);
      const locks = createRedisLocks(redis);
      const held = (await locks.acquire('31:c500'))!;
      const first = await engine.dispatch(message(31, 'm1', 'hi'));
      await engine.dispatch(message(31, 'm2', 'Ann'));
      await engine.idle();
      const store = new KyselyStore(handle.db);
      const [run] = await store.activeRuns(31, 500);
      Object.assign(run!, { status: 'cancelled', finishedAt: new Date() });
      expect(await store.saveRun(run!, await store.nextFence())).toBe(true);

      // No run is left, yet "Bob" must not start one ahead of "Ann".
      expect(await engine.dispatch(message(31, 'm3', 'Bob'))).toEqual(first);
      expect(await statuses(31)).toEqual(['cancelled']);
      await held.release();
      await engine.drive({ accountId: 31, conversationId: 500 });
      await eventually(() => sent.some((m) => m.text === 'Thanks Bob'));
    });

    it('keeps the order of each conversation, and sends once, when two processes take the messages in turn', async () => {
      const question = (id: string) => ({
        id, type: 'user_input', settings: { question: `${id}?`, parameter: id, retry_count: 0 },
      });
      const end = { id: 'end', type: 'text', settings: { responses: [{ id: 'r', text: '{{params.a}}{{params.b}}{{params.c}}', delay: 0 }] } };
      await liveFlow(33, [{ id: 's', type: 'start' }, question('a'), question('b'), question('c'), end], [
        { id: '1', source: 's', target: 'a' }, { id: '2', source: 'a', target: 'b' },
        { id: '3', source: 'b', target: 'c' }, { id: '4', source: 'c', target: 'end' },
      ]);
      const heard = new Map<number, string[]>();
      const batches: string[] = [];
      const second = { ...core, messages: async ({ conversationId, batchId, items }: Parameters<CoreClient['messages']>[0]) => {
        batches.push(batchId);
        for (const item of items) if (item.kind === 'text') heard.set(conversationId, [...(heard.get(conversationId) ?? []), item.text]);
      } };
      const process = () => new Engine({
        store: new KyselyStore(handle.db), locks: createRedisLocks(redis), core: second,
        scheduler: createScheduler(queues), http: { request: async () => ({ status: 200, headers: {}, body: '' }) },
      });
      const both = [process(), process()];
      const conversations = Array.from({ length: 25 }, (_, i) => 600 + i);
      await Promise.all(conversations.map(async (conversationId) => {
        // Nobody waits for the bot: each message follows the answer to the last request.
        for (const [n, text] of ['hi', '1', '2', '3'].entries()) {
          const answer = await both[(conversationId + n) % 2]!.dispatch({ ...message(33, `${conversationId}-${n}`, text), conversationId });
          expect(answer.status).toBe('handled');
        }
      }));
      await eventually(() => conversations.every((id) => heard.get(id)?.length === 4));
      await Promise.all(both.map((e) => e.idle()));
      for (const id of conversations) expect(heard.get(id)).toEqual(['a?', 'b?', 'c?', '123']);
      expect(new Set(batches).size).toBe(batches.length);
    });

    it('does not read a run that an event closed while the activation waited for it', async () => {
      await askFlow(34);
      await engine.dispatch(message(34, 'm1', 'hi'));
      await engine.idle();
      const store = new KyselyStore(handle.db);
      let taking!: ReturnType<KyselyStore['take']>;
      await handle.db.transaction().execute(async (trx) => {
        const closing = new KyselyStore(trx);
        const [run] = await closing.activeRuns(34, 500);
        Object.assign(run!, { status: 'cancelled', finishedAt: new Date() });
        expect(await closing.saveRun(run!, await closing.nextFence())).toBe(true);
        taking = store.take(34, 500, null, new Date());
        // It has read the run as waiting, and now waits for this row.
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      expect((await taking).runs).toEqual([]);
    });

    it('limits the rows of each table by itself', async () => {
      const { flow } = await seed(32, 'Tables');
      const row = (table_key: string, position: number) => ({
        account_id: 32, flow_id: String(flow.id), table_key, position, data: JSON.stringify({ position }),
      });
      await handle.db
        .insertInto('omni_flows.flow_table_rows')
        .values([...Array.from({ length: 1_005 }, (_, i) => row('a', i)), row('b', 1), row('b', 0)])
        .execute();
      const store = new KyselyStore(handle.db);
      const tables = await store.tableRows(32, flow.id, ['a', 'b', 'none'], new Date());
      expect(tables.a).toHaveLength(1_001);
      expect(tables.b).toEqual([{ position: 0 }, { position: 1 }]);
      expect(tables.none).toEqual([]);
    });

    it('keeps one release per run and message until it is answered, then purges it', async () => {
      const store = new KyselyStore(handle.db);
      const release = {
        accountId: 20, conversationId: 500, runId: randomUUID(), messageId: '41', reason: 'failed' as const,
      };
      const id = (await store.addRelease(release))!;
      expect(await store.addRelease(release)).toBeUndefined();
      expect(await store.pendingRelease(21, id)).toBeUndefined();
      expect(await store.pendingRelease(20, id)).toMatchObject({ ...release, id });
      expect(await store.stuckReleases(new Date(Date.now() + 1_000))).toHaveLength(1);
      await store.releaseDone(20, id);
      expect(await store.pendingRelease(20, id)).toBeUndefined();
      await store.purge(new Date(Date.now() + 1_000));
      expect(await count('omni_flows.flow_releases')).toBe(0);
      expect(await count('omni_flows.flow_inbox')).toBe(0);
    });

    it('tells omni-core which workspaces have an active flow', async () => {
      const told = new Map<number, boolean>();
      await createWorkspaceSync(handle.db, async (account, active) => void told.set(account, active)).all();
      expect(told.get(20)).toBe(true);
      expect(told.get(1)).toBe(false);
    });

    it('names the types of the live out-of-hours flows', async () => {
      const flow = await handle.db
        .selectFrom('omni_flows.flows')
        .select(['id', 'type'])
        .where('account_id', '=', 20)
        .where('active', '=', true)
        .where('live_version_id', 'is not', null)
        .executeTakeFirstOrThrow();
      await handle.db
        .insertInto('omni_flows.flow_triggers')
        .values({
          account_id: 20,
          flow_id: flow.id,
          trigger_key: 'SYSTEM_EVENT',
          trigger_value: 'out_of_working_hours',
          priority: 0,
        })
        .execute();
      const told = new Map<number, string[]>();
      await createWorkspaceSync(handle.db, async (account, _active, _timeout, types) => void told.set(account, types)).all();
      expect(told.get(20)).toEqual([flow.type]);
    });
  });
});
