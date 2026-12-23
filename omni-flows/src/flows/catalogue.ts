/**
 * The node catalogue (design section 7, S3 contract): the only place that says which node types
 * exist, how the palette names them, on which channels they show, what their settings may hold,
 * what a publish needs filled and which output ports they have.
 */
export const FLOW_TYPES = ['web_chat', 'facebook', 'whatsapp', 'general'] as const;
export type FlowType = (typeof FLOW_TYPES)[number];

export type Settings = Record<string, unknown>;
export const isObject = (value: unknown): value is Settings =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const list = (value: unknown): Settings[] => (Array.isArray(value) ? value.filter(isObject) : []);

/**
 * Characters of one message; web chat and general have no channel limit, only the text cap.
 * Facebook also serves Instagram (1000): the engine cuts there.
 */
const MESSAGE_LIMIT: Record<FlowType, number> = {
  web_chat: 4_096,
  facebook: 2_000,
  whatsapp: 1_024,
  general: 4_096,
};

const str = (max = 4_096) => ({ type: 'string', maxLength: max });
const int = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
const oneOf = (...values: string[]) => ({ enum: ['', ...values] });
const bool = { type: 'boolean' };
const ref = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, nullable: true };
const itemId = { type: 'string', minLength: 1, maxLength: 64 };
const obj = (properties: object, required: string[] = []) => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});
const arr = (items: object, maxItems = 100) => ({ type: 'array', maxItems, items });
/** An entry of a list inside settings; its id comes from the browser. */
const item = (properties: object) => obj({ id: itemId, ...properties }, ['id']);

const kv = arr(item({ key: str(200), value: str() }));
const option = (title = 20, detail = 1_000) => ({ title: str(title), description: str(detail), payload: kv });
const flowButton = item({ ...option(), kind: oneOf('flow', 'url'), url: str() });
const itemData = { item_intent: str(200), item_service: str(200), item_keys: kv };

function schemas(message: number): Record<string, object> {
  const bot = arr(item({ text: str(message), delay: int(0, 15) }));
  const msgs = arr(item({ text: str(message) }));
  const tail = { retry_count: int(0, 10), failure_messages: msgs, intents: msgs };
  return {
    start: obj({}),
    jump: { type: 'object' },
    resume_flow: obj({}),
    start_typing: obj({}),
    end_typing: obj({}),
    user_input: obj({
      question: str(message), parameter: str(200), regex: str(500), error_message: str(message),
      retry_count: int(0, 10),
    }),
    text: obj({ responses: bot }),
    random_text: obj({ variations: bot }),
    condition: obj({
      mode: { enum: ['rows', 'code'] },
      rows: arr(item({ property: str(), operator: oneOf('=', '>', '<', '>=', '<=', '&', '|'), value: str() })),
      code: str(20_000),
    }),
    action: obj({ handover: bool, code: str(20_000), atomic: bool, max_lock_seconds: int(1, 3_600) }),
    api: obj({
      swagger_url: str(), url: str(), method: oneOf('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'),
      query: kv, headers: kv, body: str(65_536), response_parameter: str(200),
    }),
    fire: obj({ trigger_key: oneOf('INTENT', 'NEW_MESSAGE', 'SYSTEM_EVENT', 'WEBHOOK'), trigger_value: str(200) }),
    set_variable: obj({ variable: str(200), value: str() }),
    set_timer: obj({ identifier: str(200), hours: int(0, 100_000), minutes: int(0, 100_000), seconds: int(0, 100_000) }),
    cancel_timer: obj({ identifier: str(200) }),
    initialize_conversation: obj({
      create: bool, conversation_id: str(200), customer_id: str(200), channel_id: str(200), channel_type: str(200),
    }),
    grouped: obj({ mode: { enum: ['flow', 'canvas'] }, flow_id: ref }),
    trigger_agent: obj({
      agent_id: ref, message: str(), response_parameter: str(200), structured: bool,
      structured_schema: str(65_536),
    }),
    carousel: obj({
      cards: arr(item({ title: str(80), subtitle: str(80), media_url: str(), buttons: arr(flowButton) })),
      ...tail,
    }),
    dynamic_carousel: obj({
      title: str(80), subtitle: str(80), media_url: str(), path: str(200), buttons: arr(flowButton),
      ...itemData, ...tail,
    }),
    quick_replies: obj({ message: str(message), buttons: arr(item(option())), ...tail }),
    dynamic_quick_reply: obj({ path: str(200), message: str(message), button: obj(option()), ...tail }),
    interactive_list: obj({
      header: str(60), body: str(4_096), footer: str(60), action_title: str(20), rows: arr(item(option(24, 72))),
      ...tail,
    }),
    dynamic_interactive_list: obj({
      header: str(60), body: str(1_024), footer: str(60), path: str(200), action_title: str(20),
      button: obj({ id: str(200), ...option() }), ...itemData, ...tail,
    }),
    interactive_button: obj({
      header_type: oneOf('image', 'video', 'document', 'text'), header_link: str(), body: str(1_024),
      footer: str(60), action_title: str(20), buttons: arr(item(option()), 3), ...tail,
    }),
    note: obj({ title: str(200), comment: str() }),
  };
}

