/** S3: publish, the version list, one version, restore. */
import { describe, expect, it } from 'vitest';
import type { OmniRole } from '../src/auth.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';
import { around, edge, step, graph } from './helpers/graph.js';

const NOW = new Date('2026-12-22T10:00:00Z');
const draft = around('api', { url: 'https://example.com', method: 'POST', headers: [{ id: 'h', key: 'Authorization', value: 'Bearer SEEN' }] });
const flow = {
  id: '7', account_id: '1', category_id: '3', category_name: 'Sales', name: 'Welcome', description: '',
  type: 'web_chat', version_label: '2.1', active: false, source: 'studio',
  draft, draft_configurations: { greeting: 'hi' }, draft_configuration_schema: [{ key: 'greeting', type: 'text' }],
  draft_translations: { en: { a: 'b' } }, draft_revision: 4, live_version_id: null, last_run_at: null, created_at: NOW, updated_at: NOW,
};
const stored = {
  id: '31', number: 3, version_label: '2.1', published_by: '101', published_at: NOW,
  graph: draft, configuration_schema: [], configurations: { request: { Authorization: 'CONFIG-SEEN' } }, translations: {}, triggers: [],
};
const trigger = { trigger_key: 'NEW_MESSAGE', trigger_value: '', priority: 1 };

const answers = (overrides: Responder): Responder => (q) => {
  const given = overrides(q);
  if (given) return given;
  if (q.sql.includes('count(*)')) return [{ total: '1' }];
  if (q.sql.includes('max(')) return [{ last: 2 }];
  if (q.sql.includes('"omni_flows"."flow_versions"')) return [stored];
  if (q.sql.includes('"omni_flows"."flow_triggers"')) return [trigger];
  if (q.sql.includes('"omni_flows"."flows"')) return [flow];
  return [];
};

type Method = 'GET' | 'POST';
async function studio(overrides: Responder = () => undefined) {
  const fake = createFakeDb(answers(overrides));
  const { app, headersFor, audited } = await setupApp({ db: fake.db });
  const call = async (method: Method, url: string, payload?: object, role: OmniRole = 'admin') =>
    app.inject({ method, url, headers: await headersFor(role, 1), payload });
  return { ...fake, call, audited };
}
const none = (fragment: string): Responder => (q) => (q.sql.includes(fragment) ? [] : undefined);

const PUBLISH = '/v1/flows/7/publish';
const RESTORE = '/v1/flows/7/versions/3/restore';

describe('roles', () => {
  it.each<[Method, string, object?]>([
    ['POST', PUBLISH, { draft_revision: 4 }],
    ['POST', RESTORE, { draft_revision: 4 }],
  ])('%s %s is admin only', async (method, url, body) => {
    const { call, log } = await studio();
    expect((await call(method, url, body, 'supervisor')).statusCode).toBe(403);
    expect(log).toEqual([]);
  });

  it.each(['/v1/flows/7/versions', '/v1/flows/7/versions/3'])('GET %s: supervisor yes, agent no', async (url) => {
    const { call, log } = await studio();
    expect((await call('GET', url, undefined, 'agent')).statusCode).toBe(403);
    expect(log).toEqual([]);
    const res = await call('GET', url, undefined, 'supervisor');
    expect(res.statusCode, res.body).toBe(200);
    expectTenantScoped(log, 1);
  });
});

describe('publish', () => {
  it('copies the draft and triggers into the next version and makes it live', async () => {
    const { call, log, audited } = await studio();
    const res = await call('POST', PUBLISH, { draft_revision: 4, activate: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ id: 31, number: 3, version_label: '2.1', flow: { id: 7, draft_revision: 4 } });
    expectTenantScoped(log, 1);
    // Everything, the answer included, happens under the row lock in one transaction.
    expect(log.every((q) => q.inTransaction)).toBe(true);
    expect(log[0].sql).toMatch(/for update$/);

    const insert = log.find((q) => q.sql.startsWith('insert'))!;
    expect(insert.params).toEqual(expect.arrayContaining([3, '2.1', JSON.stringify(draft), JSON.stringify([trigger]), 101]));
    const update = log.find((q) => q.sql.startsWith('update'))!;
    expect(update.sql).toContain('"live_version_id"');
    expect(update.sql).toContain('"active"');
    expect(update.sql).toMatch(/where .*"draft_revision" = \$/);
    expect(audited).toMatchObject([{ action: 'flows.flow.published', target_id: '7', metadata: { number: 3 } }]);
  });

  it('warns when a flow that answers new messages has no way to a person', async () => {
    const warnings = async (steps: object[], triggers: object[] = [trigger]) => {
      const given = { ...flow, draft: graph([step('s', 'start'), ...steps], steps.map((s, i) => edge(['s', 'n'][i], (s as { id: string }).id))) };
      const { call } = await studio((q) => {
        if (q.sql.includes('"omni_flows"."flow_triggers"')) return triggers;
        return q.sql.includes('"omni_flows"."flows"') && !q.sql.includes('max(') ? [given] : undefined;
      });
      const res = await call('POST', PUBLISH, { draft_revision: 4 });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().warnings;
    };
    const ask = step('n', 'user_input', { question: 'Name?', parameter: 'name' });

    expect(await warnings([ask])).toEqual(['no_way_to_person']);
    expect(await warnings([ask], [])).toEqual([]);
    expect(await warnings([ask, step('h', 'action', { handover: true })])).toEqual([]);
  });

  it('leaves activation alone unless asked', async () => {
    const { call, log } = await studio();
    expect((await call('POST', PUBLISH, { draft_revision: 4, activate: false })).statusCode).toBe(201);
    expect(log.find((q) => q.sql.startsWith('update'))!.sql).not.toContain('"active" =');
  });

  it('answers 409 when stale, 404 when foreign, and writes and audits nothing', async () => {
    for (const [overrides, body, status] of [
      [() => undefined, { draft_revision: 3 }, 409],
      [none('"omni_flows"."flows"'), { draft_revision: 4 }, 404],
      [none('update "omni_flows"."flows"'), { draft_revision: 4 }, 409],
    ] as Array<[Responder, object, number]>) {
      const { call, audited } = await studio(overrides);
      const res = await call('POST', PUBLISH, body);
      expect(res.statusCode, res.body).toBe(status);
      expect(audited).toEqual([]);
    }
  });

  it('writes no version when there are problems', async () => {
    const unfinished = { ...flow, draft: graph([step('s', 'start')], []) };
    const { call, log, audited } = await studio((q) => (q.sql.startsWith('select') && q.sql.includes('"omni_flows"."flows"') ? [unfinished] : undefined));
    const res = await call('POST', PUBLISH, { draft_revision: 4 });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: 'flow_format_error', problems: [{ step_id: 's', field: 'edges', code: 'not_connected' }] });
    expect(log.some((q) => q.sql.startsWith('insert') || q.sql.startsWith('update'))).toBe(false);
    expect(audited).toEqual([]);
  });

  it.each([{}, { draft_revision: '4' }, { draft_revision: 4, activate: 'yes' }, { draft_revision: 4, number: 9 }])(
    'refuses the body %j',
    async (body) => {
      const { call, log } = await studio();
      expect((await call('POST', PUBLISH, body)).statusCode).toBe(422);
      expect(log).toEqual([]);
    },
  );
});

