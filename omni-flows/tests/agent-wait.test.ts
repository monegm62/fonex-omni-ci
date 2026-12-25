/** omni-ai asks, before a held call runs, whether the flow run still waits for it. */
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AgentInput } from '../src/engine/ports.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const flow = {
  id: 1,
  graph: graph(
    [
      step('s', 'start'),
      step('a', 'trigger_agent', { agent_id: 1, message: 'refund', response_parameter: 'one' }),
    ],
    [edge('s', 'a')],
  ),
  triggers: [{ key: 'NEW_MESSAGE' as const }],
};

/** A world whose agent always holds its call; `during` is what a read says while it is asked. */
function setup() {
  const world = createWorld({ flows: [flow], agent: [] });
  const calls: AgentInput[] = [];
  const during: boolean[] = [];
  Object.assign(world.deps.agent!, {
    async call(input: AgentInput) {
      calls.push(input);
      during.push(await world.engine.agentWaiting(input.accountId, input.runId, input.ordinal));
      return { status: 'awaiting_approval', response: '' };
    },
  });
  const waiting = (accountId = 1, ordinal = calls[0]!.ordinal) =>
    world.engine.agentWaiting(accountId, calls[0]!.runId, ordinal);
  const event = async (name: string) => {
    await world.engine.event({
      accountId: 1, eventId: name, event: name, conversationId: 100, contactId: 7, inboxId: 8, data: {},
    });
    await world.engine.idle();
  };
  return { world, calls, during, waiting, event };
}

describe('whether a run still waits for its agent', () => {
  it('is so while the step is first asked, while it waits, and while it is asked again', async () => {
    const { world, during, waiting } = setup();
    await world.say('hi');
    expect(await waiting()).toBe(true);
    // The customer writes: the run goes on to ask the agent again, then waits again.
    await world.say('are you there?');
    expect(during).toEqual([true, true]);
    expect(await waiting()).toBe(true);
  });

  it('is not so once a resolve cancelled the run, even after the customer writes again', async () => {
    const { world, waiting, event } = setup();
    await world.say('hi');
    await event('conversation_resolved');
    await world.say('hello again');
    expect(await waiting()).toBe(false);
  });

  it('is not so once a handover to a queue cancelled the run', async () => {
    const { world, waiting, event } = setup();
    await world.say('hi');
    await event('bot_handover');
    expect(await waiting()).toBe(false);
  });

  it('is not so for another workspace, another step, an unknown id or one that is no id', async () => {
    const { world, calls, waiting } = setup();
    await world.say('hi');
    expect(await waiting(2)).toBe(false);
    expect(await waiting(1, calls[0]!.ordinal + 1)).toBe(false);
    expect(await world.engine.agentWaiting(1, '11111111-1111-4111-8111-111111111111', 1)).toBe(false);
    expect(await world.engine.agentWaiting(1, "x'; --", 1)).toBe(false);
  });

  it('is not so after its time to decide', async () => {
    const { world, waiting } = setup();
    await world.say('hi');
    await world.advance(7 * 60);
    expect(await waiting()).toBe(false);
  });

  it('is not so once that time passed, before the sweeper has seen it', async () => {
    const { world, waiting } = setup();
    await world.say('hi');
    const { runs } = (world.store as unknown as { state: { runs: Map<string, { run: { expiresAt: Date } }> } }).state;
    for (const stored of runs.values()) stored.run.expiresAt = new Date(0);
    expect(await waiting()).toBe(false);
  });

  it('is answered to omni-ai only, for its own workspace', async () => {
    const { world, calls } = setup();
    await world.say('hi');
    const app = buildApp({ engine: world.engine, config: { omniFlowsServiceTokenSecret: SECRET } });
    const ask = async (claims: { iss?: string; account?: number }, account = claims.account ?? 1) => {
      const token = await new SignJWT({ account_id: claims.account ?? 1 })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(claims.iss ?? 'omni-ai')
        .setAudience('omni-flows')
        .setIssuedAt()
        .setExpirationTime('1m')
        .sign(new TextEncoder().encode(SECRET));
      return app.inject({
        url: `/internal/v1/runs/${calls[0]!.runId}/agent-wait?account_id=${account}&step=${calls[0]!.ordinal}`,
        headers: { authorization: `Bearer ${token}` },
      });
    };
    expect((await ask({})).json()).toEqual({ waiting: true });
    expect((await ask({ account: 2 })).json()).toEqual({ waiting: false });
    expect((await ask({ account: 2 }, 1)).statusCode).toBe(403);
    expect((await ask({ iss: 'omni-core' })).statusCode).toBe(401);
  });
});