// Built once per channel: compiled validators are cached by schema object.
const SCHEMAS = Object.fromEntries(FLOW_TYPES.map((type) => [type, schemas(MESSAGE_LIMIT[type])]));
export const settingsSchema = (nodeType: string, flowType: FlowType) => SCHEMAS[flowType][nodeType];

const ALL: readonly FlowType[] = FLOW_TYPES;
const WHATSAPP: readonly FlowType[] = ['whatsapp', 'general'];
/** Palette order; names and descriptions are the reference texts, word for word. */
const PALETTE: Array<[type: string, name: string, description: string, platforms?: readonly FlowType[]]> = [
  ['user_input', 'User Input', 'Capture user input or response'],
  ['text', 'Text', 'Display a static text message'],
  ['random_text', 'Random Text', 'Choose and display a random text from a set of options'],
  ['condition', 'Condition', 'Evaluate a condition for flow control'],
  ['action', 'Action', 'Execute a predefined action or function'],
  ['api', 'API', 'Make an API call to an external service'],
  ['fire', 'Fire', 'Trigger an event or webhook'],
  ['set_variable', 'Set Variable', 'Assign a value to a variable'],
  ['set_timer', 'Set Timer', 'Schedule a timed event'],
  ['cancel_timer', 'Cancel Timer', 'Cancel a previously scheduled timer'],
  ['initialize_conversation', 'Initialize Conversation', 'Initialize a new conversation session'],
  ['resume_flow', 'Resume Flow', 'Continue execution of a paused flow'],
  ['grouped', 'Grouped', 'Group related steps together'],
  ['start_typing', 'Start Typing', 'Show typing indicator to user'],
  ['end_typing', 'End Typing', 'Hide typing indicator'],
  ['trigger_agent', 'Trigger Agent', 'Invoke an AI agent and capture its response'],
  ['carousel', 'Carousel', 'Display a carousel of items'],
  ['dynamic_carousel', 'Dynamic Carousel', 'Display a dynamic carousel with content from an external source'],
  ['quick_replies', 'Quick Replies', 'Show quick reply buttons for user response'],
  ['dynamic_quick_reply', 'Dynamic QuickReply', 'Show dynamic quick reply buttons based on external data'],
  ['interactive_list', 'Interactive List', 'Display an interactive list of selectable items', WHATSAPP],
  ['dynamic_interactive_list', 'Dynamic Interactive List', 'Show a dynamic interactive list based on external data', WHATSAPP],
  ['interactive_button', 'Interactive Button', 'Show interactive buttons for user input', WHATSAPP],
  ['note', 'Note', 'Add a note to the flow'],
];

/** Start and the engine-only Jump are not in the palette. */
export const NODE_TYPES: readonly string[] = ['start', 'jump', ...PALETTE.map(([type]) => type)];

export const allowedOn = (nodeType: string, flowType: FlowType): boolean =>
  nodeType === 'start' ||
  PALETTE.some(([type, , , platforms = ALL]) => type === nodeType && platforms.includes(flowType));

/** Field path → most characters, items or value, read off the settings schema. */
function limitsOf(schema: unknown, path: string[] = [], out: Record<string, number> = {}) {
  if (!isObject(schema) || schema === itemId) return out;
  const max = schema.maxLength ?? schema.maxItems ?? schema.maximum;
  if (typeof max === 'number' && max !== ref.maximum) out[path.join('.')] = max;
  if (isObject(schema.items)) limitsOf(schema.items, [...path, '*'], out);
  for (const [key, child] of Object.entries(isObject(schema.properties) ? schema.properties : {})) {
    limitsOf(child, [...path, key], out);
  }
  return out;
}

export interface PaletteItem {
  type: string;
  name: string;
  description: string;
  category: string;
  limits: Record<string, number>;
}

export const paletteFor = (flowType: FlowType): PaletteItem[] =>
  PALETTE.filter(([type]) => allowedOn(type, flowType)).map(([type, name, description]) => ({
    type,
    name,
    description,
    category: 'ACTION',
    limits: limitsOf(settingsSchema(type, flowType)),
  }));

