/** Limits that must be omni-core's, so nothing is cut twice or refused there. */
import { describe, expect, it } from 'vitest';
import { checkTriggers } from '../src/flows/schemas.js';
import { setupApp } from './helpers/auth.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const long = 'x'.repeat(5_000);
const flow = (type: string, settings: object) => ({
  id: 1,
  type: 'general' as const,
  graph: graph([step('s', 'start'), step('n', type, settings)], [edge('s', 'n')]),
  triggers: [{ key: 'NEW_MESSAGE' as const }],
});

describe('text limits', () => {
  it.each([
    ['web_chat', 4_000],
    ['whatsapp', 4_096],
    ['facebook', 2_000],
    ['instagram', 1_000],
  ] as const)('cuts a text for %s at %i', async (channel, limit) => {
    const world = createWorld({ channel, flows: [flow('text', { responses: [{ id: 'r', text: long, delay: 0 }] })] });
    await world.say('hi');
    expect((world.sent[0]!.items[0] as { text: string }).text).toHaveLength(limit);
  });

  it('cuts the body of a WhatsApp interactive message at 1024', async () => {
    const world = createWorld({
      channel: 'whatsapp',
      flows: [flow('quick_replies', { message: long, buttons: [{ id: 'a', title: 'Yes' }] })],
    });
    await world.say('hi');
    expect((world.sent[0]!.items[0] as { text: string }).text).toHaveLength(1_024);
  });
});

describe('selectable values', () => {
  const settings = (handover_timeout_sec: number) => ({
    intent_confidence_threshold: 40, handover_timeout_sec, language_detection: false,
  });

  it('takes a handover timeout of at most a day', async () => {
    const { app, headersFor } = await setupApp({
      settingsRepo: { getByAccount: async () => null, upsert: async (s: object) => s } as never,
    });
    const put = async (value: number) =>
      app.inject({ method: 'PUT', url: '/v1/settings', payload: settings(value), headers: await headersFor('admin', 1) });
    expect((await put(86_400)).statusCode).toBe(200);
    expect((await put(86_401)).statusCode).toBe(422);
  });

  it('offers the two inactivity events omni-core emits, and no unknown one', async () => {
    const check = (trigger_value: string) => () => checkTriggers([{ trigger_key: 'SYSTEM_EVENT', trigger_value }] as never);
    expect(check('conversation_inactive')).not.toThrow();
    expect(check('conversation_auto_closed')).not.toThrow();
    expect(check('conversation_forgotten')).toThrow();
  });
});
