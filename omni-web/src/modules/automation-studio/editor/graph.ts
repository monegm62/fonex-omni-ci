/**
 * The flow graph of docs/phase-8-s3-contract.md and its rules: defaults, ports, ids, checks and
 * auto-arrange. Pure functions; no React and no canvas library.
 */

export interface Position {
  x: number;
  y: number;
}
export interface Step {
  id: string;
  type: string;
  name: string;
  position: Position;
  settings: Record<string, unknown>;
  width?: number;
  height?: number;
  steps?: Step[];
  edges?: Edge[];
}
export interface Edge {
  id: string;
  source: string;
  target: string;
  source_port: string;
}
export interface Canvas {
  steps: Step[];
  edges: Edge[];
}
export interface Viewport extends Position {
  zoom: number;
}
export interface Draft extends Canvas {
  viewport: Viewport;
}

export interface TextItem {
  id: string;
  text: string;
  delay: number;
}
export interface Msg {
  id: string;
  text: string;
}
export interface Kv {
  id: string;
  key: string;
  value: string;
}
export interface Option {
  id: string;
  title: string;
  description: string;
  payload: Kv[];
  kind?: 'flow' | 'url';
  url?: string;
}
export interface Card {
  id: string;
  title: string;
  subtitle: string;
  media_url: string;
  buttons: Option[];
}
export interface Row {
  id: string;
  property: string;
  operator: string;
  value: string;
}

/** The 24 palette nodes, in the reference's order. */
export const NODE_TYPES = [
  'user_input', 'text', 'random_text', 'condition', 'action', 'api', 'fire', 'set_variable', 'set_timer',
  'cancel_timer', 'initialize_conversation', 'resume_flow', 'grouped', 'start_typing', 'end_typing',
  'trigger_agent', 'carousel', 'dynamic_carousel', 'quick_replies', 'dynamic_quick_reply',
  'interactive_list', 'dynamic_interactive_list', 'interactive_button', 'note',
] as const;

export const OPERATORS = ['=', '>', '<', '>=', '<=', '&', '|'];

/** `crypto.randomUUID` needs a secure context; a plain-http install must still get real ids. */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
  );
}

export const textItem = (): TextItem => ({ id: uuid(), text: '', delay: 0 });
export const message = (): Msg => ({ id: uuid(), text: '' });
export const kv = (): Kv => ({ id: uuid(), key: '', value: '' });
export const option = (): Option => ({ id: uuid(), title: '', description: '', payload: [] });
export const flowButton = (): Option => ({ ...option(), kind: 'flow', url: '' });
export const card = (): Card => ({ id: uuid(), title: '', subtitle: '', media_url: '', buttons: [flowButton()] });
export const row = (): Row => ({ id: uuid(), property: '', operator: '', value: '' });

const tail = () => ({ retry_count: 0, failure_messages: [], intents: [] });
const itemData = () => ({ item_intent: '', item_service: '', item_keys: [] });
const headed = () => ({ header: '', body: '', footer: '', action_title: '' });
const none = () => ({});

const DEFAULTS: Record<string, () => Record<string, unknown>> = {
  start: none,
  resume_flow: none,
  start_typing: none,
  end_typing: none,
  user_input: () => ({ question: '', parameter: '', regex: '', error_message: '', retry_count: 0 }),
  text: () => ({ responses: [textItem()] }),
  random_text: () => ({ variations: [textItem()] }),
  condition: () => ({ mode: 'rows', rows: [row()], code: '' }),
  action: () => ({ code: '', atomic: false, max_lock_seconds: 10 }),
  api: () => ({ swagger_url: '', url: '', method: '', query: [], headers: [], body: '', response_parameter: '' }),
  fire: () => ({ trigger_key: '', trigger_value: '' }),
  set_variable: () => ({ variable: '', value: '' }),
  set_timer: () => ({ identifier: '', hours: 0, minutes: 0, seconds: 0 }),
  cancel_timer: () => ({ identifier: '' }),
  initialize_conversation: () => ({ create: false, conversation_id: '', customer_id: '', channel_id: '', channel_type: '' }),
  grouped: () => ({ mode: 'canvas', flow_id: null }),
  trigger_agent: () => ({ agent_id: null, message: '', response_parameter: '', structured: false, structured_schema: '' }),
  carousel: () => ({ cards: [card()], ...tail() }),
  dynamic_carousel: () => ({
    title: '', subtitle: '', media_url: '', path: '', buttons: [flowButton()], ...itemData(), ...tail(),
  }),
  quick_replies: () => ({ message: '', buttons: [option()], ...tail() }),
  dynamic_quick_reply: () => ({ path: '', message: '', button: { title: '', description: '', payload: [] }, ...tail() }),
  interactive_list: () => ({ ...headed(), rows: [option()], ...tail() }),
  dynamic_interactive_list: () => ({
    ...headed(), path: '', button: { id: '', title: '', description: '', payload: [] }, ...itemData(), ...tail(),
  }),
  interactive_button: () => ({
    header_type: 'text', header_link: '', body: '', footer: '', action_title: '', buttons: [option()], ...tail(),
  }),
  note: () => ({ title: '', comment: '' }),
};