/** Every option a step offers: buttons, rows and the buttons of its cards. */
export const optionsOf = (settings: Settings): Settings[] => [
  ...list(settings.buttons),
  ...list(settings.rows),
  ...list(settings.cards).flatMap((card) => list(card.buttons)),
];

const CHOICE = ['carousel', 'quick_replies', 'interactive_list', 'interactive_button'];
export const isChoice = (nodeType: string): boolean => CHOICE.includes(nodeType) || nodeType === 'dynamic_carousel';

export function portsOf(nodeType: string, settings: Settings): string[] {
  if (nodeType === 'note') return [];
  if (nodeType === 'condition') return ['true', 'false'];
  if (CHOICE.includes(nodeType)) {
    const flowOptions = optionsOf(settings).filter((o) => o.kind !== 'url');
    return [...flowOptions.map((o) => `option:${String(o.id)}`), 'failure'];
  }
  if (nodeType === 'user_input' || nodeType.startsWith('dynamic_')) return ['out', 'failure'];
  return ['out'];
}

const TAIL = ['failure_messages.*.text', 'intents.*.text'];
const urls = (buttons: unknown, at: string) =>
  list(buttons).flatMap((b, i) => (b.kind === 'url' ? [`${at}.${i}.url`] : []));
/** Field paths that must be filled before a flow can run; `*` is every entry of a list. */
const REQUIRED: Record<string, (s: Settings) => string[]> = {
  user_input: () => ['question', 'parameter'],
  text: () => ['responses', 'responses.*.text'],
  random_text: () => ['variations', 'variations.*.text'],
  condition: (s) =>
    s.mode === 'code' ? ['code'] : ['rows', 'rows.*.property', 'rows.*.operator', 'rows.*.value'],
  action: (s) => (s.handover === true ? [] : ['code']),
  api: () => ['url', 'method', 'query.*.key', 'headers.*.key'],
  // A new message needs no value; the other triggers are matched by it.
  fire: (s) => (s.trigger_key === 'NEW_MESSAGE' ? ['trigger_key'] : ['trigger_key', 'trigger_value']),
  set_variable: () => ['variable'],
  set_timer: () => ['identifier'],
  cancel_timer: () => ['identifier'],
  initialize_conversation: (s) => {
    const byCustomer = ['customer_id', 'channel_id', 'channel_type'];
    if (s.create === true) return byCustomer;
    return s.conversation_id || byCustomer.every((field) => s[field]) ? [] : ['conversation_id'];
  },
  grouped: (s) => (s.mode === 'flow' ? ['flow_id'] : ['mode']),
  trigger_agent: (s) => ['agent_id', 'message', ...(s.structured === true ? ['structured_schema'] : [])],
  carousel: (s) => [
    'cards',
    'cards.*.title',
    'cards.*.buttons.*.title',
    ...list(s.cards).flatMap((card, c) => urls(card.buttons, `cards.${c}.buttons`)),
    ...TAIL,
  ],
  dynamic_carousel: (s) => ['title', 'path', 'buttons.*.title', ...urls(s.buttons, 'buttons'), ...TAIL],
  quick_replies: () => ['message', 'buttons', 'buttons.*.title', ...TAIL],
  dynamic_quick_reply: () => ['path', 'message', 'button.title', ...TAIL],
  interactive_list: () => ['body', 'action_title', 'rows', 'rows.*.title', ...TAIL],
  dynamic_interactive_list: () => ['body', 'path', 'action_title', 'button.id', 'button.title', ...TAIL],
  interactive_button: (s) => [
    'body',
    'buttons',
    'buttons.*.title',
    ...(['image', 'video', 'document'].includes(s.header_type as string) ? ['header_link'] : []),
    ...TAIL,
  ],
};

const blank = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && !value.trim()) ||
  (Array.isArray(value) && value.length === 0);

function emptyAt(value: unknown, [head, ...rest]: string[], at: string[]): string[] {
  if (head === undefined) return blank(value) ? [at.join('.')] : [];
  if (head === '*') {
    return Array.isArray(value) ? value.flatMap((v, i) => emptyAt(v, rest, [...at, String(i)])) : [];
  }
  // A list position, as in `buttons.0.url`, reads the list itself.
  const child = isObject(value) || Array.isArray(value) ? (value as Settings)[head] : undefined;
  return emptyAt(child, rest, [...at, head]);
}

/** The required fields this step has left empty. */
export const emptyRequired = (nodeType: string, settings: Settings): string[] =>
  (REQUIRED[nodeType]?.(settings) ?? []).flatMap((path) => emptyAt(settings, path.split('.'), []));
