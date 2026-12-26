/** A flow never keeps a customer away from a person (Meta's handover rule). */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asksForPerson } from '../src/engine/human-request.js';
import { normalize } from '../src/engine/match.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

/** One list for this service and omni-ai. The person alone ("موظف") is left to the flow's question. */
const words = JSON.parse(
  readFileSync(new URL('../../dev/shared-tests/customer-words.json', import.meta.url), 'utf8'),
) as {
  asks_for_a_person: { yes: string[]; only_the_ai_agent: string[]; no: string[] };
  arabic_cleaning: Array<{ text: string; clean?: string; flows?: string }>;
};
const person = words.asks_for_a_person;

describe('a request for a person', () => {
  it.each(person.yes)('is seen in "%s"', (text) => expect(asksForPerson(text)).toBe(true));
  it.each([...person.no, ...person.only_the_ai_agent])('is not seen in "%s"', (text) => expect(asksForPerson(text)).toBe(false));
});

describe('the cleaning of Arabic words', () => {
  // An example with its own `flows` value names a difference that is on purpose.
  it.each(words.arabic_cleaning)('reads $text as the other services do', ({ text, clean, flows }) => {
    expect(normalize(text)).toBe(clean ?? flows);
  });
});

describe('a flow that asks something', () => {
  const button = (title: string) => ({ id: title, title, description: '', payload: [] });
  const menu = step('ask', 'quick_replies', {
    message: 'Pick', buttons: [button('Prices'), button('Talk to an agent')], retry_count: 5, failure_messages: [], intents: [],
  });
  const flow = (asking: object, port: string) => ({
    id: 1,
    graph: graph(
      [step('s', 'start'), asking, step('end', 'text', { responses: [{ id: 'r', text: 'Thanks {{params.name}}', delay: 0 }] })],
      [edge('s', 'ask'), edge('ask', 'end', port)],
    ),
    triggers: [{ key: 'NEW_MESSAGE' as const }],
  });
  const question = step('ask', 'user_input', { question: 'Name?', parameter: 'name', retry_count: 1 });

  it.each([['a question', question, 'out'], ['a menu', menu, 'option:Prices']])(
    'hands over at %s when the customer asks for a person',
    async (_name, asking, port) => {
      const world = createWorld({ flows: [flow(asking, port)] });
      await world.say('hi');
      await world.say('عايز اكلم موظف');

      expect(world.actions).toMatchObject([{ key: 'handover' }]);
      expect(world.statuses()).toEqual(['handed_over']);
      expect(world.outbound().join()).not.toContain('Thanks');
    },
  );

  it('takes the menu entry that says the same, where the flow has one', async () => {
    const world = createWorld({ flows: [flow(menu, 'option:Talk to an agent')] });
    await world.say('hi');
    await world.say('Talk to an agent');

    expect(world.actions).toEqual([]);
    expect(world.outbound().at(-1)).toContain('Thanks');
  });
});