export const NOTE_SIZE = { width: 220, height: 130 };
/** The server's deepest nesting of canvases inside Grouped steps. */
export const MAX_GROUP_DEPTH = 5;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a new entry of the list `key` looks like; a card filled in gets no button of its own. */
function itemOf(type: string, key: string): (() => object) | undefined {
  switch (key) {
    case 'responses':
    case 'variations':
      return textItem;
    case 'rows':
      return type === 'condition' ? row : option;
    case 'cards':
      return () => ({ ...card(), buttons: [] });
    case 'buttons':
      return type === 'carousel' || type === 'dynamic_carousel' ? flowButton : option;
    case 'failure_messages':
    case 'intents':
      return message;
    case 'query':
    case 'headers':
    case 'item_keys':
    case 'payload':
      return kv;
    default:
      return undefined;
  }
}

function fill(type: string, given: unknown, defaults: object): Json {
  const out: Json = { ...defaults, ...(isObject(given) ? given : {}) };
  for (const [key, value] of Object.entries(out)) {
    const item = itemOf(type, key);
    const nested = (defaults as Json)[key];
    if (Array.isArray(value) && item) out[key] = value.map((entry) => fill(type, entry, item()));
    else if (isObject(value) && isObject(nested)) out[key] = fill(type, value, nested);
  }
  return out;
}

/** An imported file may leave out anything but a step's id and type. */
export function completeStep(step: Step, index: number, nameOf: (type: string) => string): Step {
  const settings = fill(step.type, step.settings, (DEFAULTS[step.type] ?? none)());
  const given = step.settings as Json | undefined;
  if (step.type === 'grouped' && !given?.mode && typeof given?.flow_id === 'number') settings.mode = 'flow';
  const at = step.position;
  return {
    ...step,
    ...(step.type === 'note' ? { width: step.width ?? NOTE_SIZE.width, height: step.height ?? NOTE_SIZE.height } : {}),
    name: typeof step.name === 'string' && step.name ? step.name : nameOf(step.type),
    position: Number.isFinite(at?.x) && Number.isFinite(at?.y) ? at : { x: 340, y: START_AT.y + index * 90 },
    settings,
  };
}

export function createStep(type: string, name: string, position: Position): Step {
  const step: Step = { id: uuid(), type, name, position, settings: (DEFAULTS[type] ?? none)() };
  return type === 'note' ? { ...step, ...NOTE_SIZE } : step;
}

const START_AT = { x: 60, y: 40 };

/** Exactly one Start per canvas; the editor adds it to an empty one. */
export function withStart(canvas: Partial<Canvas> | undefined): Canvas {
  const steps = canvas?.steps ?? [];
  const edges = canvas?.edges ?? [];
  if (steps.some((s) => s.type === 'start')) return { steps, edges };
  return { steps: [createStep('start', 'Start', START_AT), ...steps], edges };
}

export function emptyDraft(draft: Partial<Draft> | undefined): Draft {
  return { ...withStart(draft), viewport: draft?.viewport ?? { x: 0, y: 0, zoom: 1 } };
}

export const hasInput = (type: string) => type !== 'start' && type !== 'note';

export interface Port {
  id: string;
  kind: 'out' | 'true' | 'false' | 'failure' | 'option';
  /** The option's title. */
  title?: string;
}

const OUT: Port = { id: 'out', kind: 'out' };
const FAILURE: Port = { id: 'failure', kind: 'failure' };
const optionPort = (o: Option): Port => ({ id: `option:${o.id}`, kind: 'option', title: o.title });
const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

