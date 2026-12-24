import { jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { createIntentDetector } from '../src/engine/ai-client.js';
import type { CoreFetcher } from '../src/engine/core-client.js';
import { detectLanguage } from '../src/engine/scope.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const labels = ['order status', 'returns'];

function detector(answer: { status: number; body: unknown } | 'down' | 'slow') {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: CoreFetcher = async (url, init) => {
    calls.push({ url, init });
    if (answer === 'down') throw new Error('refused');
    if (answer === 'slow') {
      return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('timeout'))));
    }
    return { status: answer.status, json: async () => answer.body };
  };
  const intent = createIntentDetector({ omniAiUrl: 'http://ai.test', secret: SECRET, fetcher, deadlineMs: 30 });
  return { calls, intent };
}
const model = (label: string | null, confidence: number) => ({ status: 200, body: { available: true, label, confidence } });

describe('the intent detector', () => {
  it('asks omni-ai which intent a message has, for the workspace', async () => {
    const { calls, intent } = detector(model('returns', 80));
    await expect(intent.detect(5, 'I want my money back', labels)).resolves.toEqual({ label: 'returns', confidence: 80 });
    expect(calls[0]!.url).toBe('http://ai.test/v1/runtime/classify-intent');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ account_id: 5, text: 'I want my money back', labels });
    const token = (calls[0]!.init.headers as Record<string, string>)['Authorization']!.slice(7);
    await jwtVerify(token, new TextEncoder().encode(SECRET), { issuer: 'omni-flows', audience: 'omni-ai' });
  });

  it('does not ask about words that are an intent already', async () => {
    const { calls, intent } = detector(model(null, 0));
    await expect(intent.detect(5, 'Returns!', labels)).resolves.toEqual({ label: 'returns', confidence: 100 });
    expect(calls).toEqual([]);
  });

  it('takes "none of them" for an answer', async () => {
    await expect(detector(model(null, 0)).intent.detect(5, 'return', labels)).resolves.toBeNull();
  });

  it.each([
    ['no provider or the cost cap is reached', { status: 200, body: { available: false } }],
    ['an error', { status: 500, body: null }],
    ['a label that was not offered', model('other', 99)],
    ['omni-ai is down', 'down' as const],
    ['omni-ai is slow', 'slow' as const],
  ])('matches phrases itself when %s', async (_name, answer) => {
    const { intent } = detector(answer);
    await expect(intent.detect(5, 'return', labels)).resolves.toEqual({ label: 'returns', confidence: 100 });
    await expect(intent.detect(5, 'something else', labels)).resolves.toBeNull();
  });
});

describe('asking for an intent', () => {
  const flow = {
    id: 1,
    graph: graph([step('s', 'start'), step('n', 'user_input', { question: 'Name?', parameter: 'name' })], [edge('s', 'n')]),
    triggers: [{ key: 'NEW_MESSAGE' as const }, { key: 'INTENT' as const, value: 'returns' }],
  };

  it('happens only for a message that may start a flow', async () => {
    const world = createWorld({ flows: [flow] });
    const asked: string[] = [];
    Object.assign((world.engine as unknown as { deps: object }).deps, {
      intent: { detect: async (_a: number, text: string) => (asked.push(text), null) },
    });
    await world.say('hello');
    await world.say('Sam');
    expect(asked).toEqual(['hello']);
  });
});

describe('language detection', () => {
  it.each([
    ['عايز أعرف طلبي', 'ar'],
    ['3ayez a3raf el order', 'ar'],
    ['fein el order bta3y', 'ar'],
    ['Where is my order?', 'en'],
    ['Hello, I need help please', 'en'],
    ['Is the RTX 4070 in stock?', 'en'],
    ['Is the iphone5 in stock?', 'en'],
    ['Je voudrais suivre ma commande', undefined],
    ['¿Dónde está el pedido que hice?', undefined],
    ['Wo ist meine Bestellung?', undefined],
    ['Il prezzo di questo, da quando?', undefined],
    ['Siparişim nerede?', undefined],
    ['Need 5kg', 'en'],
    ['Call me at 3pm on the 2nd', 'en'],
    ['Je veux 2kg', undefined],
    ['Le 5eme colis', undefined],
    ['12345 👍', undefined],
  ])('reads %s', (text, expected) => {
    expect(detectLanguage(text)).toBe(expected);
  });
});
