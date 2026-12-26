import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { CoreError, type AgentInput } from '../src/engine/ports.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const two = {
  id: 1,
  graph: graph(
    [
      step('s', 'start'),
      step('a', 'trigger_agent', { agent_id: 1, message: 'first', response_parameter: 'one' }),
      step('b', 'trigger_agent', { agent_id: 1, message: 'second', response_parameter: 'two' }),
      step('t', 'text', { responses: [{ id: 'r', text: '{{params.one.response}} {{params.two.response}}', delay: 0 }] }),
    ],
    [edge('s', 'a'), edge('a', 'b'), edge('b', 't')],
  ),
  triggers: [{ key: 'NEW_MESSAGE' as const }],
};

/** A world whose agent answers from a list, keeping what it was asked. */
function setup(...statuses: Array<'replied' | 'awaiting_approval'>) {
  const world = createWorld({ flows: [two], agent: [] });
  const calls: AgentInput[] = [];
  Object.assign(world.deps.agent!, {
    async call(input) {
      calls.push(input);
      const status = statuses.shift() ?? 'replied';
      return { status, response: status === 'replied' ? input.message : '' };
    },
  });
  return { world, calls };
}

describe('a Trigger Agent step', () => {
  it('names each of its calls apart', async () => {
    const { world, calls } = setup();
    await world.say('hi');
    expect(calls.map((c) => c.message)).toEqual(['first', 'second']);
    expect(calls[0]!.ordinal).not.toBe(calls[1]!.ordinal);
    expect(world.outbound()).toEqual(['first second']);
  });

  it('goes on by itself once the approval is decided, asking under the same name', async () => {
    const { world, calls } = setup('awaiting_approval');
    await world.say('hi');
    expect(world.statuses()).toEqual(['waiting']);

    await expect(world.engine.agentDecided(1, 100)).resolves.toBe(1);
    await world.engine.idle();
    expect(world.outbound()).toEqual(['first second']);
    expect(world.statuses()).toEqual(['completed']);
    expect(calls[1]!.ordinal).toBe(calls[0]!.ordinal);
    expect(calls[2]!.ordinal).not.toBe(calls[0]!.ordinal);

    // Told again: nothing waits, nothing is asked again.
    await expect(world.engine.agentDecided(1, 100)).resolves.toBe(0);
    await world.engine.idle();
    expect(calls).toHaveLength(3);
  });

  it('keeps the name and the deadline when the customer writes meanwhile', async () => {
    const { world, calls } = setup('awaiting_approval', 'awaiting_approval');
    await world.say('hi', { id: '41' });
    const deadline = world.store.runs[0]!.expiresAt;
    await world.advance(60);
    await world.say('are you there?', { id: '42' });
    expect(calls[1]!.ordinal).toBe(calls[0]!.ordinal);
    // What the customer wrote goes along: omni-ai listens for a request for a person.
    expect(calls[1]!.interjection).toBe('are you there?');
    expect(calls[1]!.message).toBe('first');
    expect(world.store.runs[0]!.expiresAt).toEqual(deadline);
    await world.advance(5 * 60);
    expect(world.statuses()).toEqual(['expired']);
    expect(world.released).toHaveLength(1);
  });

  // omni-ai's channel gives a reviewer five minutes; the flow waits a little longer.
  it('gives an approval six minutes, then hands the customer on', async () => {
    const { world } = setup('awaiting_approval');
    await world.say('hi', { id: '41' });
    await world.advance(5 * 60 + 30);
    expect(world.statuses()).toEqual(['waiting']);
    await world.advance(60);
    expect(world.statuses()).toEqual(['expired']);
    expect(world.released).toEqual([expect.objectContaining({ reason: 'expired', messageId: 41 })]);
  });

  it('leaves a run that waits for the customer alone when told of a decision', async () => {
    const world = createWorld({
      flows: [{
        id: 1,
        graph: graph([step('s', 'start'), step('n', 'user_input', { question: 'Name?', parameter: 'name' })], [edge('s', 'n')]),
        triggers: [{ key: 'NEW_MESSAGE' as const }],
      }],
    });
    await world.say('hi');
    await expect(world.engine.agentDecided(1, 100)).resolves.toBe(0);
    await world.engine.idle();
    expect(world.outbound()).toEqual(['Name?']);
    expect(world.statuses()).toEqual(['waiting']);
  });

  it('tells omni-ai which other runs of the conversation are still under way', async () => {
    const { world, calls } = setup('awaiting_approval');
    await world.say('hi');
    const [run] = world.store.runs;
    const other = { ...structuredClone(run!), id: 'other', state: { ...run!.state, wait: { for: 'customer' as const } } };
    (world.store as unknown as { state: { runs: Map<string, unknown> } }).state.runs.set('other', { run: other, fence: 0 });
    await world.engine.agentDecided(1, 100);
    await world.engine.idle();
    expect(calls[0]!.liveRuns).toEqual([]);
    expect(calls[1]!.liveRuns).toEqual(['other']);
  });

  it('tells omni-ai which system event started the run', async () => {
    const { world, calls } = setup('awaiting_approval');
    await world.say('hi');
    const { runs } = (world.store as unknown as { state: { runs: Map<string, { run: { state: { systemEvent?: string } } }> } }).state;
    for (const stored of runs.values()) stored.run.state.systemEvent = 'bot_handover';
    await world.engine.agentDecided(1, 100);
    await world.engine.idle();
    expect(calls[0]!.systemEvent).toBeUndefined();
    expect(calls[1]!.systemEvent).toBe('bot_handover');
  });

  it('wakes only the runs of that workspace and conversation', async () => {
    const { world } = setup('awaiting_approval');
    await world.say('hi');
    await expect(world.engine.agentDecided(2, 100)).resolves.toBe(0);
    await expect(world.engine.agentDecided(1, 101)).resolves.toBe(0);
    expect(world.statuses()).toEqual(['waiting']);
  });
});

