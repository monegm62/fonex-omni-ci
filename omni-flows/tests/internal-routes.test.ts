import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const flows = [
  {
    id: 1,
    graph: graph(
      [step('s', 'start'), step('t', 'text', { responses: [{ id: 'r', text: 'Hello {{context.userInfo.name}}', delay: 0 }] })],
      [edge('s', 't')],
    ),
    triggers: [{ key: 'NEW_MESSAGE' as const }, { key: 'SYSTEM_EVENT' as const, value: 'conversation_created' }],
  },
];

async function setup(say?: ReturnType<typeof step>[]) {
  const own = say && [{ ...flows[0]!, graph: graph([step('s', 'start'), ...say], [edge('s', 't')]) }];
  const world = createWorld({ flows: own ?? flows });
  const app = buildApp({ engine: world.engine, config: { omniFlowsServiceTokenSecret: SECRET } });
  const token = (claims: { iss?: string; aud?: string; account?: number; secret?: string; age?: number } = {}) => {
    const now = Math.floor(Date.now() / 1000) - (claims.age ?? 0);
    return new SignJWT({ account_id: claims.account ?? 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(claims.iss ?? 'omni-core')
      .setAudience(claims.aud ?? 'omni-flows')
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(claims.secret ?? SECRET));
  };
  const post = async (url: string, payload: object, auth = token()) =>
    app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${await auth}` } });
  return { world, app, token, post };
}

const dispatch = {
  account_id: 1, message_id: 55, conversation_id: 100, contact_id: 7, inbox_id: 8,
  channel: 'web_chat', inbox_channel_id: 3, language: '',
  message: { text: 'hi', payload: null, attachments: [] },
  contact: { name: 'Sam', email: null, phone: null, city: null, gender: null },
  may_start: true,
};
const event = {
  account_id: 1, event_id: 'e1', event: 'conversation_created',
  conversation_id: 100, contact_id: 7, inbox_id: 8, data: {},
};

describe('internal endpoints', () => {
  it('dispatches a message to a run and lists it', async () => {
    const { world, app, token, post } = await setup();
    const response = await post('/internal/v1/dispatch', dispatch);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'handled', run_id: expect.any(String) });
    await world.engine.idle();
    expect(world.outbound()).toEqual(['Hello Sam']);

    const runs = await app.inject({
      url: '/internal/v1/conversations/100/runs?account_id=1',
      headers: { authorization: `Bearer ${await token()}` },
    });
    expect(runs.statusCode).toBe(200);
    expect(runs.json().items).toEqual([
      expect.objectContaining({ id: response.json().run_id, flow_id: 1, status: 'completed', error_type: null }),
    ]);
  });

  it('keeps the ad a conversation came from, so a flow can read it', async () => {
    const text = '{{context.userInfo.ad_source}} {{context.userInfo.ad_id}} {{context.userInfo.ad_title}}';
    const { world, post } = await setup([step('t', 'text', { responses: [{ id: 'r', text, delay: 0 }] })]);
    const contact = { ...dispatch.contact, ad_id: '1200001', ad_title: 'Summer offer', ad_source: 'ad' };
    await post('/internal/v1/dispatch', { ...dispatch, contact });
    await world.engine.idle();
    expect(world.outbound()).toEqual(['ad 1200001 Summer offer']);
  });

  it('takes an event once and answers 202', async () => {
    const { world, post } = await setup();
    for (let i = 0; i < 2; i++) expect((await post('/internal/v1/events', event)).statusCode).toBe(202);
    await world.engine.idle();
    expect(world.outbound()).toEqual(['Hello Sam']);
  });

  it.each([
    ['its own token', { iss: 'omni-flows' }],
    ['another audience', { aud: 'omni-ai' }],
    ['another secret', { secret: 'x'.repeat(40) }],
    ['an expired token', { age: 600 }],
  ])('refuses %s', async (_name, claims) => {
    const { world, token, post } = await setup();
    expect((await post('/internal/v1/dispatch', dispatch, token(claims))).statusCode).toBe(401);
    expect(world.store.runs).toHaveLength(0);
  });

  it('refuses a request without a token, or for another account', async () => {
    const { app, token, post } = await setup();
    expect((await app.inject({ method: 'POST', url: '/internal/v1/events', payload: event })).statusCode).toBe(401);
    const other = token({ account: 2 });
    for (const [url, payload] of [['/internal/v1/dispatch', dispatch], ['/internal/v1/events', event]] as const) {
      expect((await post(url, payload, other)).statusCode).toBe(403);
    }
    const runs = await app.inject({
      url: '/internal/v1/conversations/100/runs?account_id=1',
      headers: { authorization: `Bearer ${await other}` },
    });
    expect(runs.statusCode).toBe(403);
  });

  it("passes an event's time on, when omni-core sends one", async () => {
    const { world, post } = await setup();
    const seen: unknown[] = [];
    world.engine.event = async (input) => void seen.push(input.occurredAt);
    expect((await post('/internal/v1/events', { ...event, occurred_at: '2027-01-01T10:20:30.123Z' })).statusCode).toBe(202);
    expect((await post('/internal/v1/events', { ...event, event_id: 'e2' })).statusCode).toBe(202);
    expect((await post('/internal/v1/events', { ...event, occurred_at: 'yesterday' })).statusCode).toBe(422);
    expect(seen).toEqual([new Date('2027-01-01T10:20:30.123Z'), undefined]);
  });

  it('refuses a body that is not the contract', async () => {
    const { post } = await setup();
    expect((await post('/internal/v1/dispatch', { ...dispatch, channel: 'sms' })).statusCode).toBe(422);
    expect((await post('/internal/v1/dispatch', { ...dispatch, conversation_id: '100' })).statusCode).toBe(422);
    expect((await post('/internal/v1/events', { account_id: 1 })).statusCode).toBe(422);
  });
});