export function outputPorts(step: Step): Port[] {
  const s = step.settings;
  switch (step.type) {
    case 'note':
      return [];
    case 'condition':
      return [{ id: 'true', kind: 'true' }, { id: 'false', kind: 'false' }];
    case 'user_input':
    case 'dynamic_carousel':
    case 'dynamic_quick_reply':
    case 'dynamic_interactive_list':
      return [OUT, FAILURE];
    case 'carousel':
      return [
        ...list<Card>(s.cards).flatMap((c) => list<Option>(c.buttons).filter((b) => b.kind !== 'url').map(optionPort)),
        FAILURE,
      ];
    case 'quick_replies':
    case 'interactive_button':
      return [...list<Option>(s.buttons).map(optionPort), FAILURE];
    case 'interactive_list':
      return [...list<Option>(s.rows).map(optionPort), FAILURE];
    default:
      return [OUT];
  }
}

/** Removes the edges leaving ports the step no longer has (a deleted option takes its edge). */
export function pruneEdges(step: Step, edges: Edge[]): Edge[] {
  const ports = new Set(outputPorts(step).map((p) => p.id));
  const kept = edges.filter((e) => e.source !== step.id || ports.has(e.source_port));
  return kept.length === edges.length ? edges : kept;
}

/** Every object inside a list is an item with its own identity; a lone object (a typed Button ID) is not. */
function freshIds(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => {
      const copy = freshIds(item);
      return copy && typeof copy === 'object' && 'id' in copy ? { ...copy, id: uuid() } : copy;
    });
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, freshIds(child)]));
}

export function duplicateStep(step: Step): Step {
  return {
    ...step,
    id: uuid(),
    position: { x: step.position.x + 40, y: step.position.y + 60 },
    settings: freshIds(step.settings) as Record<string, unknown>,
  };
}

export type ProblemCode =
  | 'required' | 'too_long' | 'invalid' | 'too_many' | 'not_reachable' | 'not_connected' | 'not_allowed' | 'not_found' | 'cycle';

export interface SettingsIssue {
  path: string;
  code: ProblemCode;
  /** Blocking issues keep the step from being saved; the rest wait for publish. */
  blocking: boolean;
}

export const NAME_LIMIT = 120;

const CHOICE_LIMITS = { 'buttons.title': 20 };
/** Character limits shown as a counter, by settings path (list positions left out), design section 7. */
const LIMITS: Record<string, Record<string, number>> = {
  carousel: { 'cards.title': 80, 'cards.subtitle': 80, 'cards.buttons.title': 20 },
  dynamic_carousel: { title: 80, subtitle: 80, ...CHOICE_LIMITS },
  quick_replies: CHOICE_LIMITS,
  dynamic_quick_reply: { 'button.title': 20 },
  interactive_list: { header: 60, body: 4096, footer: 60, action_title: 20, 'rows.title': 24, 'rows.description': 72 },
  dynamic_interactive_list: { header: 60, body: 1024, footer: 60, action_title: 20, 'button.id': 200, 'button.title': 20 },
  note: { title: 200, comment: 4096 },
  // A prompt for the agent, not a message on the channel.
  trigger_agent: { message: 4096 },
  interactive_button: { header: 60, body: 1024, footer: 60, action_title: 20, ...CHOICE_LIMITS },
};
const MESSAGE_PATHS = ['responses.text', 'variations.text', 'message', 'question', 'error_message', 'failure_messages.text', 'intents.text'];
const NUMBER_RANGES: Record<string, [number, number]> = {
  retry_count: [0, 10],
  delay: [0, 15],
  hours: [0, 100_000],
  minutes: [0, 100_000],
  seconds: [0, 100_000],
  max_lock_seconds: [1, 3600],
};

/** Messenger 2000 · WhatsApp 1024; a flow for no single platform is held to the server's text cap. */
export function messageLimit(channel: string): number {
  if (channel === 'whatsapp') return 1024;
  return channel === 'facebook' ? 2000 : 4096;
}

const settingsKey = (path: string) => path.split('.').filter((part) => !/^\d+$/.test(part)).join('.');

export function countedLimit(type: string, path: string, channel: string): number | undefined {
  const key = settingsKey(path);
  return LIMITS[type]?.[key] ?? (MESSAGE_PATHS.includes(key) ? messageLimit(channel) : undefined);
}