describe('a handover answered by omni-ai', () => {
  function handingOver() {
    const world = createWorld({ flows: [two], agent: [{ status: 'handover', error: 'The cost cap is reached' }] });
    return world;
  }

  it('is carried out by omni-core too: not every one was the agent handing over itself', async () => {
    const world = handingOver();
    await world.say('hi');
    expect(world.actions.map((a) => a.key)).toEqual(['handover']);
    expect(world.statuses()).toEqual(['handed_over']);
  });

  it('ends the same way when a person has the conversation already', async () => {
    const world = handingOver();
    world.deps.core.action = async () => {
      throw new CoreError(409, 'human_owns');
    };
    await world.say('hi');
    expect(world.statuses()).toEqual(['handed_over']);
  });
});

describe('POST /internal/v1/agent-approvals/decided', () => {
  async function post(claims: { iss?: string; account?: number }, payload: object) {
    const { world } = setup('awaiting_approval');
    await world.say('hi');
    const app = buildApp({ engine: world.engine, config: { omniFlowsServiceTokenSecret: SECRET } });
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ account_id: claims.account ?? 1 })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(claims.iss ?? 'omni-ai')
      .setAudience('omni-flows')
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(SECRET));
    const response = await app.inject({
      method: 'POST', url: '/internal/v1/agent-approvals/decided', payload, headers: { authorization: `Bearer ${token}` },
    });
    await world.engine.idle();
    return { response, world };
  }
  const body = { account_id: 1, conversation_id: 100 };

  it('resumes the waiting run for omni-ai', async () => {
    const { response, world } = await post({}, body);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ resumed: 1 });
    expect(world.statuses()).toEqual(['completed']);
  });

  it.each([
    [401, { iss: 'omni-core' }, body],
    [403, { account: 2 }, body],
    [422, {}, { account_id: 1 }],
  ])('answers %i to a caller that may not', async (status, claims, payload) => {
    const { response, world } = await post(claims, payload);
    expect(response.statusCode).toBe(status);
    expect(world.statuses()).toEqual(['waiting']);
  });
});
