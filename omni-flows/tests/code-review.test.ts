/** Findings of the security review of the sandbox, one group each. */
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CodeThrownError, createCodeRunner } from '../src/code/index.js';
import { WorkerPool, DEFAULT_LIMITS } from '../src/code/pool.js';
import { argumentsError, schemaError } from '../src/code/schema.js';
import { serviceAccountId } from '../src/code/service-auth.js';
import { PublicOnlyHttpClient } from '../src/net.js';
import { setupApp } from './helpers/auth.js';
import { createFakeDb } from './helpers/fake-db.js';

describe('schema keywords are allowed by position', () => {
  const bad = { type: 'string', pattern: '(a+)+$' };
  it.each([
    ['dependencies', { dependencies: { properties: bad } }],
    ['dependencies patternProperties', { dependencies: { properties: { patternProperties: {} } } }],
    ['dependentSchemas', { dependentSchemas: { properties: bad } }],
    ['if/then', { if: { type: 'object' }, then: bad }],
    ['items', { properties: { a: { type: 'array', items: bad } } }],
    ['a list of items', { properties: { a: { type: 'array', items: [bad] } } }],
    ['additionalProperties', { additionalProperties: bad }],
    ['anyOf', { anyOf: [{ properties: { a: bad } }] }],
    ['not', { not: bad }],
  ])('refuses what hides under %s', (_where, extra) => {
    expect(schemaError({ type: 'object', properties: {}, ...extra })).toMatch(/is not supported/);
  });

  it('keeps the ordinary keywords, and does not read values as keywords', () => {
    expect(
      schemaError({
        type: 'object',
        title: 'T',
        required: ['a'],
        additionalProperties: false,
        properties: {
          a: { type: 'string', minLength: 1, maxLength: 5, enum: ['x'], default: 'x', description: 'd' },
          pattern: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 9 }, maxItems: 3 },
          c: { anyOf: [{ type: 'null' }, { const: { pattern: 1 } }], examples: [{ $ref: 'text' }] },
        },
      }),
    ).toBeNull();
  });

  it('bounds the arguments before validating them', () => {
    const schema = { type: 'object', properties: { a: { type: 'array' } } };
    expect(argumentsError(schema, { a: new Array(1_000).fill(1) })).toBeNull();
    expect(argumentsError(schema, { a: new Array(1_001).fill(1) })).toBe('Invalid arguments: an array is too long');
    expect(argumentsError(schema, { b: { c: [new Array(1_001).fill(1)] } })).toContain('too long');
    expect(argumentsError(schema, { a: 'x'.repeat(70_000) })).toBe('Invalid arguments: they are too large');
  });
});

