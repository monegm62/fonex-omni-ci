import { describe, expect, it } from 'vitest';
import { CoreError } from '../src/engine/ports.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const text = (id: string, value: string, delay = 0) =>
  step(id, 'text', { responses: [{ id: `${id}-r`, text: value, delay }] });
const ask = step('ask', 'user_input', { question: 'Name?', parameter: 'name', retry_count: 1, error_message: 'Again' });

/** start → ask → thanks */
const conversation = graph(
  [step('s', 'start'), ask, text('thanks', 'Thanks {{params.name}}')],
  [edge('s', 'ask'), edge('ask', 'thanks')],
);
const flows = [{ id: 1, graph: conversation, triggers: [{ key: 'NEW_MESSAGE' as const }] }];

describe('a run', () => {
  it('asks, waits and answers', async () => {
    const world = createWorld({ flows });
    const first = await world.say('hi');
    expect(first).toMatchObject({ status: 'handled', run_id: expect.any(String) });
    expect(world.statuses()).toEqual(['waiting']);
    const second = await world.say('Nour');
    expect(second).toEqual(first);
    expect(world.outbound()).toEqual(['Name?', 'Thanks Nour']);
    expect(world.statuses()).toEqual(['completed']);
    expect(world.trail()).toEqual(['s', 'ask?', 'ask<', 'ask', 'thanks']);
  });

  it('answers a repeated message_id the same and runs nothing twice', async () => {
    const world = createWorld({ flows });
    const input = world.message('hi', { id: 'same' });
    const [a, b] = await Promise.all([world.engine.dispatch(input), world.engine.dispatch(input)]);
    await world.engine.idle();
    expect(b).toEqual(a);
    expect(await world.engine.dispatch(input)).toEqual(a);
    await world.engine.idle();
    expect(world.outbound()).toEqual(['Name?']);
    expect(world.store.runs).toHaveLength(1);
  });

  it('only resumes when may_start is false', async () => {
    const world = createWorld({ flows });
    expect(await world.say('hi', { mayStart: false })).toEqual({ status: 'not_handled' });
    expect(world.store.runs).toHaveLength(0);
    await world.say('hi');
    expect((await world.say('Nour', { mayStart: false })).status).toBe('handled');
    expect(world.statuses()).toEqual(['completed']);
  });

  it('is not started by a flow of another channel or without a trigger', async () => {
    const world = createWorld({ flows: [{ ...flows[0], type: 'whatsapp' }] });
    expect(await world.say('hi')).toEqual({ status: 'not_handled' });
  });

  it('expires after 24 hours and lets the next message start again', async () => {
    const world = createWorld({ flows });
    await world.say('hi');
    await world.advance(24 * 60 * 60 + 1);
    expect(world.statuses()).toEqual(['expired']);
    await world.say('hi again');
    expect(world.statuses()).toEqual(['expired', 'waiting']);
  });

  it('expires at the next message when no sweep came first', async () => {
    const world = createWorld({ flows });
    await world.say('hi');
    world.deps.now = () => new Date('2027-01-03T00:00:00Z');
    world.engine['deps'].now = world.deps.now;
    await world.say('Nour');
    expect(world.statuses()).toEqual(['expired', 'waiting']);
  });
});

describe('a company that is not active', () => {
  const later = graph([step('s', 'start'), text('one', 'one', 5)], [edge('s', 'one')]);

  it('wakes no run, and sends nothing also after it is active again', async () => {
    const world = createWorld({ flows: [{ ...flows[0], graph: later }] });
    await world.say('hi');
    let active = false;
    world.deps.core.active = async () => active;
    await world.advance(6);
    active = true;
    await world.advance(61);
    expect(world.outbound()).toEqual([]);
    expect(world.statuses()).toEqual(['cancelled']);
  });

  it('starts no run by webhook', async () => {
    const world = createWorld({ flows: [{ ...flows[0], triggers: [{ key: 'WEBHOOK' as const, value: 'go' }] }] });
    world.deps.core.active = async () => false;
    expect(await world.engine.webhook({ accountId: 1, flowId: 1, name: 'go', payload: {} })).toEqual({});
    expect(world.store.runs).toHaveLength(0);
  });
});

describe('messages while a run is busy', () => {
  const slow = graph(
    [
      step('s', 'start'),
      text('one', 'one', 5),
      step('a', 'user_input', { question: 'A?', parameter: 'a', retry_count: 0 }),
      step('b', 'user_input', { question: 'B?', parameter: 'b', retry_count: 0 }),
      text('end', '{{params.a}}+{{params.b}}'),
    ],
    [edge('s', 'one'), edge('one', 'a'), edge('a', 'b'), edge('b', 'end')],
  );

  it('queues them in order behind a delay and feeds them to the questions', async () => {
    const world = createWorld({ flows: [{ ...flows[0], graph: slow }] });
    await world.say('hi');
    expect(world.outbound()).toEqual([]);
    expect(world.wakes).toHaveLength(1);
    expect((await world.say('first')).status).toBe('handled');
    expect((await world.say('second')).status).toBe('handled');
    await world.advance(6);
    expect(world.outbound()).toEqual(['one', 'A?', 'B?', 'first+second']);
    expect(world.statuses()).toEqual(['completed']);
  });
});