/** The server's other caps (omni-flows catalogue), by the field's own name; no counter for these. */
const CAPS: Record<string, number> = {
  parameter: 200, response_parameter: 200, trigger_value: 200, variable: 200, identifier: 200, conversation_id: 200,
  customer_id: 200, channel_id: 200, channel_type: 200, path: 200, item_intent: 200, item_service: 200, key: 200,
  regex: 500, description: 1_000, code: 20_000, structured_schema: 65_536,
};
const TEXT_CAP = 4_096;

export function limitFor(type: string, path: string, channel: string): number {
  const name = settingsKey(path).split('.').pop()!;
  if (type === 'api' && name === 'body') return 65_536;
  return countedLimit(type, path, channel) ?? CAPS[name] ?? TEXT_CAP;
}

export const maxItems = (type: string, path: string) => (type === 'interactive_button' && path === 'buttons' ? 3 : 100);

function validRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

function validJson(source: string): boolean {
  try {
    JSON.parse(source);
    return true;
  } catch {
    return false;
  }
}

/** Limits, ranges and formats. An empty field is never an error here (that is publish's check). */
export function checkSettings(step: Step, channel: string): SettingsIssue[] {
  const issues: SettingsIssue[] = [];
  const add = (path: string, code: ProblemCode, blocking = true) => issues.push({ path, code, blocking });
  if (step.name.length > NAME_LIMIT) add('name', 'too_long');

  const walk = (value: unknown, path: string) => {
    if (typeof value === 'string') {
      if (value.length > limitFor(step.type, path, channel)) add(path, 'too_long');
    } else if (typeof value === 'number') {
      const range = NUMBER_RANGES[path.split('.').pop()!];
      if (range && !(Number.isInteger(value) && value >= range[0] && value <= range[1])) add(path, 'invalid');
    } else if (value && typeof value === 'object') {
      if (Array.isArray(value) && value.length > maxItems(step.type, path)) add(path, 'too_many');
      Object.entries(value).forEach(([key, child]) => walk(child, path ? `${path}.${key}` : key));
    }
  };
  walk(step.settings, '');

  const s = step.settings;
  if (step.type === 'user_input' && s.regex && !validRegex(String(s.regex))) add('regex', 'invalid', false);
  if (step.type === 'trigger_agent' && s.structured && s.structured_schema && !validJson(String(s.structured_schema))) {
    add('structured_schema', 'invalid', false);
  }
  return issues;
}

/** `settings.cards[0].title` and `cards.0.title` are the same field. */
export function normalizeField(field: string | null | undefined): string {
  return (field ?? '').replace(/\[(\d+)\]/g, '.$1').replace(/^settings\./, '');
}

const COLUMN = 280;
const GAP = 40;

/** Columns by longest distance from Start (loops ignored), rows in the order met. Notes stay put. */
export function arrange(steps: Step[], edges: Edge[]): Step[] {
  const nodes = steps.filter((s) => s.type !== 'note');
  const next = new Map<string, string[]>(nodes.map((s) => [s.id, []]));
  for (const edge of edges) if (next.has(edge.target)) next.get(edge.source)?.push(edge.target);

  // Depth-first order without back edges; iterative so that a very long chain cannot overflow.
  const state = new Map<string, 'open' | 'done'>();
  const back = new Set<string>();
  const order: string[] = [];
  const roots = [...nodes.filter((s) => s.type === 'start'), ...nodes];
  for (const root of roots) {
    if (state.has(root.id)) continue;
    state.set(root.id, 'open');
    const stack = [{ id: root.id, child: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1];
      const target = next.get(top.id)![top.child++];
      if (target === undefined) {
        state.set(top.id, 'done');
        order.unshift(top.id);
        stack.pop();
      } else if (state.get(target) === 'open') {
        back.add(`${top.id}>${target}`);
      } else if (!state.has(target)) {
        state.set(target, 'open');
        stack.push({ id: target, child: 0 });
      }
    }
  }

  const depth = new Map<string, number>();
  for (const id of order) {
    for (const target of next.get(id)!) {
      if (back.has(`${id}>${target}`)) continue;
      depth.set(target, Math.max(depth.get(target) ?? 0, (depth.get(id) ?? 0) + 1));
    }
  }

  const bottom = new Map<number, number>();
  return steps.map((step) => {
    if (step.type === 'note') return step;
    const column = depth.get(step.id) ?? 0;
    const y = bottom.get(column) ?? START_AT.y;
    const ports = outputPorts(step).length;
    bottom.set(column, y + 56 + (ports > 1 ? ports * 40 : 0) + GAP);
    return { ...step, position: { x: START_AT.x + column * COLUMN, y } };
  });
}
