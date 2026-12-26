import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { exportPerson, purgePerson } from '../src/privacy/person.js';
import { createWorld } from './helpers/engine-world.js';
import { createFakeDb, expectTenantScoped } from './helpers/fake-db.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const RUN = '0f0f0f0f-0000-4000-8000-000000000001';
const at = new Date('2026-12-22T10:00:00Z');

const respond = ({ sql }: { sql: string }) => {
  if (sql.startsWith('select') && sql.includes('"flow_run_steps"')) {
    return [{ run_id: RUN, block_name: 'Ask', step_type: 'text', event: 'reply', input_excerpt: { said: 'I am Mona' }, output_excerpt: { api_key: 'k' } }];
  }
  if (sql.startsWith('select') && sql.includes('"flow_runs"')) {
    return [{ id: RUN, name: 'Welcome', conversation_id: '7', status: 'completed', context: { params: { name: 'Mona' } }, started_at: at }];
  }
  return [];
};

describe('export and erase of one person', () => {
  it('keeps every statement inside the company', async () => {
    const { db, log } = createFakeDb(respond);
    await purgePerson(db, 5, [7], [70]);
    await exportPerson(db, 5, [7], RUN);
    expect(log.length).toBeGreaterThan(5);
    for (const query of log) {
      expect(query.sql).toMatch(/"account_id" = \$\d+/);
      expect(query.params, query.sql).toContain(5);
    }
    expectTenantScoped(log.filter((q) => q.sql.startsWith('update')), 5);
  });

  it('touches nothing without a conversation or a message', async () => {
    const { db, log } = createFakeDb(respond);
    expect(await purgePerson(db, 5, [], [])).toBe(true);
    expect(await exportPerson(db, 5, [], null)).toEqual({ items: [], next: null });
    expect(log).toEqual([]);
  });

  it('exports the values and steps of the runs, without credentials', async () => {
    const { db } = createFakeDb(respond);
    const page = await exportPerson(db, 5, [7], null);
    expect(page).toEqual({
      items: [
        {
          kind: 'flow_run',
          conversation_id: 7,
          at: at.toISOString(),
          data: {
            flow: 'Welcome',
            status: 'completed',
            values: { params: { name: 'Mona' } },
            steps: [{ block: 'Ask', type: 'text', event: 'reply', input: { said: 'I am Mona' }, output: { api_key: '••••' } }],
          },
        },
      ],
      next: null,
    });
  });

  it('answers only omni-core, and only for the company of its token', async () => {
    const { db } = createFakeDb(respond);
    const app = buildApp({ engine: createWorld({ flows: [] }).engine, db, config: { omniFlowsServiceTokenSecret: SECRET } });
    const call = async (path: string, issuer: string, payload: object) => {
      const token = await new SignJWT({ account_id: 1 })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(issuer)
        .setAudience('omni-flows')
        .setIssuedAt()
        .setExpirationTime('1m')
        .sign(new TextEncoder().encode(SECRET));
      return app.inject({ method: 'POST', url: `/internal/v1/privacy/${path}`, payload, headers: { authorization: `Bearer ${token}` } });
    };
    const mine = { account_id: 1, conversation_ids: [7] };
    expect((await call('purge', 'omni-core', { ...mine, message_ids: [70] })).json()).toEqual({ done: true });
    expect((await call('export', 'omni-core', mine)).json().items).toHaveLength(1);
    for (const path of ['purge', 'export']) {
      expect((await call(path, 'omni-ai', mine)).statusCode).toBe(401);
      expect((await call(path, 'omni-core', { ...mine, account_id: 2 })).statusCode).toBe(403);
      expect((await call(path, 'omni-core', { account_id: 1 })).statusCode).toBe(422);
    }
    await app.close();
  });

  it('names every table of omni-flows in the privacy data map', () => {
    const map = JSON.parse(
      readFileSync(new URL('../../chatwoot/engines/omni_core/config/privacy/data_map.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const schema = readFileSync(new URL('../src/db/schema.ts', import.meta.url), 'utf8');
    const tables = [...schema.matchAll(/'(omni_flows\.\w+)':/g)].map((match) => match[1]!);
    expect(tables.length).toBeGreaterThan(10);
    expect(Object.keys(map).filter((name) => name.startsWith('omni_flows.')).sort()).toEqual(tables.sort());
  });
});
