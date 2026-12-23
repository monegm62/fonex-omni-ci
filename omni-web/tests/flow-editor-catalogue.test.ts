/** The editor against the server's own catalogue (omni-flows), so the two cannot drift apart unseen. */
import { describe, expect, it } from 'vitest';
import { NODE_TYPES as SERVER_TYPES, portsOf, settingsSchema } from '../../omni-flows/src/flows/catalogue';
import {
  NODE_TYPES,
  checkSettings,
  createStep,
  duplicateStep,
  limitFor,
  maxItems,
  option,
  outputPorts,
  type Step,
} from '@/modules/automation-studio/editor/graph';

type Schema = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The part of JSON schema the catalogue uses. Returns the paths that do not fit. */
function misfits(schema: Schema, value: unknown, path = 'settings'): string[] {
  if (value === null) return schema.nullable ? [] : [path];
  if (schema.enum) return schema.enum.includes(value) ? [] : [path];
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) ? [] : [path];
    case 'integer':
      return Number.isInteger(value) && (value as number) >= schema.minimum && (value as number) <= schema.maximum ? [] : [path];
    case 'boolean':
      return typeof value === 'boolean' ? [] : [path];
    case 'array':
      return Array.isArray(value) && value.length <= (schema.maxItems ?? Infinity)
        ? value.flatMap((item, i) => misfits(schema.items, item, `${path}.${i}`))
        : [path];
    default: {
      if (typeof value !== 'object' || Array.isArray(value)) return [path];
      const object = value as Record<string, unknown>;
      const missing = (schema.required ?? []).filter((key: string) => !(key in object)).map((key: string) => `${path}.${key}`);
      return [
        ...missing,
        ...Object.entries(object).flatMap(([key, child]) => {
          const inner = schema.properties?.[key];
          if (inner) return misfits(inner, child, `${path}.${key}`);
          return schema.additionalProperties === false ? [`${path}.${key}`] : [];
        }),
      ];
    }
  }
}

const channels = ['web_chat', 'facebook', 'whatsapp', 'general'] as const;
const make = (type: string) => createStep(type, type, { x: 0, y: 0 });

/** A step with an item in every list, so list entries are checked as well. */
function filled(type: string): Step {
  const step = make(type);
  const s = step.settings;
  const msg = () => ({ id: crypto.randomUUID(), text: '' });
  if ('failure_messages' in s) Object.assign(s, { failure_messages: [msg()], intents: [msg()] });
  if ('item_keys' in s) s.item_keys = [{ id: crypto.randomUUID(), key: '', value: '' }];
  if (type === 'api') s.headers = [{ id: crypto.randomUUID(), key: '', value: '' }];
  if (type === 'interactive_button') s.buttons = [option(), option(), option()];
  return step;
}

describe('editor and server catalogue', () => {
  it('know the same node types', () => {
    expect([...SERVER_TYPES].filter((t) => t !== 'start' && t !== 'jump')).toEqual([...NODE_TYPES]);
  });

  it.each(['start', ...NODE_TYPES])('a new %s passes Save on every channel, and so does its copy', (type) => {
    for (const channel of channels) {
      for (const step of [make(type), filled(type), duplicateStep(filled(type))]) {
        expect(misfits(settingsSchema(type, channel), step.settings)).toEqual([]);
      }
    }
  });

  it.each(NODE_TYPES)('%s has the same output ports on both sides', (type) => {
    const step = filled(type);
    expect(outputPorts(step).map((p) => p.id)).toEqual(portsOf(type, step.settings));
  });

  /** The editor must hold every limit the server has, or a Save fails late. */
  it.each(NODE_TYPES)('%s: the editor never lets through more than the server takes', (type) => {
    for (const channel of channels) {
      const walk = (schema: Schema, path: string) => {
        // List item ids (they alone have a minLength) are the editor's own uuids.
        if (schema.type === 'string' && schema.maxLength && !schema.minLength) {
          expect(limitFor(type, path, channel), `${type} ${path} ${channel}`).toBeLessThanOrEqual(schema.maxLength);
        }
        if (schema.type === 'array') expect(maxItems(type, path), `${type} ${path}`).toBeLessThanOrEqual(schema.maxItems);
        if (schema.items) walk(schema.items, `${path}.0`);
        for (const [key, child] of Object.entries(schema.properties ?? {})) walk(child as Schema, path ? `${path}.${key}` : key);
      };
      walk(settingsSchema(type, channel) as Schema, '');
    }
  });

  it('holds dynamic lists to a 20-character action title and intents to the message cap', () => {
    const step = make('dynamic_interactive_list');
    step.settings.action_title = 'x'.repeat(21);
    step.settings.intents = [{ id: 'a', text: 'x'.repeat(1025) }];
    expect(checkSettings(step, 'whatsapp').map((i) => i.path)).toEqual(['action_title', 'intents.0.text']);
  });
});

describe('channel message limits', () => {
  /** A field the server caps per channel must be capped by the editor too, not only never exceeded. */
  it.each(NODE_TYPES)('%s: the editor holds every channel-capped field to the server cap', (type) => {
    const walk = (narrow: Schema, wide: Schema, path: string) => {
      if (narrow.type === 'string' && narrow.maxLength !== wide.maxLength) {
        expect(limitFor(type, path, 'whatsapp'), `${type} ${path}`).toBe(narrow.maxLength);
      }
      if (narrow.items) walk(narrow.items, wide.items, `${path}.0`);
      for (const [key, child] of Object.entries(narrow.properties ?? {})) {
        walk(child as Schema, wide.properties[key], path ? `${path}.${key}` : key);
      }
    };
    walk(settingsSchema(type, 'whatsapp') as Schema, settingsSchema(type, 'general') as Schema, '');
  });

  it('lets an agent prompt run to the server cap on every channel', () => {
    for (const channel of channels) expect(limitFor('trigger_agent', 'message', channel)).toBe(4096);
  });
});
