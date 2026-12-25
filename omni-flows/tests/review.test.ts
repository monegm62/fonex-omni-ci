/** Findings of the review of the engine; each failed before its fix. */
import { describe, expect, it } from 'vitest';
import { createRedisLocks } from '../src/engine/locks.js';
import { CoreError } from '../src/engine/ports.js';
import { createWorld, START } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const say = (id: string, value: string, delay = 0) =>
  step(id, 'text', { responses: [{ id: `${id}r`, text: value, delay }] });
const flow = (
  id: number,
  steps: ReturnType<typeof step>[],
  triggers: Array<{ key: 'NEW_MESSAGE' | 'SYSTEM_EVENT' | 'REMINDER_EXPIRATION'; value?: string }> = [
    { key: 'NEW_MESSAGE' },
  ],
) => ({
  id,
  graph: graph(
    [step('s', 'start'), ...steps],
    [edge('s', steps[0]!.id), ...steps.slice(1).map((next, i) => edge(steps[i]!.id, next.id))],
  ),
  triggers,
});
const ask = (question: string) =>
  step('ask', 'user_input', { question, parameter: 'name', retry_count: 1, error_message: 'Again' });
const asking = flow(1, [ask('Name?'), say('thanks', 'Thanks {{params.name}}')]);
const LOCK = '1:c100';

/** A run waits, a message queues behind it unread, and the run is gone before anybody reads it. */
async function orphanedMessage(world: ReturnType<typeof createWorld>) {
  await world.say('hi');
  const lock = (await world.deps.locks.acquire(LOCK))!;
  await world.say('Ann');
  world.store.runs[0]!.status = 'cancelled';
  return lock;
}

describe('one conversation, one order', () => {
  it('keeps an older holder from writing what the newer one has read', async () => {
    const world = createWorld({ flows: [asking] });
    await world.say('hi');
    const older = await world.store.nextFence();
    const read = world.store.activeRuns.bind(world.store);
    const lateWrites: boolean[] = [];
    let reads = 0;
    world.store.activeRuns = async (accountId, conversationId) => {
      const runs = await read(accountId, conversationId);
      // The first read is dispatch's own; the second is the activation's.
      if (++reads === 2) lateWrites.push(await world.store.saveRun(structuredClone(runs[0]!), older));
      return runs;
    };
    await world.say('Ann');
    expect(lateWrites).toEqual([false]);
    expect(world.outbound()).toEqual(['Name?', 'Thanks Ann']);
  });

  it('queues a message behind an older unread one', async () => {
    const world = createWorld({ flows: [asking] });
    const lock = await orphanedMessage(world);
    const later = await world.say('Bob');
    expect(later).toEqual({ status: 'handled', run_id: world.store.runs[0]!.id });
    expect(world.store.runs).toHaveLength(1);

    await lock.release();
    await world.engine.drive({ accountId: 1, conversationId: 100 });
    // "Ann" starts the flow again and "Bob" answers it.
    expect(world.outbound()).toEqual(['Name?', 'Name?', 'Thanks Bob']);
  });

  it('gives a queued message to a run that appears while it is being taken up', async () => {
    const other = flow(2, [ask('Other?'), say('got', 'Got {{params.name}}')], [{ key: 'SYSTEM_EVENT', value: 'bot_handover' }]);
    const world = createWorld({ flows: [asking, other] });
    const lock = await orphanedMessage(world);
    const next = world.store.nextInbox.bind(world.store);
    let fired = false;
    world.store.nextInbox = async (accountId, conversationId) => {
      const entry = await next(accountId, conversationId);
      if (entry && !fired) {
        fired = true;
        await world.engine.event({
          accountId: 1, eventId: 'e1', event: 'bot_handover', conversationId: 100,
          contactId: null, inboxId: null, data: {},
        });
      }
      return entry;
    };
    await lock.release();
    await world.engine.drive({ accountId: 1, conversationId: 100 });
    await world.engine.idle();
    expect(world.store.runs.map((r) => r.flowId)).toEqual([1, 2]);
    expect(world.outbound()).toEqual(['Name?', 'Other?', 'Got Ann']);
  });

  it('takes the queue up again after losing the run to another holder', async () => {
    const world = createWorld({ flows: [asking] });
    await world.say('hi');
    const write = world.store.saveRun.bind(world.store);
    world.store.saveRun = async () => {
      world.store.saveRun = write;
      return false;
    };
    await world.say('Ann');
    expect(world.outbound()).toEqual(['Name?', 'Thanks Ann']);
  });

  it('goes on with the queue after an event closed the waiting run', async () => {
    const world = createWorld({ flows: [asking] });
    await world.say('hi');
    const lock = (await world.deps.locks.acquire(LOCK))!;
    await world.say('Ann');
    await lock.release();
    await world.engine.event({
      accountId: 1, eventId: 'e1', event: 'conversation_resolved', conversationId: 100,
      contactId: null, inboxId: null, data: {},
    });
    await world.engine.idle();
    expect(world.outbound()).toEqual(['Name?', 'Name?']);
  });
});

