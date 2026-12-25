/** B1-B3: a supervisor's table drives a menu without the canvas being opened. */
import { describe, expect, it } from 'vitest';
import { CoreError } from '../src/engine/ports.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const pair = (key: string, value: string) => ({ id: key, key, value });
const texts = (text: string) => ({ responses: [{ id: 'r', text, delay: 0 }] });
const fail = [{ id: 'f', text: 'Please choose' }];

/** menu from the table → the entry's reply → (only for "handover" entries) the offer of a person. */
function flow(menu: 'dynamic_quick_reply' | 'dynamic_interactive_list') {
  const item = { title: '{{item.name}}', description: '', payload: [] };
  return {
    id: 1,
    graph: graph(
      [
        step('s', 'start'),
        step('m', menu, {
          path: 'config.offers',
          message: 'Offers',
          header: '',
          body: 'Offers',
          footer: '',
          action_title: 'Pick',
          button: item,
          item_keys: [pair('reply', '{{item.reply}}'), pair('mode', '{{item.mode}}')],
          retry_count: 1,
          failure_messages: fail,
          intents: [],
        }),
        step('t', 'text', texts('{{params.reply}}')),
        step('c', 'condition', {
          mode: 'rows',
          rows: [{ id: 'c0', property: 'params.mode', operator: '=', value: 'handover' }],
          code: '',
        }),
        step('q', 'quick_replies', {
          message: 'Need more help?',
          buttons: [{ id: 'y', title: 'Talk to an agent', description: '', payload: [] }],
          retry_count: 0,
          failure_messages: fail,
          intents: [],
        }),
        step('a', 'action', { handover: true }),
      ],
      [edge('s', 'm'), edge('m', 't'), edge('t', 'c'), edge('c', 'q', 'true'), edge('q', 'a', 'option:y')],
    ),
    configuration_schema: [{ key: 'offers', type: 'table' }],
    triggers: [{ key: 'NEW_MESSAGE' as const }],
  };
}

const rows = () => [
  { data: { name: 'Gold', reply: 'Gold costs 10', mode: 'reply' } },
  { data: { name: 'Silver', reply: 'Silver costs 5', mode: 'handover' } },
  { data: { name: 'Later', reply: 'x', mode: 'reply' }, starts_at: '2027-02-01T00:00:00Z' },
];

function setup(menu: 'dynamic_quick_reply' | 'dynamic_interactive_list' = 'dynamic_quick_reply') {
  const table = rows();
  // No code and no sandbox: the handover is a setting of the Action step.
  const world = createWorld({ flows: [flow(menu)], tables: { 1: { offers: table } } });
  return { world, table };
}

const titles = (item: unknown) => {
  const shown = item as { buttons?: Array<{ title: string }>; rows?: Array<{ title: string }> };
  return (shown.buttons ?? shown.rows)!.map((b) => b.title);
};

describe('a handover where there is no conversation', () => {
  it('fails the run: nobody was called', async () => {
    const hook = {
      id: 1,
      graph: graph([step('s', 'start'), step('a', 'action', { handover: true })], [edge('s', 'a')]),
      triggers: [{ key: 'WEBHOOK' as const, value: 'go' }],
    };
    const world = createWorld({ flows: [hook] });
    await world.engine.webhook({ accountId: 1, flowId: 1, name: 'go', payload: {} });
    await world.engine.idle();
    expect(world.actions).toEqual([]);
    expect(world.statuses()).toEqual(['failed']);
  });
});

describe('a handover of a conversation the flow no longer has', () => {
  it('cancels the run: it never says it called someone', async () => {
    const taken = {
      id: 1,
      graph: graph([step('s', 'start'), step('a', 'action', { handover: true })], [edge('s', 'a')]),
      triggers: [{ key: 'NEW_MESSAGE' as const }],
    };
    const world = createWorld({ flows: [taken] });
    world.deps.core.action = async () => {
      throw new CoreError(409, 'human_owns');
    };
    await world.say('hi');
    expect(world.statuses()).toEqual(['cancelled']);
  });
});

describe.each(['dynamic_quick_reply', 'dynamic_interactive_list'] as const)('bot content in a %s', (menu) => {
  it('shows the entries that are on and started, and only replies for a reply entry', async () => {
    const { world } = setup(menu);
    await world.say('hi');
    expect(titles(world.outbound()[0])).toEqual(['Gold', 'Silver']);
    await world.say('Gold');
    expect(world.outbound().slice(1)).toEqual(['Gold costs 10']);
    expect(world.actions).toEqual([]);
    expect(world.statuses()).toEqual(['completed']);
  });

  it('replies and then offers a person for a handover entry, who gets the customer only if asked', async () => {
    const { world } = setup(menu);
    await world.say('hi');
    await world.say('Silver');
    expect(world.outbound()[1]).toBe('Silver costs 5');
    expect(titles(world.outbound()[2])).toEqual(['Talk to an agent']);
    expect(world.actions).toEqual([]);
    await world.say('Talk to an agent');
    expect(world.actions.map((a) => a.key)).toEqual(['handover']);
    expect(world.statuses()).toEqual(['handed_over']);
  });

  it('hands the customer on, not silence, when every entry is off and nothing is drawn for that', async () => {
    const { world, table } = setup(menu);
    for (const row of table) Object.assign(row, { active: false });
    await world.say('hi');
    expect(world.outbound()).toEqual([]);
    expect(world.statuses()).toEqual(['failed']);
    expect(world.released).toHaveLength(1);
  });

  it('answers with the text the entry has now, not the one it had when the menu was shown', async () => {
    const { world, table } = setup(menu);
    await world.say('hi');
    table[0]!.data.reply = 'Gold costs 12';
    await world.say('Gold');
    expect(world.outbound().slice(1)).toEqual(['Gold costs 12']);
  });

  it.each([
    ['switched off', { active: false }],
    ['past its end date', { ends_at: '2026-12-31T00:00:00Z' }],
  ])('refuses an entry %s after the menu was shown', async (_name, change) => {
    const { world, table } = setup(menu);
    await world.say('hi');
    Object.assign(table[0]!, change);
    await world.say('Gold', { payload: 'o:m:0' });
    expect(world.outbound().slice(1)).toEqual(['Please choose']);
    expect(world.statuses()).toEqual(['waiting']);
  });
});
