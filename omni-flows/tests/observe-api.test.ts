/** Design 10, S7: the run audit, the Debug Console and Test over HTTP. */
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { createDebugSessions, type DebugSessions } from '../src/observe/sessions.js';
import { setupApp } from './helpers/auth.js';
import { createWorld } from './helpers/engine-world.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';
import { edge, graph, step, uid } from './helpers/graph.js';

const SECRET = process.env['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] ?? 'omni-dev-flows-service-token-secret-0123456789';
const RUN = '6f1a2c10-0000-4000-8000-000000000001';
const KEY = 'abcdefgh12345678';
const AT = new Date('2026-12-22T09:00:00.000Z');

const runRow = {
  id: RUN, flow_id: '11', flow_name: 'Welcome', conversation_id: '501', status: 'completed', executed_steps: 3,
  duration_ms: 2350, error_type: null, error_message: `refused Bearer ${KEY}`, started_at: AT, finished_at: AT,
  platform: 'web_chat',
};
const stepRow = {
  ordinal: 1, step_id: 'a', step_type: 'api', block_name: 'Get', event: 'end', step_status: 'EXCUTED',
  input_excerpt: null, output_excerpt: { headers: { Authorization: 'plain-old-row' } }, duration_ms: 5, created_at: AT,
};
const ask = graph(
  [step('s', 'start'), step('q', 'user_input', { question: 'Name?', parameter: 'name' })],
  [edge('s', 'q')],
);
const speak = graph(
  [step('s', 'start'), step('t', 'text', { responses: [{ id: uid(1), text: `Bearer ${KEY}`, delay: 0 }] })],
  [edge('s', 't')],
);
const draftRow = (draft: unknown) => ({
  id: '11', type: 'web_chat', draft, draft_configurations: {}, draft_configuration_schema: [], draft_translations: {},
});

const answers =
  (draft: unknown = ask): Responder =>
  ({ sql }) => {
    if (sql.includes('"draft"')) return [draftRow(draft)];
    if (sql.includes('count(')) return [{ n: '41' }];
    if (sql.includes('"flow_run_steps"')) return [stepRow];
    if (sql.includes('"flow_runs"')) return [runRow];
    return [];
  };

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function setup(draft: unknown = ask, respond: Responder = answers(draft)) {
  const fake = createFakeDb(respond);
  const world = createWorld({ flows: [] });
  const sessions: DebugSessions = createDebugSessions(world.deps);
  const engine = { dispatch: world.engine.dispatch.bind(world.engine), event: async () => {}, conversationRuns: async () => [] };
  const { app, headersFor } = await setupApp({ db: fake.db, debugSessions: sessions, engine });
  close = () => app.close();
  type Role = 'admin' | 'supervisor' | 'agent';
  const call = async (method: 'GET' | 'POST', url: string, payload?: object, role: Role = 'admin', account = 1) =>
    app.inject({ method, url, headers: await headersFor(role, account), payload });
  return { ...fake, world, sessions, app, call, headersFor };
}

const events = (body: string) =>
  body
    .split('\n\n')
    .filter((block) => block.startsWith('event:'))
    .map((block) => {
      const [name, data] = block.split('\n');
      return [name!.slice(7), JSON.parse(data!.slice(6)) as Record<string, unknown>] as const;
    });

describe('the run audit', () => {
  it('lists live runs of the workspace, filtered and paged', async () => {
    const s = await setup();
    const res = await s.call(
      'GET',
      '/v1/flow-runs?q=501&flow_id=11&status=waiting&failed=true&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z&page=2',
      undefined,
      'supervisor',
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      items: [{
        id: RUN, flow_id: 11, flow_name: 'Welcome', conversation_id: 501, platform: 'web_chat', status: 'completed',
        executed_steps: 3, duration_ms: 2350, error_type: null, error_message: 'refused Bearer ••••',
        started_at: AT.toISOString(), finished_at: AT.toISOString(),
      }],
      total: 41, page: 2, per_page: 20,
    });
    expectTenantScoped(s.log, 1);
    const list = s.log.find((q) => q.sql.includes('order by'))!;
    expect(list.sql).toContain('"r"."mode" = ');
    expect(list.sql).toContain('"r"."started_at" < ');
    // `failed` wins over `status`.
    expect(list.params).toContain('failed');
    expect(list.params).not.toContain('waiting');
    expect(list.sql).toContain('order by "r"."started_at" desc, "r"."id" desc');
  });

  it('bounds a page and refuses what it does not know', async () => {
    const s = await setup();
    const res = await s.call('GET', '/v1/flow-runs?per_page=100000');
    expect(res.json().per_page).toBe(200);
    for (const bad of ['mode=debug', 'status=done', 'from=yesterday', 'flow_id=x', 'page=0', `q=${'x'.repeat(121)}`]) {
      expect((await s.call('GET', `/v1/flow-runs?${bad}`)).statusCode, bad).toBe(422);
    }
  });

  it('shows one run with a page of masked steps', async () => {
    const s = await setup();
    const res = await s.call('GET', `/v1/flow-runs/${RUN}?steps_page=3`, undefined, 'supervisor');
    expect(res.json()).toMatchObject({
      id: RUN, steps_total: 41, steps_page: 3, steps_per_page: 200,
      steps: [{ ordinal: 1, step_id: 'a', event: 'end', step_status: 'EXCUTED', input: null,
        output: { headers: { Authorization: '••••' } }, duration_ms: 5, created_at: AT.toISOString() }],
    });
    expect(res.body).not.toContain(KEY);
    expectTenantScoped(s.log, 1);
    expect(s.log.find((q) => q.sql.includes('"flow_run_steps"'))!.params).toEqual(expect.arrayContaining([200, 400]));
  });

  it('answers 404 for a run that is not there, or an id that is none', async () => {
    const s = await setup(ask, () => []);
    expect((await s.call('GET', `/v1/flow-runs/${RUN}`)).statusCode).toBe(404);
    expect((await s.call('GET', '/v1/flow-runs/17')).statusCode).toBe(404);
  });

  it.each([
    ['GET', '/v1/flow-runs', 'agent'],
    ['GET', `/v1/flow-runs/${RUN}`, 'agent'],
    ['POST', '/v1/flows/11/debug', 'agent'],
    ['POST', '/v1/flows/11/debug', 'supervisor'],
    ['POST', `/v1/flow-runs/${RUN}/messages`, 'supervisor'],
    ['POST', `/v1/flow-runs/${RUN}/messages`, 'agent'],
  ] as const)('refuses %s %s to the role %s', async (method, url, role) => {
    const s = await setup();
    const res = await s.call(method, url, method === 'POST' ? { mode: 'test', text: 'x' } : undefined, role);
    expect(res.statusCode).toBe(403);
    expect(s.log).toEqual([]);
  });
});

