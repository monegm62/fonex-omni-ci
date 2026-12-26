import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { usesFunction } from '../src/routes/functions.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb, expectTenantScoped, type Responder } from './helpers/fake-db.js';
import { graph, step } from './helpers/graph.js';

const SECRET = process.env['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] ?? 'omni-dev-flows-service-token-secret-0123456789';
const NOW = new Date('2026-12-22T10:00:00Z');
const row = {
  id: '4',
  account_id: '1',
  name: 'double',
  description: 'Twice a number',
  params_schema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] },
  call_function: 'log("in"); return args.n * 2;',
  language: 'javascript',
  created_at: NOW,
  updated_at: NOW,
};
const action = (code: string) => graph([step('a', 'action', { code })], []);

const answers =
  (overrides: Responder = () => undefined): Responder =>
  (query) => {
    const given = overrides(query);
    if (given) return given;
    if (query.sql.includes('count(*)')) return [{ total: '1' }];
    if (query.sql.includes('"omni_flows"."flows"')) return [];
    return [row];
  };

let close: (() => Promise<unknown>) | undefined;
afterEach(() => close?.());

async function studio(overrides?: Responder) {
  const fake = createFakeDb(answers(overrides));
  const { app, headersFor, audited } = await setupApp({ db: fake.db, config: { sandboxMode: 'local' } });
  close = () => app.close();
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, role: 'admin' | 'supervisor' = 'admin') =>
    app.inject({ method, url, headers: await headersFor(role, 1), payload });
  return { ...fake, app, call, audited };
}

const valid = { name: 'double', description: '', params_schema: row.params_schema, call_function: 'return 1' };

describe('functions CRUD', () => {
  it.each([
    ['GET', '/v1/functions'],
    ['POST', '/v1/functions'],
    ['GET', '/v1/functions/4'],
    ['PUT', '/v1/functions/4'],
    ['DELETE', '/v1/functions/4'],
    ['POST', '/v1/functions/4/run'],
  ] as const)('is for admins: %s %s', async (method, url) => {
    const { call, log } = await studio();
    expect((await call(method, url, method === 'GET' || method === 'DELETE' ? undefined : {}, 'supervisor')).statusCode).toBe(403);
    expect(log).toEqual([]);
  });

  it('lists without the code, scoped to the workspace', async () => {
    const { call, log } = await studio();
    const res = await call('GET', '/v1/functions?q=dou');
    expect(res.json()).toMatchObject({ total: 1, items: [{ id: 4, name: 'double' }] });
    expect(log.some((q) => q.sql.includes('"call_function"'))).toBe(false);
    expectTenantScoped(log, 1);
  });

  it('creates, reads and updates, and audits the names only', async () => {
    const { call, log, audited } = await studio();
    expect((await call('POST', '/v1/functions', valid)).statusCode).toBe(201);
    expect((await call('GET', '/v1/functions/4')).json()).toMatchObject({ id: 4, call_function: row.call_function });
    expect((await call('PUT', '/v1/functions/4', valid)).statusCode).toBe(200);
    expectTenantScoped(log, 1);
    expect(audited.map((a) => a.action)).toEqual(['flows.function.created', 'flows.function.updated']);
    expect(audited[0]).toMatchObject({ target_type: 'flows.function', target_id: '4', metadata: { name: 'double' } });
  });

  it('answers 409 to a name that is taken and 404 to a function of nobody', async () => {
    const taken = await studio((q) => {
      if (q.sql.startsWith('insert')) throw Object.assign(new Error('raw'), { code: '23505' });
      return undefined;
    });
    const res = await taken.call('POST', '/v1/functions', valid);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toBe('A function with this name already exists');

    const none = await studio(() => []);
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      expect((await none.call(method, '/v1/functions/4', method === 'PUT' ? valid : undefined)).statusCode).toBe(404);
    }
    expect((await none.call('POST', '/v1/functions/4/run', {})).statusCode).toBe(404);
  });

  const schema = (params_schema: object) => ({ ...valid, params_schema });
  it.each([
    [{ ...valid, name: 'two words' }, ''],
    [{ ...valid, name: 'constructor' }, 'reserved'],
    [{ ...valid, name: '__proto__' }, 'reserved'],
    [{ ...valid, call_function: '  ' }, 'Call function is required'],
    [schema({ type: 'string' }), 'Invalid schema: expected an object with properties'],
    [schema({ type: 'object' }), 'Invalid schema: expected an object with properties'],
    [schema({ type: 'object', properties: { a: { type: 'nope' } } }), 'Invalid schema:'],
    [schema({ type: 'object', properties: { a: { type: 'string', pattern: '(a+)+$' } } }), '"pattern" is not supported'],
    [schema({ type: 'object', properties: { a: { type: 'array', uniqueItems: true } } }), '"uniqueItems" is not supported'],
    [schema({ type: 'object', properties: {}, anyOf: [{ $ref: '#' }] }), '"$ref" is not supported'],
  ])('refuses %j', async (payload, message) => {
    const { call, log } = await studio();
    const res = await call('POST', '/v1/functions', payload);
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain(message);
    if (/Invalid schema|not supported/.test(message)) expect(res.json().error).toBe('invalid_schema');
    expect(log).toEqual([]);
  });

  it('allows a parameter that is only named like a keyword', async () => {
    const { call } = await studio();
    const res = await call('POST', '/v1/functions', schema({ type: 'object', properties: { pattern: { type: 'string' } } }));
    expect(res.statusCode).toBe(201);
  });
});

