/** One finished settings object per node type, plus one that breaks a limit of it. */
export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const msg = (n: number, text = 'Sorry') => ({ id: uid(n), text });
const bot = (n: number, text = 'Hello') => ({ id: uid(n), text, delay: 1 });
const option = (n: number, title = 'Yes') => ({ id: uid(n), title, description: '', payload: [{ id: uid(n + 1), key: 'k', value: 'v' }] });
const tail = { retry_count: 1, failure_messages: [msg(900)], intents: [msg(901, 'buy')] };
const long = (n: number) => 'x'.repeat(n);

export interface NodeCase {
  valid: Record<string, unknown>;
  /** Over a limit, with the field and code a publish reports. */
  over?: { settings: Record<string, unknown>; field: string; code: string };
  ports: string[];
}

const simple = (valid: Record<string, unknown>, over?: NodeCase['over'], ports = ['out']): NodeCase => ({ valid, over, ports });
const with_ = (valid: Record<string, unknown>, field: string, value: unknown, code = 'too_long', at = field) => ({
  settings: { ...valid, [field]: value },
  field: at,
  code,
});

const userInput = { question: 'Name?', parameter: 'name', regex: '^[a-z]+$', error_message: 'Again', retry_count: 2 };
const condition = { mode: 'rows', rows: [{ id: uid(1), property: 'a', operator: '=', value: '1' }], code: '' };
const api = { url: 'https://api.example.com', method: 'POST', query: [], headers: [{ id: uid(2), key: 'Accept', value: 'json' }], body: '{}', response_parameter: 'r', swagger_url: '' };
const timer = { identifier: 't', hours: 0, minutes: 1, seconds: 0 };
const agent = { agent_id: 3, message: '{{context.lastMessage}}', response_parameter: 'r', structured: true, structured_schema: '{"type":"object"}' };
const carousel = { cards: [{ id: uid(3), title: 'Card', subtitle: '', media_url: '', buttons: [{ ...option(10), kind: 'flow', url: '' }] }], ...tail };
const dynamicCarousel = { title: 'T', subtitle: '', media_url: '', path: 'params.items', buttons: [{ ...option(20), kind: 'url', url: 'https://example.com' }], item_intent: 'i', item_service: 's', item_keys: [], ...tail };
const quick = { message: 'Pick', buttons: [option(30)], ...tail };
const dynamicQuick = { path: 'params.items', message: 'Pick', button: { title: 'Go', description: '', payload: [] }, ...tail };
const list = { header: 'H', body: 'B', footer: 'F', action_title: 'Open', rows: [option(40)], ...tail };
const dynamicList = { header: '', body: 'B', footer: '', path: 'params.rows', action_title: 'Open', button: { id: 'row_1', title: 'T', description: '', payload: [] }, item_intent: '', item_service: '', item_keys: [], ...tail };
const buttons = { header_type: 'text', header_link: '', body: 'B', footer: '', action_title: '', buttons: [option(50)], ...tail };

export const NODE_CASES: Record<string, NodeCase> = {
  user_input: simple(userInput, with_(userInput, 'retry_count', 11, 'invalid'), ['out', 'failure']),
  text: simple({ responses: [bot(60)] }, { settings: { responses: [{ ...bot(60), delay: 16 }] }, field: 'responses.0.delay', code: 'invalid' }),
  random_text: simple({ variations: [bot(61)] }, { settings: { variations: [bot(61, long(4097))] }, field: 'variations.0.text', code: 'too_long' }),
  condition: simple(condition, with_(condition, 'code', long(20_001)), ['true', 'false']),
  action: simple({ code: 'return 1', atomic: true, max_lock_seconds: 10 }, with_({ code: 'x' }, 'max_lock_seconds', 0, 'invalid')),
  api: simple(api, with_(api, 'url', long(4_097))),
  fire: simple({ trigger_key: 'INTENT', trigger_value: 'buy' }, with_({ trigger_key: 'INTENT' }, 'trigger_value', long(201))),
  set_variable: simple({ variable: 'a', value: '{{params.b}}' }, with_({ value: '1' }, 'variable', long(201))),
  set_timer: simple(timer, with_(timer, 'hours', -1, 'invalid')),
  cancel_timer: simple({ identifier: 't' }, with_({}, 'identifier', long(201))),
  initialize_conversation: simple(
    { create: true, conversation_id: '', customer_id: '1', channel_id: '2', channel_type: 'web' },
    with_({}, 'customer_id', long(201)),
  ),
  resume_flow: simple({}, with_({}, 'anything', 1, 'invalid')),
  grouped: simple({ mode: 'canvas', flow_id: null }, with_({}, 'flow_id', 'seven', 'invalid')),
  start_typing: simple({}),
  end_typing: simple({}),
  trigger_agent: simple(agent, with_(agent, 'message', long(4_097))),
  carousel: simple(carousel, { settings: { ...carousel, cards: [{ ...carousel.cards[0], title: long(81) }] }, field: 'cards.0.title', code: 'too_long' }, [`option:${uid(10)}`, 'failure']),
  dynamic_carousel: simple(dynamicCarousel, with_(dynamicCarousel, 'subtitle', long(81)), ['out', 'failure']),
  quick_replies: simple(quick, { settings: { ...quick, buttons: [option(30, long(21))] }, field: 'buttons.0.title', code: 'too_long' }, [`option:${uid(30)}`, 'failure']),
  dynamic_quick_reply: simple(dynamicQuick, with_(dynamicQuick, 'message', long(4_097)), ['out', 'failure']),
  interactive_list: simple(list, with_(list, 'header', long(61)), [`option:${uid(40)}`, 'failure']),
  dynamic_interactive_list: simple(dynamicList, with_(dynamicList, 'body', long(1_025)), ['out', 'failure']),
  interactive_button: simple(buttons, with_(buttons, 'buttons', [option(50), option(52), option(54), option(56)], 'too_many'), [`option:${uid(50)}`, 'failure']),
};
