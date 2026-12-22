import { invalid } from '../http/errors.js';

/**
 * Node type identifiers: the 24 palette nodes of design section 7, Start, and the engine-only
 * Jump. The editor (S3) and the engine (S4) use the same list.
 */
export const NODE_TYPES = [
  'start', 'jump', 'user_input', 'text', 'random_text', 'condition', 'action', 'api', 'fire',
  'set_variable', 'set_timer', 'cancel_timer', 'initialize_conversation', 'resume_flow',
  'grouped', 'start_typing', 'end_typing', 'trigger_agent', 'carousel', 'dynamic_carousel',
  'quick_replies', 'dynamic_quick_reply', 'interactive_list', 'dynamic_interactive_list',
  'interactive_button', 'note',
] as const;

export const FLOW_TYPES = ['web_chat', 'facebook', 'whatsapp', 'general'] as const;

export const TRIGGER_KEYS = [
  'INTENT', 'NEW_MESSAGE', 'SYSTEM_EVENT', 'REMINDER_EXPIRATION', 'RUN_FLOW', 'WEBHOOK',
  'EXECUTE_FLOW', 'RESUME_FLOWS',
] as const;

const SYSTEM_EVENTS = [
  'conversation_created', 'conversation_resolved', 'handover_timeout', 'bot_handover',
  'out_of_working_hours', 'conversation_inactive', 'conversation_auto_closed',
];

const SCALAR_CONFIG_TYPES = [
  'text', 'integer', 'number', 'boolean', 'array', 'object', 'single_select', 'multi_select',
];
const MAX_TABLE_COLUMNS = 5;
const MAX_STEPS = 2_000;
const MAX_EDGES = 10_000;
const MAX_GROUP_DEPTH = 5;

export const name = { type: 'string', maxLength: 120 } as const;
export const description = { type: 'string', maxLength: 2_000 } as const;
export const versionLabel = { type: 'string', minLength: 1, maxLength: 50 } as const;

const key = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,63}$' } as const;
const options = { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 200 } } as const;

export const configurationSchema = {
  type: 'array',
  maxItems: 100,
  items: {
    type: 'object',
    required: ['key', 'type'],
    additionalProperties: false,
    properties: {
      key,
      type: { enum: [...SCALAR_CONFIG_TYPES, 'table'] },
      dynamic: { type: 'boolean' },
      dynamic_source: { enum: ['workgroup', 'agent', 'channel'] },
      options,
      columns: {
        type: 'array',
        items: {
          type: 'object',
          required: ['name', 'key', 'type'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 120 },
            key,
            type: { enum: SCALAR_CONFIG_TYPES },
            options,
          },
        },
      },
    },
  },
} as const;

export const translations = {
  type: 'object',
  additionalProperties: {
    type: 'object',
    additionalProperties: { type: 'string', maxLength: 4_096 },
  },
} as const;

export const triggers = {
  type: 'array',
  maxItems: 50,
  items: {
    type: 'object',
    required: ['trigger_key'],
    additionalProperties: false,
    properties: {
      id: { type: 'integer' }, // what GET returns; ignored on save
      trigger_key: { enum: TRIGGER_KEYS },
      trigger_value: { type: 'string', maxLength: 200 },
      priority: { type: 'integer', minimum: -1_000, maximum: 1_000 },
    },
  },
} as const;

export interface Trigger {
  trigger_key: (typeof TRIGGER_KEYS)[number];
  trigger_value?: string;
  priority?: number;
}

export interface ConfigurationEntry {
  key: string;
  type: string;
  columns?: Array<{ key: string; type: string }>;
}

export interface Step {
  id: string;
  type: string;
  steps?: Step[];
  edges?: Edge[];
  [extra: string]: unknown;
}

export interface Edge {
  id?: string;
  source: string;
  target: string;
  [extra: string]: unknown;
}

export interface Graph {
  steps: Step[];
  edges: Edge[];
  [extra: string]: unknown;
}

const unique = (values: string[]) => new Set(values).size === values.length;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function checkTriggers(list: Trigger[]): void {
  for (const { trigger_key: triggerKey, trigger_value: value = '' } of list) {
    if (triggerKey === 'SYSTEM_EVENT' && !SYSTEM_EVENTS.includes(value)) {
      throw invalid(`SYSTEM_EVENT value must be one of: ${SYSTEM_EVENTS.join(', ')}`);
    }
    if ((triggerKey === 'INTENT' || triggerKey === 'REMINDER_EXPIRATION') && !value.trim()) {
      throw invalid(`${triggerKey} needs a value`);
    }
  }
  if (!unique(list.map((t) => JSON.stringify([t.trigger_key, t.trigger_value ?? ''])))) {
    throw invalid('The same trigger is listed twice');
  }
}

export function checkConfigurationSchema(entries: ConfigurationEntry[]): void {
  if (!unique(entries.map((e) => e.key))) throw invalid('Configuration keys must be unique');
  for (const entry of entries) {
    if (entry.type !== 'table') continue;
    const columns = entry.columns ?? [];
    if (columns.length < 1) throw invalid('At least one column is required for table type');
    if (columns.length > MAX_TABLE_COLUMNS) {
      throw invalid(`A table takes at most ${MAX_TABLE_COLUMNS} columns`);
    }
    if (!unique(columns.map((c) => c.key))) throw invalid('Column keys must be unique');
  }
}

/** Shape, known node types, unique ids and edges that lead somewhere; groups included. */
export function checkGraph(graph: unknown): asserts graph is Graph {
  const ids = new Set<string>();
  const edges: unknown[] = [];

  const walk = (level: unknown, depth: number): void => {
    if (!isObject(level) || !Array.isArray(level.steps) || !Array.isArray(level.edges)) {
      throw invalid('A graph needs steps and edges arrays');
    }
    for (const step of level.steps as unknown[]) {
      if (!isObject(step) || typeof step.id !== 'string' || !step.id || step.id.length > 64) {
        throw invalid('Every step needs an id of at most 64 characters');
      }
      if (!(NODE_TYPES as readonly unknown[]).includes(step.type)) {
        throw invalid(`Unknown node type: ${String(step.type).slice(0, 64)}`);
      }
      if (ids.has(step.id)) throw invalid('Step ids must be unique');
      ids.add(step.id);
      if (ids.size > MAX_STEPS) throw invalid(`A flow takes at most ${MAX_STEPS} steps`);
      if (step.steps !== undefined || step.edges !== undefined) {
        if (depth >= MAX_GROUP_DEPTH) throw invalid('Groups are nested too deeply');
        walk(step, depth + 1);
      }
    }
    // One by one: spreading a huge array overflows the call stack.
    for (const edge of level.edges as unknown[]) {
      if (edges.push(edge) > MAX_EDGES) throw invalid(`A flow takes at most ${MAX_EDGES} edges`);
    }
  };

  walk(graph, 0);
  for (const edge of edges) {
    if (!isObject(edge) || !ids.has(edge.source as string) || !ids.has(edge.target as string)) {
      throw invalid('Every edge must join two steps of the flow');
    }
  }
}