describe('an agent waiting for approval', () => {
  it("is asked again with its own request, not with the customer's next message", async () => {
    const world = createWorld({
      flows: [flow(1, [step('a', 'trigger_agent', { agent_id: 1, message: '{{context.lastMessage}}' })])],
      agent: [{ status: 'awaiting_approval' }, { status: 'replied', response: 'Done' }],
    });
    await world.say('refund me');
    await world.say('yes');
    expect(world.agentCalls).toEqual(['refund me', 'refund me']);
  });
});

const event = (name: string, extra: object = {}) => ({
  accountId: 1, eventId: 'e1', event: name, conversationId: 100 as number | null,
  contactId: null, inboxId: null, data: {}, ...extra,
});
const timer = (id: string, identifier: string) => step(id, 'set_timer', { identifier, seconds: 1 });

describe('late events', () => {
  it.each([
    ['older than the run', new Date(START.getTime() - 1_000), 'waiting'],
    ['newer than the run', new Date(START.getTime() + 1_000), 'cancelled'],
    ['without a time', undefined, 'cancelled'],
  ])('a resolve %s leaves it %s', async (_name, occurredAt, status) => {
    const world = createWorld({ flows: [asking] });
    await world.say('hi');
    await world.engine.event(event('conversation_resolved', { occurredAt }));
    await world.engine.idle();
    expect(world.statuses()).toEqual([status]);
  });
});