describe('a function that flows use', () => {
  const flows: Responder = (q) =>
    q.sql.includes('"omni_flows"."flows"')
      ? [
          { id: '7', name: 'Welcome', draft: action('await functions.double({ n: 1 })'), graph: null },
          { id: '8', name: 'Live only', draft: graph([], []), graph: action("await functions['double']({})") },
          { id: '9', name: 'Other', draft: action('await functions.doubled()'), graph: null },
        ]
      : undefined;

  it('is not deleted, and the answer names the flows', async () => {
    const { call, log, audited } = await studio(flows);
    const res = await call('DELETE', '/v1/functions/4');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: 'function_in_use',
      flows: [{ id: 7, name: 'Welcome' }, { id: 8, name: 'Live only' }],
    });
    expect(log.some((q) => q.sql.startsWith('delete'))).toBe(false);
    expect(audited).toEqual([]);
    expectTenantScoped(log, 1);
  });

  it('is not renamed either, but can be changed', async () => {
    const { call } = await studio(flows);
    expect((await call('PUT', '/v1/functions/4', { ...valid, name: 'triple' })).statusCode).toBe(409);
    expect((await call('PUT', '/v1/functions/4', valid)).statusCode).toBe(200);
  });

  it('is deleted when no flow uses it', async () => {
    const { call, log, audited } = await studio();
    expect((await call('DELETE', '/v1/functions/4')).statusCode).toBe(204);
    expect(audited.map((a) => a.action)).toEqual(['flows.function.deleted']);
    expectTenantScoped(log, 1);
  });

  it('is found in action code, condition code mode and groups', () => {
    const condition = (mode: string) => graph([step('c', 'condition', { mode, code: 'return functions?.f()' })], []);
    expect(usesFunction(condition('code'), 'f')).toBe(true);
    expect(usesFunction(condition('rows'), 'f')).toBe(false);
    const grouped = graph([step('g', 'grouped', {}, { steps: [step('a', 'action', { code: 'functions . f ()' })], edges: [] })], []);
    expect(usesFunction(grouped, 'f')).toBe(true);
    expect(usesFunction(action('myfunctions.f(); functions.ff()'), 'f')).toBe(false);
    expect(usesFunction(null, 'f')).toBe(false);
  });
});