describe('versions', () => {
  it('lists newest first, without graphs', async () => {
    const { call, log } = await studio();
    const res = await call('GET', '/v1/flows/7/versions?page=2&per_page=10');
    expect(res.json()).toMatchObject({ total: 1, page: 2, per_page: 10, items: [{ id: 31, number: 3, published_by: 101 }] });
    const select = log.find((q) => q.sql.includes('order by'))!;
    expect(select.sql).toContain('order by "number" desc');
    expect(select.sql).not.toContain('"graph"');
    expect((await call('GET', '/v1/flows/7/versions?page=0')).statusCode).toBe(422);
  });

  it('answers 404 for another workspace’s flow or a missing version', async () => {
    const foreign = await studio(none('"omni_flows"."flows"'));
    expect((await foreign.call('GET', '/v1/flows/7/versions')).statusCode).toBe(404);
    const missing = await studio(none('"omni_flows"."flow_versions"'));
    expect((await missing.call('GET', '/v1/flows/7/versions/3')).statusCode).toBe(404);
    expect((await missing.call('POST', RESTORE, { draft_revision: 4 })).statusCode).toBe(404);
  });

  it.each(['0', 'x', '2147483648', '999999999999999999'])('has no version %s', async (number) => {
    const { call } = await studio();
    expect((await call('GET', `/v1/flows/7/versions/${number}`)).statusCode).toBe(404);
  });

  it('masks secret headers for supervisors only', async () => {
    const { call } = await studio();
    const supervisor = await call('GET', '/v1/flows/7/versions/3', undefined, 'supervisor');
    expect(supervisor.body).not.toContain('SEEN');
    expect(supervisor.json().graph.steps[1].settings.headers[0].value).toBe('••••');
    const admin = await call('GET', '/v1/flows/7/versions/3');
    expect(admin.body).toContain('Bearer SEEN');
    expect(admin.json()).toMatchObject({ id: 31, number: 3 });
  });
});

describe('restore', () => {
  it('copies the version into the draft and bumps the revision', async () => {
    const { call, log, audited } = await studio();
    const res = await call('POST', RESTORE, { draft_revision: 4 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().id).toBe(7);
    expectTenantScoped(log, 1);
    expect(log.every((q) => q.inTransaction)).toBe(true);
    const update = log.find((q) => q.sql.startsWith('update'))!;
    expect(update.sql).toContain('"draft_revision" = "draft_revision" + ');
    expect(update.sql).not.toContain('live_version_id');
    expect(update.params).toContain(JSON.stringify(stored.graph));
    expect(audited).toMatchObject([{ action: 'flows.flow.version_restored', metadata: { number: 3 } }]);
  });

  it('answers 409 when stale', async () => {
    const { call, log, audited } = await studio();
    expect((await call('POST', RESTORE, { draft_revision: 3 })).statusCode).toBe(409);
    expect(log.some((q) => q.sql.startsWith('update'))).toBe(false);
    expect(audited).toEqual([]);
  });

  it('does not strand table rows', async () => {
    const table = { key: 'offers', type: 'table', columns: [{ name: 'T', key: 't', type: 'text' }] };
    const { call, log } = await studio((q) => {
      if (q.sql.includes('flow_table_rows')) return [{ table_key: 'offers' }];
      if (q.sql.startsWith('select') && q.sql.includes('"omni_flows"."flows"')) return [{ ...flow, draft_configuration_schema: [table] }];
      return undefined;
    });
    const res = await call('POST', RESTORE, { draft_revision: 4 });
    expect(res.json().error).toBe('table_has_rows');
    expect(log.some((q) => q.sql.startsWith('update'))).toBe(false);
  });
});
