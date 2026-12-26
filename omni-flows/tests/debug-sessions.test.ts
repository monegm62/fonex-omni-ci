/** Design 11 Debug Console: a session runs the draft and reaches nobody (engine side). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlowVersion } from '../src/engine/types.js';
import { createDebugSessions, type DebugSessions } from '../src/observe/sessions.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

let sessions: DebugSessions | undefined;
afterEach(async () => {
  await sessions?.closeAll();
  sessions = undefined;
});

const version = (nodes: object[], edges: object[]): FlowVersion => ({
  id: 0,
  flowId: 1,
  flowType: 'web_chat',
  graph: graph(nodes, edges) as unknown as FlowVersion['graph'],
  configurations: {},
  configurationSchema: [],
  translations: {},
});
const chain = (...nodes: Array<ReturnType<typeof step>>) => {
  const all = [step('s', 'start'), ...nodes];
  return version(all, all.slice(1).map((n, i) => edge(all[i]!.id, n.id)));
};
const text = (id: string, body: string) => step(id, 'text', { responses: [{ id, text: body, delay: 0 }] });

type Event = [string, Record<string, unknown>];

async function open(draft: FlowVersion, options: Parameters<typeof createWorld>[0] = { flows: [] }, event: unknown = null) {
  const world = createWorld(options);
  sessions = createDebugSessions(world.deps);
  const events: Event[] = [];
  let closed = false;
  const runId = (await sessions.start({
    accountId: 1,
    userId: 101,
    mode: 'debug',
    version: draft,
    event,
    emit: (name, data) => void events.push([name, data as Record<string, unknown>]),
    closed: () => void (closed = true),
  }))!;
  await sessions.idle();
  const of = (name: string) => events.filter(([n]) => n === name).map(([, d]) => d);
  return { world, events, of, runId, closed: () => closed };
}

describe('a debug session', () => {
  it('runs the draft, streams run, steps and messages, and reaches nobody real', async () => {
    const s = await open(
      chain(
        text('a', 'Hello'),
        step('b', 'action', { code: 'x' }),
        step('t', 'set_timer', { identifier: 'later', hours: 1, minutes: 0, seconds: 0 }),
        step('i', 'initialize_conversation', { create: true, customer_id: '5', channel_id: '6' }),
      ),
      { flows: [], code: [{}] },
    );
    await s.world.advance(3_600 * 2);
    expect(s.events[0]).toEqual(['run', { run_id: s.runId }]);
    expect(s.of('message')).toEqual([{ items: [{ kind: 'text', text: 'Hello' }] }]);
    expect(s.of('step').map((r) => r.step_id)).toContain('i');
    // A called flow's rows stream in between: the screen tells them apart by their run.
    expect(s.of('step').every((r) => r.run_id === s.runId)).toBe(true);
    expect(s.of('step').find((r) => r.step_id === 'a' && r.event === 'end')).toMatchObject({
      step_type: 'text', step_status: 'EXCUTED', output: { items: [{ kind: 'text', text: 'Hello' }] },
    });
    expect(s.world.sent).toEqual([]);
    expect(s.world.actions).toEqual([]);
    expect(s.world.released).toEqual([]);
    expect(s.world.releaseJobs).toEqual([]);
    expect(s.world.store.runs.map((r) => r.mode)).toEqual(['debug']);
  });

  it('gives a handover action to nobody', async () => {
    const s = await open(chain(step('b', 'action', { code: 'x' })), { flows: [], code: ['handover'] });
    expect(s.world.actions).toEqual([]);
    expect(s.of('end')).toEqual([{ status: 'handed_over', reason: 'finished', error_type: null, error_message: null }]);
    expect(s.closed()).toBe(true);
  });

  it('waits for a reply from the same person, then ends once', async () => {
    const ask = step('q', 'user_input', { question: 'Name?', parameter: 'name' });
    const s = await open(chain(ask, text('a', 'Hi {{params.name}}')));
    expect(s.of('end')).toEqual([]);
    expect(await sessions!.send(s.runId, 1, 999, { text: 'x', payload: null })).toBe(false);
    expect(await sessions!.send(s.runId, 2, 101, { text: 'x', payload: null })).toBe(false);
    expect(await sessions!.send(s.runId, 1, 101, { text: 'Sam', payload: null })).toBe(true);
    await sessions!.idle();
    expect(s.of('message').at(-1)).toEqual({ items: [{ kind: 'text', text: 'Hi Sam' }] });
    expect(s.of('step').find((r) => r.event === 'reply')).toMatchObject({ input: { text: 'Sam' } });
    expect(s.of('end')).toHaveLength(1);
    expect(await sessions!.send(s.runId, 1, 101, { text: 'again', payload: null })).toBe(false);
  });

  it('cancels what waits when the caller leaves', async () => {
    const s = await open(chain(step('q', 'user_input', { question: 'Name?', parameter: 'name' })));
    await sessions!.abort(s.runId);
    expect(s.world.store.runs[0]!.status).toBe('cancelled');
    expect(s.of('end')).toMatchObject([{ reason: 'aborted', status: 'cancelled' }]);
  });

  it('runs no step when the caller is gone before the run exists', async () => {
    const world = createWorld({ flows: [] });
    // A database slower than the browser leaving.
    const create = world.store.createRun.bind(world.store);
    world.store.createRun = async (run) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return create(run);
    };
    sessions = createDebugSessions(world.deps);
    const names: string[] = [];
    const runId = (await sessions.start({
      accountId: 1, userId: 101, mode: 'test', event: null, closed: () => {},
      emit: (name) => void names.push(name),
      version: chain(text('a', 'Hello')),
    }))!;
    await sessions.abort(runId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(names).toEqual(['run', 'end']);
    expect(world.statuses().filter((status) => status !== 'cancelled')).toEqual([]);
    expect(world.store.state.steps).toEqual([]);
  });

  it('gives the event to the flow and masks secrets in every step', async () => {
    const s = await open(
      chain(step('v', 'set_variable', { variable: 'a', value: '{{payload.name}}' }), text('a', 'Key {{params.a}}')),
      { flows: [] },
      { name: 'Bearer abcdefgh12345678' },
    );
    expect(JSON.stringify(s.of('step'))).not.toContain('abcdefgh12345678');
    expect(JSON.stringify(s.world.store.state.steps)).not.toContain('abcdefgh12345678');
  });

  it('is left alone by the sweeper of the live engine', async () => {
    const s = await open(chain(step('q', 'user_input', { question: 'Name?', parameter: 'name' })));
    await s.world.advance(25 * 3_600);
    expect(s.world.store.runs[0]!.status).toBe('waiting');
  });

  it('stays with nobody whatever ids the event carries', async () => {
    const s = await open(
      chain(
        step('i', 'initialize_conversation', { create: false, conversation_id: '{{payload.conversationId}}' }),
        step('b', 'action', { code: 'x' }),
        text('a', 'Done'),
      ),
      { flows: [], code: [{}] },
      { conversationId: 100, contactId: 7, accountId: 2, context: { conversationId: 100 } },
    );
    const [run] = s.world.store.runs;
    expect(run).toMatchObject({ accountId: 1, contactId: null, inboxId: null, mode: 'debug' });
    expect(run!.conversationId).toBeLessThan(0);
    expect(run!.context.context.conversationId).toBeNull();
    expect([s.world.sent, s.world.actions, s.world.released]).toEqual([[], [], []]);
    expect(s.of('message')).toEqual([{ items: [{ kind: 'text', text: 'Done' }] }]);
  });

  it('ends by itself after its 30 minutes and cancels the run', async () => {
    vi.useFakeTimers();
    try {
      const world = createWorld({ flows: [] });
      sessions = createDebugSessions(world.deps);
      const ends: unknown[] = [];
      await sessions.start({
        accountId: 1, userId: 101, mode: 'test', event: null, closed: () => {},
        emit: (name, data) => void (name === 'end' && ends.push(data)),
        version: chain(step('q', 'user_input', { question: 'Name?', parameter: 'name' })),
      });
      await sessions.idle();
      await vi.advanceTimersByTimeAsync(30 * 60 * 1_000 - 1);
      expect(ends).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(ends).toMatchObject([{ reason: 'expired', status: 'cancelled' }]);
      expect(world.store.runs[0]!.status).toBe('cancelled');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['condition', { mode: 'rows', rows: [{ id: 'r', property: 'x', operator: '=', value: '' }] }, { result: 'true' }],
    ['set_variable', { variable: 'api_key', value: 'plain' }, { api_key: '••••' }],
    ['cancel_timer', { identifier: 'later' }, { identifier: 'later' }],
    ['action', { code: 'secret code' }, { params: { total: 3 } }],
  ])('records what a %s step was given and did', async (type, settings, output) => {
    const s = await open(chain(step('n', type, settings)), { flows: [], code: [{ total: 3 }] });
    const rows = s.of('step').filter((r) => r.step_id === 'n');
    expect(rows.find((r) => r.event === 'end')).toMatchObject({ output });
    const input = rows.find((r) => r.event === 'start')!.input;
    // Never a value or a literal: agents read this through the Inbox.
    const shown: Record<string, unknown> = {
      condition: { mode: 'rows', rows: [{ id: 'r', property: 'x', operator: '=' }] },
      set_variable: { variable: 'api_key' },
      cancel_timer: { identifier: 'later' },
      action: null,
    };
    expect(input).toEqual(shown[type]);
  });

  it('keeps a secret out of the stored steps and the stream, however it is named', async () => {
    const s = await open(
      chain(
        step('v', 'set_variable', { variable: 'params.api_key', value: 'plain-secret-1' }),
        step('a', 'action', { code: 'x' }),
        step('c', 'condition', { mode: 'rows', rows: [{ id: 'r', property: 'params.api_key', operator: '=', value: 'plain-secret-2' }] }),
      ),
      { flows: [], code: [{ secret_key: 'plain-secret-3', 'x-auth-token': 'plain-secret-4', 'a.client_secret': 'plain-secret-5', access_key: 'plain-secret-6', user_password: 'plain-secret-7', bearer_token: 'plain-secret-8' }] },
    );
    const seen = JSON.stringify([s.of('step'), s.world.store.state.steps]);
    expect(s.world.store.state.steps.map((r) => r.stepId)).toEqual(expect.arrayContaining(['v', 'a', 'c']));
    expect(seen).not.toContain('plain-secret');
  });

  it('keeps no NUL an action returned: Postgres would refuse the whole step', async () => {
    const s = await open(chain(step('a', 'action', { code: 'x' })), { flows: [], code: [{ note: 'a\u0000b' }] });
    expect(JSON.stringify(s.world.store.state.steps)).not.toContain('\\u0000');
    expect(s.world.store.state.steps.find((r) => r.stepId === 'a' && r.event === 'end')!.output).toEqual({ params: { note: 'ab' } });
  });

  it("marks each row with its run, so a called flow's are told apart", async () => {
    const called = {
      id: 2,
      graph: graph([step('s', 'start'), step('q', 'user_input', { question: 'Name?', parameter: 'name' })], [edge('s', 'q')]),
    };
    const s = await open(chain(step('g', 'grouped', { mode: 'flow', flow_id: 2 })), { flows: [called] });
    const runs = (id: string) => [...new Set(s.of('step').filter((r) => r.step_id === id).map((r) => r.run_id))];
    expect(runs('g')).toEqual([s.runId]);
    expect(runs('q')).toHaveLength(1);
    expect(runs('q')[0]).not.toBe(s.runId);
    expect(await sessions!.send(s.runId, 1, 101, { text: 'Sam', payload: null })).toBe(true);
    await sessions!.idle();
  });

  it('starts no called flow once the admin is gone', async () => {
    const called = {
      id: 2,
      graph: graph(
        [step('s', 'start'), step('p', 'api', { method: 'POST', url: 'https://api.example.test/pay', query: [], headers: [] })],
        [edge('s', 'p')],
      ),
    };
    const world = createWorld({ flows: [called] });
    sessions = createDebugSessions(world.deps);
    let runId = '';
    const create = world.store.createRun.bind(world.store);
    let left: Promise<void> | undefined;
    world.store.createRun = async (run) => {
      if (run.flowId === 2) {
        left = sessions!.abort(runId);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return create(run);
    };
    runId = (await sessions.start({
      accountId: 1, userId: 101, mode: 'debug', event: null, emit: () => {}, closed: () => {},
      version: chain(step('g', 'grouped', { mode: 'flow', flow_id: 2 })),
    }))!;
    await sessions.idle();
    await expect.poll(() => left !== undefined).toBe(true);
    await left;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(world.calls).toEqual([]);
    expect(world.store.runs.map((r) => r.status)).toEqual(world.store.runs.map(() => 'cancelled'));
  });

  it('never records an API step\'s query, body, headers or user info', async () => {
    const s = await open(
      chain(step('n', 'api', {
        method: 'POST', url: 'https://user:pw@api.example.test/a?token=q1', body: 'b1',
        query: [{ key: 'k', value: 'q2' }], headers: [{ key: 'X-Other', value: 'h1' }],
      })),
    );
    const start = s.of('step').find((r) => r.step_id === 'n' && r.event === 'start')!;
    expect(start.input).toEqual({ method: 'POST', url: 'https://api.example.test/a' });
  });

  it('does not wait for a timer it cannot see fire, nor for a cancelled one', async () => {
    const timer = (hours: number, minutes: number) =>
      step('t', 'set_timer', { identifier: 'later', hours, minutes, seconds: 0 });
    for (const draft of [chain(timer(1, 0)), chain(timer(0, 5), step('c', 'cancel_timer', { identifier: 'later' }))]) {
      const s = await open(draft);
      expect(s.of('end')).toMatchObject([{ reason: 'finished', status: 'completed' }]);
      await sessions!.closeAll();
    }
  });

  it('refuses one session too many', async () => {
    const world = createWorld({ flows: [] });
    sessions = createDebugSessions(world.deps, { maxPerAccount: 1 });
    const input = {
      accountId: 1, userId: 101, mode: 'test' as const, event: null, emit: () => {}, closed: () => {},
      version: chain(step('q', 'user_input', { question: 'Name?', parameter: 'name' })),
    };
    expect(await sessions.start(input)).toBeTruthy();
    expect(await sessions.start(input)).toBeNull();
    expect(await sessions.start({ ...input, accountId: 2 })).toBeTruthy();
  });
});

describe('retention', () => {
  it('keeps a finished run for as long as a timer it set is still to come', async () => {
    const world = createWorld({
      flows: [
        {
          id: 1,
          graph: graph(
            [
              step('s', 'start'),
              step('v', 'set_variable', { variable: 'order', value: '42' }),
              step('t', 'set_timer', { identifier: 'later', hours: 2_880, minutes: 0, seconds: 0 }),
            ],
            [edge('s', 'v'), edge('v', 't')],
          ),
          triggers: [{ key: 'NEW_MESSAGE' }],
        },
        { id: 2, graph: chain(text('a', 'Order {{params.order}}')).graph, triggers: [{ key: 'REMINDER_EXPIRATION', value: 'later' }] },
      ],
    });
    await world.say('hi');
    await world.advance(100 * 86_400);
    await world.engine.purge();
    await world.advance(21 * 86_400);
    expect(world.outbound()).toEqual(['Order 42']);
  });
});
