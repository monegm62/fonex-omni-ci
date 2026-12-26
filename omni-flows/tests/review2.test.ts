/** Findings of the second review of the engine; each failed before its fix. */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { createCodeRunner } from '../src/code/index.js';
import { CoreError } from '../src/engine/ports.js';
import { createRun, newContext } from '../src/engine/triggers.js';
import { createWorld, START } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

type Steps = ReturnType<typeof step>[];
const flow = (
  id: number,
  steps: Steps,
  triggers: Array<{ key: 'NEW_MESSAGE' | 'SYSTEM_EVENT' | 'REMINDER_EXPIRATION' | 'WEBHOOK'; value?: string }> = [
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
const ask = step('ask', 'user_input', { question: 'Name?', parameter: 'name', retry_count: 1, error_message: 'Again' });
const say = step('t', 'text', { responses: [{ id: 'r', text: 'x', delay: 0 }] });
const conversation = { accountId: 1, conversationId: 100 };

describe('messages behind a run that gave the customer away', () => {
  it.each([
    ['fails', step('j', 'jump', { step_id: 'gone' }), 'failed'],
    ['hands over', step('a', 'action', { code: 'x' }), 'handed_over'],
  ])('start nothing when it %s, and are released', async (_name, last, status) => {
    const world = createWorld({ flows: [flow(1, [ask, last])], code: ['handover'] });
    await world.say('hi', { id: '40' });
    const lock = (await world.deps.locks.acquire('1:c100'))!;
    await world.say('Ann', { id: '41' });
    await world.say('Bob', { id: '42' });
    await lock.release();
    await world.engine.drive(conversation);
    await world.engine.idle();
    await world.advance(0);
    expect(world.statuses()).toEqual([status]);
    expect(world.released.filter((r) => r.reason === 'not_taken').map((r) => r.messageId)).toEqual([42]);
  });
});

describe('a condition in code', () => {
  it('is not run again after a crash', async () => {
    const world = createWorld({
      flows: [flow(1, [step('c', 'condition', { mode: 'code', code: 'x' })])],
      code: [true, true],
    });
    let calls = 0;
    const evaluate = world.deps.runner!.evaluate;
    world.deps.runner!.evaluate = async (input) => {
      calls++;
      const answer = await evaluate(input);
      const write = world.store.saveRun.bind(world.store);
      world.store.saveRun = async () => {
        world.store.saveRun = write;
        throw new Error('the process died');
      };
      return answer;
    };
    await world.say('hi');
    await world.advance(120);
    expect(calls).toBe(1);
    expect(world.statuses()).toEqual(['failed']);
  });
});

describe('the rate cap without a conversation', () => {
  const event = (i: number) => ({
    accountId: 1, eventId: `e${i}`, event: 'ping', conversationId: null, contactId: null, inboxId: null, data: {},
  });

  it('counts what flows spawn', async () => {
    const fire = step('f', 'fire', { trigger_key: 'SYSTEM_EVENT', trigger_value: 'pong' });
    const world = createWorld({
      flows: [flow(1, [fire], [{ key: 'SYSTEM_EVENT', value: 'ping' }]), flow(2, [say], [{ key: 'SYSTEM_EVENT', value: 'pong' }])],
    });
    for (let i = 0; i < 35; i++) await world.engine.event(event(i));
    await world.engine.idle();
    expect(world.store.runs.filter((r) => r.flowId === 2)).toHaveLength(30);
    // Events themselves are not capped.
    expect(world.store.runs.filter((r) => r.flowId === 1)).toHaveLength(35);
  });

  it('does not count timers', async () => {
    const world = createWorld({ flows: [flow(1, [say], [{ key: 'REMINDER_EXPIRATION', value: 'x' }])] });
    for (let i = 0; i < 35; i++) {
      await world.store.setTimer({ accountId: 1, conversationId: null, runId: `r${i}`, identifier: 'x', firesAt: START });
    }
    await world.advance(1);
    expect(world.store.runs).toHaveLength(35);
  });

  it('lets sixty webhook runs of a flow start in a second', async () => {
    const world = createWorld({ flows: [flow(1, [say], [{ key: 'WEBHOOK', value: 'h' }])] });
    const start = () =>
      createRun(
        world.store,
        {
          accountId: 1, candidate: { flowId: 1, versionId: 10 }, key: 'WEBHOOK', value: 'h',
          conversationId: null, contactId: null, inboxId: null, context: newContext(),
        },
        START,
      );
    const runs = [];
    for (let i = 0; i < 61; i++) runs.push(await start());
    expect(runs.filter(Boolean)).toHaveLength(60);
  });
});

describe('a busy sandbox', () => {
  it('is waited for, not failed at once, when its queue is full', async () => {
    const sandbox = createCodeRunner({ sandbox: 'local', size: 1, limits: { wallMs: 25_000 } });
    const runner = sandbox.forAccount(1);
    const runs = Array.from({ length: 60 }, () => runner.runAction('return 1', {}));
    await expect(Promise.all(runs)).resolves.toHaveLength(60);
    sandbox.close();
  }, 30_000);
});

const ruby = ['ruby', 'C:/Ruby34-x64/bin/ruby.exe'].find((r) => spawnSync(r, ['-v']).status === 0);

describe('addresses omni-core can read', () => {
  const url = 'https://user@example.com/a b|{c}^`[d]?q=[1] |{}^`&p=100%#e#f[g]';

  async function sentAddress() {
    const card = { id: 'c', title: 'T', subtitle: '', media_url: url, buttons: [] };
    const world = createWorld({ flows: [flow(1, [step('c', 'carousel', { cards: [card], retry_count: 0 })])] });
    await world.say('hi');
    return (world.sent[0]!.items[0] as { cards: Array<{ media_url: string }> }).cards[0]!.media_url;
  }

  it('has nothing Ruby refuses left in it', async () => {
    const address = await sentAddress();
    expect(address).not.toMatch(/[|{}^` ]|%(?![0-9A-F]{2})/i);
    expect(address.split('#')).toHaveLength(2);
  });

  it.skipIf(!ruby)('is parsed by Ruby', async () => {
    const { status } = spawnSync(ruby!, ['-ruri', '-e', 'URI.parse(ARGV[0])', await sentAddress()]);
    expect(status).toBe(0);
  });
});

describe('a long answer', () => {
  it.each([[''], ['^a+$']])('is cut at the limit, whatever the pattern %j', async (regex) => {
    const question = step('ask', 'user_input', { question: 'Name?', parameter: 'name', regex, retry_count: 0 });
    const world = createWorld({ flows: [flow(1, [question])] });
    await world.say('hi');
    await world.say('a'.repeat(5_000));
    expect(world.statuses()).toEqual(['completed']);
    expect(world.store.runs[0]!.context.params['name']).toHaveLength(4_096);
  });
});

describe('a release omni-core does not take', () => {
  it.each([401, 403, 404, 500])('is asked again after a %i, and logged', async (code) => {
    const world = createWorld({ flows: [flow(1, [step('j', 'jump', { step_id: 'gone' })])] });
    world.failures.release.push(new CoreError(code, 'no'));
    await world.say('hi', { id: '41' });
    expect(world.released).toEqual([]);
    expect(world.logs.some((l) => l.includes('release') && l.includes('no'))).toBe(true);
    await world.advance(120);
    expect(world.released).toHaveLength(1);
  });

  it('is over when the conversation is gone', async () => {
    const world = createWorld({ flows: [flow(1, [step('j', 'jump', { step_id: 'gone' })])] });
    world.failures.release.push(new CoreError(404, 'not_found'));
    await world.say('hi', { id: '41' });
    await world.advance(120);
    expect(world.released).toEqual([]);
  });
});
