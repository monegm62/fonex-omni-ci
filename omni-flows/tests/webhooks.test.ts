/** Design 8.7: the webhook ingress. */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptString, resolveSecretsKey } from '../src/secret-box.js';
import type { WebhookGuard } from '../src/webhooks/guard.js';
import { setupApp } from './helpers/auth.js';
import { createWorld } from './helpers/engine-world.js';
import { createFakeDb } from './helpers/fake-db.js';
import { edge, graph, step, uid } from './helpers/graph.js';

const secretsKey = resolveSecretsKey({ OMNI_SECRETS_KEY: 'test-only' });
const newKey = () => `fxk_${randomBytes(32).toString('base64url')}`;
const KEY = newKey();
const OTHER_KEY = newKey();
const keys = [
  { id: '1', account_id: 1, raw: KEY },
  { id: '2', account_id: 2, raw: OTHER_KEY },
].map((k) => ({
  ...k,
  key_hash: createHash('sha256').update(k.raw).digest('hex'),
  secret_enc: encryptString(k.raw, secretsKey),
}));

const hook = (id: number, value = '', extra: object = {}) => ({
  id,
  accountId: 1,
  graph: graph(
    [step('s', 'start'), step('t', 'text', { responses: [{ id: uid(1), text: 'hi', delay: 0 }] })],
    [edge('s', 't')],
  ),
  triggers: [{ key: 'WEBHOOK' as const, value }],
  ...extra,
});

let close: (() => Promise<unknown>) | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await close?.();
});

async function setup() {
  const fake = createFakeDb(({ sql, params }) => {
    if (sql.startsWith('select') && sql.includes('"key_hash"')) return keys.filter((k) => k.key_hash === params[0]);
    if (sql.startsWith('select') && sql.includes('"secret_enc"')) return keys.filter((k) => k.account_id === params[0]);
    if (sql.startsWith('select') && sql.includes('"omni_flows"."flows"')) {
      return ['5', '6', '7'].includes(String(params[0])) ? [{ account_id: 1 }] : [];
    }
    return [];
  });
  const world = createWorld({ flows: [hook(5), hook(6, 'order'), hook(7, '', { active: false })] });
  const marks = new Set<string>();
  const kept: number[] = [];
  let hits = 0;
  const guard: WebhookGuard = {
    hit: async () => ++hits,
    claim: async (mark, seconds) => !marks.has(mark) && !!kept.push(seconds) && !!marks.add(mark),
    release: async (mark) => void marks.delete(mark),
  };
  const { app } = await setupApp({
    db: fake.db,
    config: { secretsKey },
    webhooks: { engine: world.engine, guard },
  });
  close = () => app.close();
  const post = (url: string, headers: Record<string, string>, payload: string = '{"order":1}') =>
    app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json', ...headers }, payload });
  return { ...fake, world, app, post, marks, kept, spend: (n: number) => void (hits = n) };
}

const bearer = (key = KEY) => ({ authorization: `Bearer ${key}` });
const signed = (body = '{"order":1}', key = KEY, t = Math.floor(Date.now() / 1_000)) => ({
  'x-fonex-signature': `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`,
});