describe('crashes', () => {
  it.each(['crash-before', 'crash-after'] as const)('%s a send loses no run and sends nothing twice', async (point) => {
    const world = createWorld({ flows });
    world.failures.messages.push(point);
    await world.say('hi');
    expect(world.logs.join()).toContain('engine work failed');
    expect(world.statuses()).toEqual(['running']);
    await world.advance(61);
    await world.say('Nour');
    expect(world.outbound()).toEqual(['Name?', 'Thanks Nour']);
    expect(new Set(world.sent.map((b) => b.batchId)).size).toBe(2);
    expect(world.statuses()).toEqual(['completed']);
  });

  /** Kills the process at the n-th write, then lets another one carry on. */
  it('at any write neither loses the run nor doubles a message', async () => {
    const writes = ['saveRun', 'take', 'resume', 'answerInbox', 'createRun', 'addInbox'] as const;
    for (let n = 1; n <= 14; n++) {
      const world = createWorld({ flows });
      let seen = 0;
      let dead = false;
      for (const name of writes) {
        const real = (world.store[name] as (...args: unknown[]) => Promise<unknown>).bind(world.store);
        Object.assign(world.store, {
          [name]: async (...args: unknown[]) => {
            if (!dead && ++seen === n) {
              dead = true;
              throw new Error('killed');
            }
            return real(...args);
          },
        });
      }
      // omni-core sends a message again when the answer never came.
      for (const [id, value] of [['one', 'hi'], ['two', 'Nour']]) {
        await world.say(value, { id }).catch(() => world.say(value, { id }));
        await world.advance(61);
      }
      expect(world.outbound(), `killed at write ${n}`).toEqual(['Name?', 'Thanks Nour']);
      expect(world.statuses(), `killed at write ${n}`).toEqual(['completed']);
    }
  });

  it('gives up on a step that takes the process down again and again', async () => {
    const world = createWorld({ flows });
    for (let i = 0; i < 6; i++) world.failures.messages.push('crash-before');
    await world.say('hi');
    for (let i = 0; i < 4; i++) await world.advance(61);
    expect(world.statuses()).toEqual(['failed']);
    expect(world.outbound()).toEqual([]);
  });

  it('stops writing when another activation has taken the run', async () => {
    const world = createWorld({ flows });
    const send = world.deps.core.messages;
    world.deps.core.messages = async (input) => {
      await send(input);
      await world.store.claim(1, [input.runId], 1_000);
    };
    await world.say('hi');
    expect(world.store.runs[0].state.pending?.chunks).toHaveLength(1);
    expect(world.logs).toEqual([]);
  });
});