describe('timers and runs without a conversation', () => {
  it('stops a chain of timers at the depth limit', async () => {
    const again = flow(2, [timer('t2', 'x')], [{ key: 'REMINDER_EXPIRATION', value: 'x' }]);
    const world = createWorld({ flows: [flow(1, [timer('t1', 'x')]), again] });
    await world.say('hi');
    for (let i = 0; i < 12; i++) await world.advance(2);
    expect(world.store.runs.map((r) => r.depth)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(world.logs.some((l) => l.includes('timer'))).toBe(true);
  });

  it('does not cap events without a conversation', async () => {
    const world = createWorld({ flows: [flow(1, [say('t', 'x')], [{ key: 'SYSTEM_EVENT', value: 'ping' }])] });
    for (let i = 0; i < 35; i++) {
      await world.engine.event(event('ping', { eventId: `e${i}`, conversationId: null }));
    }
    await world.engine.idle();
    expect(world.store.runs).toHaveLength(35);
  });

  it('logs a timer the rate limit held back', async () => {
    const world = createWorld({ flows: [flow(1, [say('t', 'x')], [{ key: 'REMINDER_EXPIRATION', value: 'x' }])] });
    // Put straight in: setTimer would keep only one of a name in the conversation.
    for (let i = 1; i <= 31; i++) {
      world.store.state.timers.push({
        id: i, accountId: 1, conversationId: 100, runId: `r${i}`, identifier: 'x', firesAt: START, status: 'pending',
      });
    }
    await world.advance(1);
    expect(world.store.runs).toHaveLength(30);
    expect(world.logs.filter((l) => l.includes('timer'))).toHaveLength(1);
  });

  it('fires the other timers when one cannot be fired', async () => {
    const world = createWorld({ flows: [flow(1, [say('t', 'x')], [{ key: 'REMINDER_EXPIRATION', value: 'x' }])] });
    for (const runId of ['a', 'b']) {
      await world.store.setTimer({ accountId: 1, conversationId: null, runId, identifier: 'x', firesAt: START });
    }
    const fire = world.store.fireTimer.bind(world.store);
    world.store.fireTimer = async (accountId, id, now) => {
      if (id === 1) throw new Error('database');
      return fire(accountId, id, now);
    };
    await world.advance(1);
    expect(world.store.runs).toHaveLength(1);
  });
});

describe('language', () => {
  const speaking = flow(1, [ask('{{context.language}}?'), say('t', '{{context.language}}')]);
  const detecting = (text: string, language: string, reply: string) => async () => {
    const world = createWorld({ flows: [speaking], settings: { languageDetection: true }, language });
    await world.say(text);
    await world.say(reply);
    return world.outbound();
  };

  it('lets the detected language override the default omni-core sends', async () => {
    expect(await detecting('مرحبا', 'en', 'منى')()).toEqual(['ar?', 'ar']);
  });

  it('keeps the run\'s language for a reply that has none', async () => {
    expect(await detecting('مرحبا', 'en', '1')()).toEqual(['ar?', 'ar']);
  });

  it('starts with the default for a message that has none', async () => {
    expect(await detecting('👍', 'fr', '2')()).toEqual(['fr?', 'fr']);
  });
});

describe('Redis', () => {
  it('refuses a message before it is recorded as handled', async () => {
    const world = createWorld({ flows: [asking] });
    world.deps.locks.ping = () => Promise.reject(new Error('down'));
    await expect(world.engine.dispatch(world.message('hi'))).rejects.toThrow();
    expect(world.store.state.inbox).toEqual([]);
    expect(world.store.runs).toEqual([]);
  });

  it('does not wait for a Redis that does not answer', async () => {
    const locks = createRedisLocks(
      { set: async () => 'OK', eval: async () => 1, ping: () => new Promise(() => {}) },
      { pingMs: 20 },
    );
    await expect(locks.ping()).rejects.toThrow();
  });
});

describe('omni-core failing during a step', () => {
  it('does not run an action again', async () => {
    const world = createWorld({ flows: [flow(1, [step('a', 'action', { code: 'x' })])], code: ['handover'] });
    let calls = 0;
    world.deps.core.action = async () => {
      calls++;
      throw new CoreError(503, 'unavailable');
    };
    await world.say('hi');
    await world.advance(120);
    expect(calls).toBe(1);
    expect(world.statuses()).toEqual(['failed']);
  });
});

describe('limits of what a run holds', () => {
  it('keeps only the start of a very long message', async () => {
    const world = createWorld({ flows: [asking] });
    await world.say('x'.repeat(100_000));
    expect(world.statuses()).toEqual(['waiting']);
    expect(world.store.runs[0]!.context.context.lastMessage.length).toBeLessThanOrEqual(16_000);
  });

  it('limits each table by itself and says so', async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ data: { title: `${i}` } }));
    const world = createWorld({
      flows: [
        {
          ...flow(1, [step('c', 'condition', { rows: [{ property: 'config.b.length', operator: '=', value: '3' }] })]),
          configuration_schema: [{ key: 'a', type: 'table' }, { key: 'b', type: 'table' }],
        },
      ],
      tables: { 1: { a: rows(1_005), b: rows(3) } },
    });
    await world.say('hi');
    expect(world.logs.some((l) => l.includes('table a'))).toBe(true);
    expect(world.logs.some((l) => l.includes('table b'))).toBe(false);
    expect(world.store.state.steps.some((s) => s.event === 'error')).toBe(false);
  });
});

describe('what a step logs and sends', () => {
  it('logs the origin and path of an address only', async () => {
    const world = createWorld({
      flows: [flow(1, [step('a', 'api', { url: 'https://user:secret@api.example.com/v1/x?token=abc#frag' })])],
    });
    await world.say('hi');
    const logged = JSON.stringify(world.store.state.steps);
    expect(logged).toContain('https://api.example.com/v1/x');
    expect(logged).not.toMatch(/secret|token=abc|frag/);
  });

  it('sends addresses that are not ASCII encoded', async () => {
    const card = {
      id: 'c', title: 'T', subtitle: '', media_url: 'https://example.com/صورة.png',
      buttons: [{ id: 'b', title: 'Go', kind: 'url', url: 'https://example.com/a b?q=é' }],
    };
    const world = createWorld({ flows: [flow(1, [step('c', 'carousel', { cards: [card], retry_count: 0 })])] });
    await world.say('hi');
    const [item] = world.sent[0]!.items;
    const [sentCard] = (item as { cards: Array<{ media_url: string; buttons: Array<{ url: string }> }> }).cards;
    expect(sentCard!.media_url).toBe('https://example.com/%D8%B5%D9%88%D8%B1%D8%A9.png');
    expect(sentCard!.buttons[0]!.url).toBe('https://example.com/a%20b?q=%C3%A9');
  });
});