describe('POST /webhooks/{flow_id}', () => {
  it('starts the flow with the body as its payload, on either proof', async () => {
    const s = await setup();
    for (const headers of [bearer(), signed()]) {
      const res = await s.post('/webhooks/5', headers);
      expect(res.statusCode, res.body).toBe(202);
      expect(res.json()).toEqual({ run_id: expect.any(String) });
    }
    await s.world.engine.idle();
    expect(s.world.store.runs.map((r) => [r.accountId, r.flowId, r.triggerKey, r.context.payload])).toEqual([
      [1, 5, 'WEBHOOK', { order: 1 }],
      [1, 5, 'WEBHOOK', { order: 1 }],
    ]);
    expect(s.log.filter((q) => q.sql.startsWith('update'))).toHaveLength(2);
  });

  it('starts a named webhook only by its name', async () => {
    const s = await setup();
    expect((await s.post('/webhooks/6/order', bearer())).statusCode).toBe(202);
    expect((await s.post('/webhooks/6', bearer())).statusCode).toBe(401);
    expect((await s.post('/webhooks/5/order', bearer())).statusCode).toBe(401);
  });

  it('gives one answer to every refusal', async () => {
    const s = await setup();
    const answers = [
      await s.post('/webhooks/5', {}),
      await s.post('/webhooks/5', bearer(newKey())),
      await s.post('/webhooks/5', bearer(OTHER_KEY)),
      await s.post('/webhooks/999', bearer()),
      await s.post('/webhooks/7', bearer()),
      await s.post('/webhooks/abc', bearer()),
      await s.post(`/webhooks/5?api_key=${KEY}`, {}),
      await s.post('/webhooks/999', signed()),
      await s.post('/webhooks/5', signed('{"order":1}', OTHER_KEY)),
      await s.post('/webhooks/5', signed('{"order":2}')),
    ];
    expect(new Set(answers.map((a) => `${a.statusCode} ${a.body}`)).size).toBe(1);
    expect(answers[0]!.statusCode).toBe(401);
    expect(s.world.store.runs).toEqual([]);
  });

  it('takes a signature for 300 seconds either way', async () => {
    const s = await setup();
    const now = Math.floor(Date.now() / 1_000);
    for (const [t, status] of [[now - 290, 202], [now + 290, 202], [now - 310, 401], [now + 310, 401]]) {
      expect((await s.post('/webhooks/5', signed('{"order":1}', KEY, t))).statusCode, String(t! - now)).toBe(status);
    }
  });

  it('takes a signed request once, however its hex is written', async () => {
    const s = await setup();
    const headers = signed();
    expect((await s.post('/webhooks/5', headers)).statusCode).toBe(202);
    const [t, v1] = headers['x-fonex-signature'].split(',v1=');
    for (const again of [headers, { 'x-fonex-signature': `${t},v1=${v1!.toUpperCase()}` }]) {
      expect((await s.post('/webhooks/5', again)).statusCode).toBe(409);
    }
    expect(s.world.store.runs).toHaveLength(1);
    // Longer than a signature stays valid on either side of now.
    expect(s.kept).toEqual([600]);
  });

  it('answers 413 to a payload a run cannot hold, and leaves the signature unused', async () => {
    const s = await setup();
    const body = JSON.stringify({ a: 'x'.repeat(64 * 1024) });
    const headers = signed(body);
    for (let i = 0; i < 2; i++) expect((await s.post('/webhooks/5', headers, body)).statusCode).toBe(413);
    expect(s.marks.size).toBe(0);
    expect(s.world.store.runs).toEqual([]);
  });

  it('looks for keys whether the flow exists or not', async () => {
    const s = await setup();
    await s.post('/webhooks/999', signed());
    expect(s.log.filter((q) => q.sql.includes('"secret_enc"'))).toHaveLength(1);
  });

  it('can be sent again when it started nothing', async () => {
    const s = await setup();
    const headers = signed();
    expect((await s.post('/webhooks/7', headers)).statusCode).toBe(401);
    expect(s.marks.size).toBe(0);
  });

  it('refuses more than 60 a second for a key, and more than 256 KB', async () => {
    const s = await setup();
    s.spend(60);
    expect((await s.post('/webhooks/5', bearer())).statusCode).toBe(429);
    s.spend(0);
    const big = JSON.stringify({ a: 'x'.repeat(256 * 1024) });
    expect((await s.post('/webhooks/5', bearer(), big)).statusCode).toBe(413);
  });

  it('wants a JSON body and nothing that Postgres cannot keep', async () => {
    const s = await setup();
    expect((await s.post('/webhooks/5', bearer(), 'not json')).statusCode).toBe(400);
    expect((await s.post('/webhooks/5', bearer(), '{"__proto__":1}')).statusCode).toBe(422);
    const form = await s.post('/webhooks/5', { ...bearer(), 'content-type': 'text/plain' }, 'x');
    expect(form.statusCode).toBe(415);
  });
});

describe('the dev nginx', () => {
  it('limits each address before the service checks any proof', () => {
    const conf = readFileSync(new URL('../../dev/nginx/dev.conf', import.meta.url), 'utf8');
    const zones = [...conf.matchAll(/limit_req_zone \$binary_remote_addr zone=(\w+):/g)].map((match) => match[1]);
    const block = /location \/flows\/webhooks\/ \{([^}]*)\}/.exec(conf)?.[1] ?? '';
    const zone = /limit_req zone=(\w+) /.exec(block)?.[1];
    expect(zone).toBeDefined();
    expect(zones).toContain(zone);
    expect(block).toContain('limit_req_status 429;');
    expect(block).toContain('proxy_pass http://omni-flows:8002/webhooks/;');
  });
});