describe('test run', () => {
  it('runs the stored code and answers with the result and the log', async () => {
    const { call, log } = await studio();
    const res = await call('POST', '/v1/functions/4/run', { args: { n: 4 } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: 8, logs: ['in'] });
    expectTenantScoped(log, 1);
  });

  it('checks the arguments', async () => {
    const { call } = await studio();
    const res = await call('POST', '/v1/functions/4/run', { args: { n: 'four' } });
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toBe('Invalid arguments: n must be number');
  });

  it('reports what the code did wrong', async () => {
    const { call } = await studio((q) =>
      q.sql.includes('functions') ? [{ ...row, call_function: 'log("x"); throw new Error("boom")' }] : undefined,
    );
    const res = await call('POST', '/v1/functions/4/run', { args: { n: 1 } });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: 'code_thrown', message: 'boom', logs: ['x'] });
  });
});

describe('POST /internal/v1/functions/:id/invoke', () => {
  const token = (claims: { iss?: string; aud?: string; account_id?: unknown; secret?: string; exp?: string | null } = {}) => {
    const jwt = new SignJWT({ account_id: claims.account_id ?? 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(claims.iss ?? 'omni-ai')
      .setAudience(claims.aud ?? 'omni-flows')
      .setIssuedAt();
    if (claims.exp !== null) jwt.setExpirationTime(claims.exp ?? '60s');
    return jwt.sign(new TextEncoder().encode(claims.secret ?? SECRET));
  };
  const invoke = async (app: Awaited<ReturnType<typeof studio>>['app'], bearer: string | null, payload: object) =>
    app.inject({
      method: 'POST',
      url: '/internal/v1/functions/4/invoke',
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      payload,
    });

  it('runs the function for the token\'s workspace', async () => {
    const { app, log } = await studio();
    const res = await invoke(app, await token(), { account_id: 1, args: { n: 2 } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: 4, logs: ['in'] });
    expectTenantScoped(log, 1);
  });

  it('gives the code who the customer is, apart from the arguments', async () => {
    const reads = { ...row, call_function: 'return $.context.customer.phone' };
    const { app } = await studio((q) => (q.sql.includes('"omni_flows"."functions"') ? [reads] : undefined));
    const context = { context: { contactId: 5, customer: { phone: '+15550100002', phone_proof: 'sender' } } };
    const res = await invoke(app, await token(), { account_id: 1, args: { n: 2 }, context });
    expect(res.json()).toMatchObject({ result: '+15550100002' });
  });

  it.each([
    ['no token', null],
    ['another issuer', { iss: 'omni-core' }],
    ['another audience', { aud: 'omni-core' }],
    ['another secret', { secret: 'x'.repeat(48) }],
    ['no expiry', { exp: null }],
    ['an expired token', { exp: '-1h' }],
    ['a workspace that is text', { account_id: '1' }],
  ])('refuses %s', async (_name, claims) => {
    const { app, log } = await studio();
    const res = await invoke(app, claims && (await token(claims)), { account_id: 1, args: { n: 2 } });
    expect(res.statusCode).toBe(401);
    expect(log).toEqual([]);
  });

  it('tells omni-ai what a function takes, never its code', async () => {
    const { app, log } = await studio();
    const read = async (account: number, bearer: string) =>
      app.inject({ url: `/internal/v1/functions/4?account_id=${account}`, headers: { authorization: `Bearer ${bearer}` } });
    const res = await read(1, await token());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: 4, name: 'double', description: 'Twice a number', params_schema: row.params_schema });
    expectTenantScoped(log, 1);
    expect((await read(2, await token())).statusCode).toBe(403);
    expect((await read(1, await token({ iss: 'omni-core' }))).statusCode).toBe(401);
  });

  it('refuses a browser token and another workspace in the body', async () => {
    const { app, log } = await studio();
    expect((await invoke(app, await token(), { account_id: 2, args: {} })).statusCode).toBe(403);
    expect(log).toEqual([]);
  });
});