describe('the internal run endpoint, for the Inbox', () => {
  const token = () =>
    new SignJWT({ account_id: 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('omni-core')
      .setAudience('omni-flows')
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(new TextEncoder().encode(SECRET));
  const url = `/internal/v1/conversations/501/runs/${RUN}?account_id=1`;

  it('asks for the run of that account and that conversation', async () => {
    const s = await setup();
    const res = await s.app.inject({ url, headers: { authorization: `Bearer ${await token()}` } });
    expect(res.json()).toMatchObject({ id: RUN, steps_total: 41 });
    const run = s.log.find((q) => q.sql.includes('"r"."id" = '))!;
    expect(run.sql).toContain('"r"."conversation_id" = ');
    expect(run.params).toContain(501);
    expectTenantScoped(s.log, 1);
  });

  it('takes no user token and no other account', async () => {
    const s = await setup();
    expect((await s.app.inject({ url, headers: await s.headersFor('admin', 1) })).statusCode).toBe(401);
    const other = url.replace('account_id=1', 'account_id=2');
    const res = await s.app.inject({ url: other, headers: { authorization: `Bearer ${await token()}` } });
    expect(res.statusCode).toBe(403);
  });
});

describe('debug and test', () => {
  it('streams a test run, unbuffered and masked', async () => {
    const s = await setup(speak);
    const res = await s.call('POST', '/v1/flows/11/debug', { mode: 'test', event: null });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['x-accel-buffering']).toBe('no');
    const got = events(res.body);
    expect(got[0]![0]).toBe('run');
    expect(got.map(([name]) => name)).toEqual(expect.arrayContaining(['step', 'message']));
    expect(got.at(-1)).toEqual(['end', { status: 'completed', reason: 'finished', error_type: null, error_message: null }]);
    expect(res.body).not.toContain(KEY);
    expect(s.world.sent).toEqual([]);
    expectTenantScoped(s.log, 1);
  });

  it('answers 422 with the problems of an unfinished draft, and starts nothing', async () => {
    const s = await setup(graph([step('s', 'start'), step('t', 'text', { responses: [] })], [edge('s', 't')]));
    const res = await s.call('POST', '/v1/flows/11/debug', { mode: 'debug' });
    expect(res.statusCode).toBe(422);
    expect(res.json().problems).toEqual(expect.arrayContaining([expect.objectContaining({ step_id: 't' })]));
    expect(s.world.store.runs).toEqual([]);
  });

  it('takes replies from the person who started the run, and stops it when the stream closes', async () => {
    const s = await setup();
    await s.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = s.app.server.address() as { port: number };
    const stop = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/v1/flows/11/debug`, {
      method: 'POST',
      headers: { ...(await s.headersFor('admin', 1)), 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'debug' }),
      signal: stop.signal,
    });
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('event: message')) text += new TextDecoder().decode((await reader.read()).value);
    const runId = events(text)[0]![1]['run_id'] as string;
    const reply = (account: number) => s.call('POST', `/v1/flow-runs/${runId}/messages`, { text: 'x'.repeat(4_001) }, 'admin', account);
    expect((await reply(1)).statusCode).toBe(422);
    expect((await s.call('POST', `/v1/flow-runs/${runId}/messages`, { text: 'hi', payload: null }, 'admin', 2)).statusCode).toBe(404);
    expect(s.world.store.runs[0]!.status).toBe('waiting');

    stop.abort();
    await expect.poll(() => s.world.store.runs[0]!.status).toBe('cancelled');
    expect((await s.call('POST', `/v1/flow-runs/${runId}/messages`, { text: 'hi' })).statusCode).toBe(404);
    // fetch opens a spare connection after an abort, which close() would wait for.
    s.app.server.closeAllConnections();
  });

  it('closes open streams when the server stops', async () => {
    const s = await setup();
    await s.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = s.app.server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/v1/flows/11/debug`, {
      method: 'POST',
      headers: { ...(await s.headersFor('admin', 1)), 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'debug' }),
    });
    const whole = res.text();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await s.app.close();
    expect(events(await whole).at(-1)![1]).toMatchObject({ reason: 'aborted', status: 'cancelled' });
  });

  it('answers 204 to a reply', async () => {
    const s = await setup();
    const runId = (await s.sessions.start({
      accountId: 1, userId: 101, mode: 'debug', event: null, emit: () => {}, closed: () => {},
      version: { id: 0, flowId: 11, flowType: 'web_chat', graph: ask as never, configurations: {}, configurationSchema: [], translations: {} },
    }))!;
    await s.sessions.idle();
    expect((await s.call('POST', `/v1/flow-runs/${runId}/messages`, { text: 'Sam' })).statusCode).toBe(204);
  });
});
