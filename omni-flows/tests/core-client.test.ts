import { jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { createCoreClient, type CoreFetcher } from '../src/engine/core-client.js';
import { CoreError } from '../src/engine/ports.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';

function client(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: CoreFetcher = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => body };
  };
  return { calls, core: createCoreClient({ omniCoreUrl: 'http://core.test/', secret: SECRET, fetcher }) };
}

const PREFIX = 'http://core.test/api/omni/internal/v1/flows';
const conversation = {
  conversation_id: 7, contact_id: 3, inbox_id: 2, channel: 'whatsapp', language: 'ar', contact: { name: 'A' },
};

describe('omni-core client', () => {
  it('sends a batch of messages signed for the account', async () => {
    const { calls, core } = client(200, { message_ids: [1] });
    await core.messages({
      accountId: 5, conversationId: 7, runId: 'r1', batchId: 'r1:1:0', items: [{ kind: 'text', text: 'hi' }],
    });
    const { url, init } = calls[0]!;
    expect(url).toBe(`${PREFIX}/messages`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init.body as string)).toEqual({
      account_id: 5, conversation_id: 7, run_id: 'r1', batch_id: 'r1:1:0', items: [{ kind: 'text', text: 'hi' }],
    });
    const token = (init.headers as Record<string, string>)['Authorization']!.replace('Bearer ', '');
    const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET), {
      issuer: 'omni-flows', audience: 'omni-core',
    });
    expect(payload['account_id']).toBe(5);
  });

  it('reads a conversation by id or by contact and inbox', async () => {
    const { calls, core } = client(200, conversation);
    await expect(core.conversation(5, { contact_id: 3, inbox_id: 2 })).resolves.toEqual(conversation);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ account_id: 5, contact_id: 3, inbox_id: 2 });
  });

  it('runs an action once under its id and gives back the result', async () => {
    const { calls, core } = client(200, { result: { ok: true } });
    await expect(
      core.action({ accountId: 5, conversationId: 7, runId: 'r1', actionId: 'r1:1:1', key: 'add_label', args: { label: 'x' }, systemEvent: 'bot_handover' }),
    ).resolves.toEqual({ ok: true });
    expect(calls[0]!.url).toBe(`${PREFIX}/actions/add_label`);
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ action_id: 'r1:1:1', args: { label: 'x' }, system_event: 'bot_handover' });
  });

  it('releases a customer back', async () => {
    const { calls, core } = client(200, { released: true });
    await core.release({ accountId: 5, conversationId: 7, runId: 'r1', messageId: 41, reason: 'failed' });
    expect(calls[0]!.url).toBe(`${PREFIX}/release`);
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      account_id: 5, conversation_id: 7, run_id: 'r1', message_id: 41, reason: 'failed',
    });
  });

  it('lists lookups for the account', async () => {
    const { calls, core } = client(200, { items: [{ id: 1, name: 'Sales' }] });
    await expect(core.lookups(5, 'labels')).resolves.toEqual([{ id: 1, name: 'Sales' }]);
    expect(calls[0]!.url).toBe(`${PREFIX}/lookups/labels?account_id=5`);
    expect(calls[0]!.init.method).toBe('GET');
  });

  it.each([
    [409, { error: 'human_owns' }, 'human_owns', false],
    [404, {}, 'http_404', false],
    [429, null, 'http_429', true],
    [503, { error: 'busy' }, 'busy', true],
  ])('turns status %i into a CoreError', async (status, body, code, retriable) => {
    const { core } = client(status, body);
    const error = await core.lookups(5, 'agents').catch((e: CoreError) => e);
    expect(error).toBeInstanceOf(CoreError);
    expect(error).toMatchObject({ status, code, retriable });
  });

  it('reports no answer as status 0', async () => {
    const core = createCoreClient({
      omniCoreUrl: 'http://core.test', secret: SECRET,
      fetcher: async () => { throw new Error('refused'); },
    });
    await expect(core.lookups(5, 'agents')).rejects.toMatchObject({ status: 0, code: 'unreachable', retriable: true });
  });

  it('treats an answer of the wrong shape as a server fault', async () => {
    for (const body of [null, {}, { conversation_id: 'x' }]) {
      const { core } = client(200, body);
      await expect(core.conversation(5, { conversation_id: 7 })).rejects.toMatchObject({ code: 'bad_response' });
    }
    await expect(client(200, { items: 1 }).core.lookups(5, 'agents')).rejects.toMatchObject({ code: 'bad_response' });
  });
});
