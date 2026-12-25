/** What omni-core's controllers accept (Phase 8 S5), and the calls it asks of omni-flows. */
import { describe, expect, it } from 'vitest';
import { CoreError } from '../src/engine/ports.js';
import { createWorkspaceSync, needsSync } from '../src/engine/workspace-sync.js';
import { setupApp } from './helpers/auth.js';
import { createWorld } from './helpers/engine-world.js';
import { createFakeDb, type LoggedQuery } from './helpers/fake-db.js';
import { edge, graph, step } from './helpers/graph.js';

const one = (id: string, type: string, settings: object) => {
  return {
    id: 1,
    graph: graph([step('s', 'start'), step(id, type, settings)], [edge('s', id)]),
    triggers: [{ key: 'NEW_MESSAGE' as const }],
  };
};
const responses = (...texts: string[]) => ({ responses: texts.map((text, i) => ({ id: `r${i}`, text, delay: 0 })) });

describe('what is sent to omni-core', () => {
  it('leaves out a text that rendered empty', async () => {
    const world = createWorld({ flows: [one('t', 'text', responses('{{params.none}}', 'Hello'))] });
    await world.say('hi');
    expect(world.sent.map((b) => b.items)).toEqual([[{ kind: 'text', text: 'Hello' }]]);
    expect(world.statuses()).toEqual(['completed']);
  });

  it('calls nothing when every text is empty', async () => {
    const world = createWorld({ flows: [one('t', 'text', responses('{{params.none}}'))] });
    await world.say('hi');
    expect(world.sent).toEqual([]);
    expect(world.statuses()).toEqual(['completed']);
  });

  it('keeps a batch at 20 items, in order', async () => {
    const texts = Array.from({ length: 25 }, (_, i) => `m${i}`);
    const world = createWorld({ flows: [one('t', 'text', responses(...texts))] });
    await world.say('hi');
    expect(world.sent.map((b) => b.items.length)).toEqual([20, 5]);
    expect(new Set(world.sent.map((b) => b.batchId)).size).toBe(2);
    expect(world.outbound()).toEqual(texts);
  });

  it('drops buttons without a title and addresses that are not web addresses', async () => {
    const carousel = one('c', 'carousel', {
      cards: [
        {
          id: 'k', title: 'T', subtitle: '', media_url: '{{params.none}}x.png',
          buttons: [
            { id: 'a', title: '{{params.none}}', kind: 'reply' },
            { id: 'b', title: 'Site', kind: 'url', url: 'javascript:alert(1)' },
            { id: 'c', title: 'Yes', kind: 'reply' },
          ],
        },
      ],
    });
    const world = createWorld({ flows: [carousel] });
    await world.say('hi');
    const [item] = world.sent[0]!.items;
    expect(item).toMatchObject({ kind: 'cards', cards: [{ media_url: '', buttons: [{ title: 'Yes' }] }] });
    expect((item as { cards: Array<{ buttons: unknown[] }> }).cards[0]!.buttons).toHaveLength(1);
  });

  it('fails, so the customer is handed on, when no button is left and no failure path is drawn', async () => {
    const world = createWorld({
      flows: [one('q', 'quick_replies', { message: 'Pick', buttons: [{ id: 'a', title: '{{params.none}}' }] })],
    });
    await world.say('hi');
    expect(world.sent).toEqual([]);
    expect(world.statuses()).toEqual(['failed']);
  });

  it.each(['account_mismatch', 'contact_blocked', 'template_not_allowed', 'invalid_items', 'window_closed'])(
    'does not send again after %s',
    async (code) => {
      const world = createWorld({ flows: [one('t', 'text', responses('Hello'))] });
      world.failures.messages.push(new CoreError(code === 'window_closed' ? 409 : 422, code));
      await world.say('hi');
      await world.advance(120);
      expect(world.sent).toEqual([]);
      expect(world.statuses()).toEqual(['failed']);
    },
  );

  it.each(['handover_timeout', 'bot_handover', 'out_of_working_hours', 'conversation_resolved', 'conversation_created'])(
    'names the system event %s in its messages only when it may post where others may not',
    async (name) => {
      const world = createWorld({
        flows: [
          {
            id: 1,
            graph: graph(
              [step('s', 'start'), step('f', 'grouped', { mode: 'flow', flow_id: 2 })],
              [edge('s', 'f')],
            ),
            triggers: [{ key: 'SYSTEM_EVENT' as const, value: name }],
          },
          { id: 2, graph: one('t', 'text', responses('Hello')).graph },
        ],
      });
      await world.engine.event({
        accountId: 1, eventId: 'e', event: name, conversationId: 100, contactId: 7, inboxId: 8, data: {},
      });
      await world.engine.idle();
      expect(world.outbound()).toEqual(['Hello']);
      expect(world.sent[0]!.systemEvent).toBe(name === 'conversation_created' ? undefined : name);
    },
  );
});

