/** A flow never keeps a customer away from a person (Meta's handover rule). */
import { describe, expect, it } from 'vitest';
import { asksForPerson } from '../src/engine/human-request.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

// The lists of omni-ai/tests/test_human_request.py; the person alone is left to the question.
const ASKS = [
  'I want to talk to a human', 'can I speak with a real person?', 'please connect me to an agent', 'transfer me to someone',
  'I need a human agent', 'عايز اكلم موظف', 'عاوز أتكلم مع حد', 'ممكن اكلم خدمة العملاء؟', 'أريد التحدث مع موظف',
  'أريد التحدث إلى موظف', 'حولني لموظف', 'خلي حد يكلمني', 'مش فاهم حاجة، عايز موظف', 'محتاجة أكلم إنسان', '3ayez akalem 7ad',
  // The words of our own notice and menus.
  'عايز اكلم حد',
  'حولني لحد',
  'وصلني لموظف',
  'عايز موظف',
  'محتاج حد يساعدني',
  'عايز حد من خدمة العملاء يكلمني',
  'أريد التحدث إلى أحد الوكلاء',
  'عايز اكلم وكيل',
  'عايز أكلم حد من خدمة العملاء',
  'اريد التحدث إلى خدمة العملاء',
  'حولني لوكيل',
  'حولني لأحد الوكلاء لو سمحت',
  'ممكن اكلم الوكلاء',
  'أريد التحدث مع أحد موظفي خدمة العملاء',
  'عاوز وكيل من فضلك',
  'I want to ask for a person',
  'can I ask for a person?',
  'I need a person please',
  '3ayza akalem mowazaf', 'momken akalem 5edmet el 3omala', '7awelny le mowazaf',
];
const DOES_NOT_ASK = [
  // "لحد" is "until"; somebody to carry or to hire is not somebody to talk to.
  'عايزه لحد البيت',
  'ممكن لحد البيت؟',
  'محتاجه لحد يوم الخميس',
  'ممكن لحد امتى التوصيل',
  'محتاج حد يوصلي الاوردر',
  'عايز موظف استقبال اوظفه',
  'عايز أحد الموديلات',
  // A dealer, a power of attorney, one of the products.
  'عايز اكلم وكيل معتمد',
  'عايز وكيل سيارات',
  'اريد التحدث إلى وكيل سيارات في القاهرة',
  'محتاج وكيل معتمد لقطع الغيار',
  'هل عندكم وكيل معتمد في طنطا؟',
  'عايز توكيل',
  'محتاج أعمل توكيل',
  'اريد التوكيل الرسمي',
  'أريد أحد المنتجات',
  'I want an authorised dealer',
  'I want to talk to an authorised dealer',
  'where is your authorised dealer',
  'I need a person to carry the box',
  'مش عايز اكلم وكيل',
  'وكيل',
  'موظف', 'agent', 'customer service', 'Where is my order?', 'مش عايز اكلم موظف', 'مش محتاج موظف', 'مش عايز حد يكلمني',
  'مش محتاج حد يتواصل معايا', "I don't want to talk to a human", 'no need to speak to an agent', 'msh 3ayez akalem 7ad',
  'الموظف بتاع التوصيل كان مش محترم', 'عايز اشتكي من موظف التوصيل', 'the delivery agent was rude', 'I want a travel agent bag',
  'هكلم حد في البيت وارد عليك', 'عايز اعرف مواعيد خدمة التوصيل', 'عايز اشتري موبايل', 'Nour', '',
];

describe('a request for a person', () => {
  it.each(ASKS)('is seen in "%s"', (text) => expect(asksForPerson(text)).toBe(true));
  it.each(DOES_NOT_ASK)('is not seen in "%s"', (text) => expect(asksForPerson(text)).toBe(false));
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