describe('http() after the run', () => {
  const held: AbortSignal[] = [];
  const http = new PublicOnlyHttpClient({
    resolver: async () => ['93.184.216.34'],
    transport: (req) =>
      new Promise((_resolve, reject) => {
        held.push(req.signal!);
        req.signal!.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  });
  const sandbox = createCodeRunner({ sandbox: 'local', size: 4, http, limits: { wallMs: 3_000 } });
  afterAll(() => sandbox.close());
  // The loop gives the host time to send them before the run is over.
  const fire = (n: number) =>
    `for (let i = 0; i < ${n}; i++) http("https://api.example.com/"); for (let i = 0; i < 5e7; i++); return 1`;

  it('is aborted when the run ends', async () => {
    await expect(sandbox.forAccount(1).runAction(fire(3), {})).resolves.toMatchObject({ result: 1 });
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
    expect(held.every((signal) => signal.aborted)).toBe(true);
  });

  it('is aborted when the run is stopped', async () => {
    held.length = 0;
    await expect(sandbox.forAccount(1).runAction('await http("https://api.example.com/")', {})).rejects.toThrow(
      'too long',
    );
    expect(held.map((signal) => signal.aborted)).toEqual([true]);
  }, 20_000);

  it('has a limit per workspace on requests in flight', async () => {
    held.length = 0;
    const out = await sandbox
      .forAccount(2)
      .runAction(
        'const all = Array.from({ length: 15 }, () => http("https://api.example.com/").then(() => "sent", (e) => e.message));' +
          'return Promise.race([Promise.all(all.slice(10)), new Promise(() => {})])',
        {},
      );
    expect(out.result).toEqual(Array(5).fill('http(): too many requests at once'));
    expect(held.length).toBeLessThanOrEqual(10);
  });
});

describe('a worker process', () => {
  it('serves one workspace only', async () => {
    const pool = new WorkerPool({ sandbox: 'local', size: 2, limits: DEFAULT_LIMITS, log: () => undefined });
    const processes = () => [...(pool as unknown as { all: Set<{ link: object }> }).all].map((w) => w.link);
    const run = (account: number) =>
      pool.run(account, { code: 'return 1', context: '{}', args: '{}' }, async () => ({ ok: true, value: null }));
    await run(1);
    const [first] = processes();
    await run(1);
    expect(processes()).toHaveLength(1);
    expect(processes()[0]).toBe(first);
    await run(2);
    const two = processes();
    expect(two.includes(first!)).toBe(true); // there was room, so workspace 1 keeps its own
    await run(3);
    expect(processes()).toHaveLength(2);
    expect(two.filter((link) => processes().includes(link))).toHaveLength(1);
    pool.close();
  }, 20_000);
});

describe('the worker answer', () => {
  const sandbox = createCodeRunner({
    sandbox: 'local',
    functions: async () => ({
      params_schema: { type: 'object', properties: {} },
      call_function: 'Object.prototype.toJSON = () => null; return 1',
    }),
  });
  afterAll(() => sandbox.close());

  it.each(['null', '1', '"x"', '({ ok: "yes" })', '[]'])('is checked when toJSON makes it %s', async (value) => {
    const run = sandbox.forAccount(1).runAction(`Object.prototype.toJSON = () => ${value}; return 1`, {});
    await expect(run).rejects.toThrow(new CodeThrownError('The code gave no answer'));
  });

  it('is checked for a nested function too', async () => {
    await expect(sandbox.forAccount(1).runAction('await functions.f()', {})).rejects.toThrow(
      'f: The code gave no answer',
    );
  });

  it('gives params that are an object, whatever toJSON says', async () => {
    const out = await sandbox.forAccount(1).runAction('$.params.toJSON = () => 5; return 1', {});
    expect(out.params).toEqual({});
  });
});

describe('a service token', () => {
  const secret = 'x'.repeat(48);
  const sign = (issuedAgo: number) =>
    new SignJWT({ account_id: 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('omni-ai')
      .setAudience('omni-flows')
      .setIssuedAt(Math.floor(Date.now() / 1000) - issuedAgo)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));

  it('is refused when it is older than five minutes', async () => {
    expect(await serviceAccountId(`Bearer ${await sign(60)}`, secret, 'omni-ai')).toBe(1);
    expect(await serviceAccountId(`Bearer ${await sign(600)}`, secret, 'omni-ai')).toBeNull();
  });
});

describe('a test run', () => {
  it('is audited, whether the code worked or not', async () => {
    const row = {
      id: '4',
      name: 'f',
      description: '',
      params_schema: { type: 'object', properties: {} },
      call_function: 'throw new Error("no")',
    };
    const { db } = createFakeDb(() => [row]);
    const { app, headersFor, audited } = await setupApp({ db, config: { sandboxMode: 'local' } });
    const headers = await headersFor('admin', 1);
    const res = await app.inject({ method: 'POST', url: '/v1/functions/4/run', headers, payload: {} });
    expect(res.statusCode).toBe(422);
    expect(audited).toMatchObject([
      { action: 'flows.function.tested', target_type: 'flows.function', target_id: '4', metadata: { name: 'f' } },
    ]);
    await app.close();
  });
});

describe('deployment files', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

  it('build the image from the lock file and run it as a normal user', () => {
    const dockerfile = read('../Dockerfile');
    expect(dockerfile).toContain('RUN npm ci\n'.trim());
    expect(dockerfile).not.toContain('npm install');
    expect(dockerfile).toMatch(/^USER node\r?$/m);
  });

  it('limit the container and keep the internal routes inside', () => {
    const compose = read('../../dev/docker-compose.yml').replace(/\r/g, '');
    const service = compose.slice(compose.indexOf('\n  omni-flows:\n') + 1).split(/\n {2}[a-z-]+:\n/)[0];
    expect(service).toMatch(/mem_limit: \S+/);
    expect(service).toMatch(/pids_limit: \d+/);
    expect(read('../../dev/nginx/dev.conf')).toMatch(/location \/flows\/internal\/ \{\s*return 404;/);
  });
});