describe('telling omni-core about a workspace', () => {
  function setup(failures = 0) {
    const state = { active: true, timeout: 100_000, outOfHours: [] as string[] };
    const { db } = createFakeDb((q: LoggedQuery) => {
      if (q.sql.includes('union')) return [{ account_id: '1' }, { account_id: '2' }];
      if (q.sql.includes('"flow_triggers"')) {
        return q.params[0] === 1 ? state.outOfHours.map((type) => ({ type })) : [];
      }
      if (q.sql.includes('"automation_settings"')) return [{ handover_timeout_sec: state.timeout }];
      return state.active && q.params[0] === 1 ? [{ id: '1' }] : [];
    });
    const calls: Array<[number, boolean, number, string[]]> = [];
    const sync = createWorkspaceSync(db, async (account, active, timeout, outOfHours) => {
      if (failures-- > 0) throw new Error('down');
      calls.push([account, active, timeout, outOfHours]);
    });
    return { state, calls, sync };
  }

  it('tells every workspace at start-up, within the range omni-core takes', async () => {
    const { calls, sync } = setup();
    await sync.all();
    expect(calls).toEqual([[1, true, 86_400, []], [2, false, 86_400, []]]);
  });

  it('names the types of the live out-of-hours flows, so omni-core keeps its own text back', async () => {
    const { state, calls, sync } = setup();
    state.outOfHours = ['whatsapp', 'general'];
    await sync.changed(1);
    expect(calls).toEqual([[1, true, 86_400, ['whatsapp', 'general']]]);
  });

  it('keeps a failed call and sends the latest state later', async () => {
    const { state, calls, sync } = setup(1);
    await sync.changed(1);
    expect(calls).toEqual([]);
    state.active = false;
    state.timeout = 60;
    await sync.flush();
    expect(calls).toEqual([[1, false, 60, []]]);
    await sync.flush();
    expect(calls).toHaveLength(1);
  });

  it('does not repeat a call omni-core refused', async () => {
    const { db } = createFakeDb(() => []);
    let calls = 0;
    const sync = createWorkspaceSync(db, async () => {
      calls++;
      throw new CoreError(404, 'not_found');
    });
    await sync.changed(1);
    await sync.flush();
    expect(calls).toBe(1);
  });

  it('does not pile up calls while omni-core is slow', async () => {
    const { db } = createFakeDb(() => []);
    let calls = 0;
    let release = () => {};
    const sync = createWorkspaceSync(db, async () => {
      calls++;
      if (calls === 1) await new Promise<void>((resolve) => (release = resolve));
      throw new CoreError(0, 'unreachable');
    });
    const first = sync.changed(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const later = Array.from({ length: 10 }, () => sync.flush());
    release();
    await Promise.all([first, ...later]);
    // The one under way and the one waiting for it, however often the sweeper asked.
    expect(calls).toBe(2);
  });

  it('knows which studio writes change it', () => {
    expect(needsSync('POST', '/v1/flows/:id/publish')).toBe(true);
    expect(needsSync('PATCH', '/v1/flows/:id/activation')).toBe(true);
    expect(needsSync('DELETE', '/v1/flows/:id')).toBe(true);
    expect(needsSync('PUT', '/v1/flows/:id/triggers')).toBe(true);
    expect(needsSync('PUT', '/v1/settings')).toBe(true);
    expect(needsSync('GET', '/v1/settings')).toBe(false);
    expect(needsSync('PUT', '/v1/flows/:id/draft')).toBe(false);
  });

  it('is told after a successful studio write, not after a refused one', async () => {
    const changed: number[] = [];
    const repo = {
      getByAccount: async () => null,
      upsert: async (s: { accountId: number; intentConfidenceThreshold: number; handoverTimeoutSec: number; languageDetection: boolean }) => s,
    };
    const { app, headersFor } = await setupApp({
      settingsRepo: repo as never,
      workspaceChanged: (account) => void changed.push(account),
    });
    const put = async (payload: object) =>
      app.inject({ method: 'PUT', url: '/v1/settings', payload, headers: await headersFor('admin', 3) });
    await put({ intent_confidence_threshold: 500 });
    await put({ intent_confidence_threshold: 50, handover_timeout_sec: 60, language_detection: false });
    expect(changed).toEqual([3]);
  });
});

describe('when omni-core refuses or is away', () => {
  const hello = one('t', 'text', responses('Hello'));
  const away = (times: number) => Array.from({ length: times }, () => new CoreError(503, 'busy'));
  const passTime = async (world: ReturnType<typeof createWorld>) => {
    for (let i = 0; i < 12; i++) await world.advance(120);
  };

  it('keeps trying through an outage longer than the crash limit', async () => {
    const world = createWorld({ flows: [hello] });
    world.failures.messages.push(...away(6));
    await world.say('hi');
    await passTime(world);
    expect(world.outbound()).toEqual(['Hello']);
    expect(world.statuses()).toEqual(['completed']);
  });

  it('gives up saying the message was not sent', async () => {
    const world = createWorld({ flows: [hello] });
    world.failures.messages.push(...away(20));
    await world.say('hi');
    await passTime(world);
    expect(world.statuses()).toEqual(['failed']);
    expect(world.store.runs[0]!.errorMessage).toBe('The message was not sent: busy');
  });

  it('cancels, not fails, a late run of a resolved conversation', async () => {
    const world = createWorld({ flows: [hello] });
    world.failures.messages.push(new CoreError(409, 'human_owns'));
    await world.say('hi');
    expect(world.statuses()).toEqual(['cancelled']);
  });

  it('names the system event on an action too', async () => {
    const act = one('a', 'action', { code: 'x' });
    const world = createWorld({
      flows: [{ ...act, triggers: [{ key: 'SYSTEM_EVENT' as const, value: 'conversation_resolved' }] }],
      code: ['handover'],
    });
    await world.engine.event({
      accountId: 1, eventId: 'e', event: 'conversation_resolved', conversationId: 100, contactId: 7, inboxId: 8, data: {},
    });
    await world.engine.idle();
    expect(world.actions.map((a) => a.systemEvent)).toEqual(['conversation_resolved']);
  });

  it('cancels the run when a person holds the conversation an action is for', async () => {
    const world = createWorld({ flows: [one('a', 'action', { code: 'x' })], code: ['handover'] });
    world.deps.core.action = async () => {
      throw new CoreError(409, 'human_owns');
    };
    await world.say('hi');
    expect(world.statuses()).toEqual(['cancelled']);
  });
});