describe('a step that writes elsewhere', () => {
  const called = { id: 2, triggers: [{ key: 'WEBHOOK' as const, value: 'x' }], graph: graph([step('s', 'start')], []) };
  it.each([
    ['set_timer', { identifier: 'x', seconds: 5 }],
    ['cancel_timer', { identifier: 'x' }],
    ['fire', { trigger_key: 'WEBHOOK', trigger_value: 'x' }],
    ['grouped', { mode: 'flow', flow_id: 2 }],
    ['jump', { flow_id: 2 }],
    ['initialize_conversation', { create: true, customer_id: '5', channel_id: '6' }],
    ['action', { handover: true }],
  ])('%s has the steps before it saved first, so that a repeat takes the same way', async (type, settings) => {
    const way = graph(
      [step('s', 'start'), step('v', 'set_variable', { variable: 'way', value: 'left' }), step('w', type, settings)],
      [edge('s', 'v'), edge('v', 'w')],
    );
    const world = createWorld({ flows: [{ ...flows[0], graph: way }, called] });
    let kept: { cursor: string | null; executedSteps: number } | undefined;
    const note = () => {
      const run = world.store.runs.find((r) => r.flowId !== 2)!;
      kept ??= { cursor: run.state.cursor, executedSteps: run.executedSteps };
    };
    // The first thing each of them asks for from outside the run.
    for (const name of ['setTimer', 'cancelTimer', 'liveVersion'] as const) {
      const real = (world.store[name] as (...args: unknown[]) => Promise<unknown>).bind(world.store);
      Object.assign(world.store, { [name]: async (...args: unknown[]) => (note(), real(...args)) });
    }
    const triggers = world.store.triggers.bind(world.store);
    world.store.triggers = async (accountId, key) => (key === 'WEBHOOK' && note(), triggers(accountId, key));
    const act = world.deps.core.action;
    world.deps.core.action = async (input) => (note(), act(input));
    if (type === 'initialize_conversation') {
      const run = { accountId: 1, conversationId: null };
      world.store.flows[0]!.triggers = [{ key: 'SYSTEM_EVENT', value: 'ping' }];
      const find = world.deps.core.conversation;
      world.deps.core.conversation = async (...args) => (note(), find(...args));
      await world.engine.event({ ...run, eventId: 'e', event: 'ping', contactId: null, inboxId: null, data: {} });
      await world.engine.idle();
    } else await world.say('hi');
    expect(kept).toEqual({ cursor: 'w', executedSteps: 2 });
  });

  it('leaves no second timer when the process dies between the timer and the save', async () => {
    const way = graph(
      [step('s', 'start'), step('t', 'set_timer', { identifier: 'x', seconds: 500 })],
      [edge('s', 't')],
    );
    const world = createWorld({ flows: [{ ...flows[0], graph: way }] });
    const save = world.store.saveRun.bind(world.store);
    let died = false;
    world.store.saveRun = async (...args) => {
      if (!died && world.store.state.timers.length > 0) {
        died = true;
        throw new Error('killed');
      }
      return save(...args);
    };
    await world.say('hi');
    expect(died).toBe(true);
    await world.advance(61);
    expect(world.store.state.timers.filter((t) => t.status === 'pending')).toHaveLength(1);
    expect(world.trail()).toEqual(['s', 't']);
  });
});

describe('omni-core refusals', () => {
  it.each([
    [new CoreError(409, 'human_owns'), 'cancelled'],
    [new CoreError(409, 'window_closed'), 'failed'],
    [new CoreError(422, 'unprocessable_entity'), 'failed'],
  ])('%s ends the run without a retry', async (error, status) => {
    const world = createWorld({ flows });
    world.failures.messages.push(error);
    await world.say('hi');
    expect(world.statuses()).toEqual([status]);
    expect(world.wakes).toEqual([]);
  });

  it('retries a server error with the same batch id, then gives up', async () => {
    const world = createWorld({ flows });
    world.failures.messages.push(new CoreError(503, 'unavailable'), new CoreError(0, 'timeout'));
    const ids: string[] = [];
    const send = world.deps.core.messages.bind(world.deps.core);
    world.deps.core.messages = (input) => {
      ids.push(input.batchId);
      return send(input);
    };
    await world.say('hi');
    expect(world.statuses()).toEqual(['running']);
    await world.advance(5);
    await world.advance(5);
    expect(world.outbound()).toEqual(['Name?']);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);

    const down = createWorld({ flows });
    for (let i = 0; i < 20; i++) down.failures.messages.push(new CoreError(503, 'unavailable'));
    await down.say('hi');
    for (let i = 0; i < 12; i++) await down.advance(61);
    expect(down.statuses()).toEqual(['failed']);
  });
});

describe('guards', () => {
  const loop = graph(
    [step('s', 'start'), step('v', 'set_variable', { variable: 'x', value: '1' })],
    [edge('s', 'v'), edge('v', 'v')],
  );

  it('ends a loop at 200 steps an activation', async () => {
    const world = createWorld({ flows: [{ ...flows[0], graph: loop }] });
    await world.say('hi');
    expect(world.store.runs[0]).toMatchObject({ status: 'failed', executedSteps: 200, errorType: 'STEP_EXECUTION_ERROR' });
  });

  it('ends a run that would hold more than 64 KB', async () => {
    const big = graph(
      [step('s', 'start'), step('v', 'set_variable', { variable: 'x', value: '{{params.x}}{{context.lastMessage}}' })],
      [edge('s', 'v'), edge('v', 'v')],
    );
    const world = createWorld({ flows: [{ ...flows[0], graph: big }] });
    await world.say('y'.repeat(2_000));
    const [run] = world.store.runs;
    expect(run.status).toBe('failed');
    expect(run.errorMessage).toContain('64 KB');
    expect(JSON.stringify(run.context).length).toBeLessThanOrEqual(65_536);
  });

  it('starts at most 30 runs a minute in one conversation', async () => {
    const world = createWorld({ flows: [{ ...flows[0], graph: graph([step('s', 'start')], []) }] });
    for (let i = 0; i < 30; i++) expect((await world.say('hi')).status).toBe('handled');
    expect((await world.say('hi')).status).toBe('not_handled');
    await world.advance(61);
    expect((await world.say('hi')).status).toBe('handled');
  });
});
