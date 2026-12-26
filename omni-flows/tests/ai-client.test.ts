import { jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import { createAgentCaller } from '../src/engine/ai-client.js';
import type { AgentInput } from '../src/engine/ports.js';
import type { CoreFetcher } from '../src/engine/core-client.js';

const SECRET = 'test-flows-secret-0123456789-0123456789';
const input: AgentInput = {
  accountId: 5, agentId: 3, conversationId: 7, message: 'where is my order?', schema: null,
  runId: 'r1', stepId: 'ag', ordinal: 4,
};
const replied = { status: 'replied', response: 'On its way', structured: null, ai_run_id: '12' };
const RUNNING = { detail: 'Better words for it', code: 'call_running', values: {} };
/** As omni-ai said it before it sent codes; it may be the older one for a minute during an update. */
const RUNNING_WITHOUT_CODE = { detail: 'A run with this flow_run_id is still running' };

function caller(...answers: Array<{ status: number; body: unknown } | 'down'>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: CoreFetcher = async (url, init) => {
    calls.push({ url, init });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)]!;
    if (answer === 'down') throw new Error('refused');
    return { status: answer.status, json: async () => answer.body };
  };
  const agent = createAgentCaller({
    omniAiUrl: 'http://ai.test/', secret: SECRET, fetcher, pollMs: 1, deadlineMs: 500,
  });
  return { calls, agent };
}

describe('omni-ai route-to-agent client', () => {
  it('asks once, signed for the account, and names the run and step number', async () => {
    const { calls, agent } = caller({ status: 200, body: replied });
    await expect(agent.call(input)).resolves.toMatchObject({ status: 'replied', response: 'On its way', ai_run_id: '12' });
    expect(calls[0]!.url).toBe('http://ai.test/v1/runtime/route-to-agent');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      account_id: 5, agent_id: 3, conversation_id: 7, message: 'where is my order?',
      structured_output_schema: null, flow_run_id: 'r1:4',
    });
    const token = (calls[0]!.init.headers as Record<string, string>)['Authorization']!.slice(7);
    const { payload } = await jwtVerify(token, new TextEncoder().encode(SECRET), { issuer: 'omni-flows', audience: 'omni-ai' });
    expect(payload['account_id']).toBe(5);
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.init.redirect).toBe('error');
  });

  it('keeps the message within what omni-ai takes and never sends an empty one', async () => {
    const { calls, agent } = caller({ status: 200, body: replied });
    await agent.call({ ...input, message: 'x'.repeat(30_000) });
    expect(JSON.parse(calls[0]!.init.body as string).message).toHaveLength(20_000);
    await expect(agent.call({ ...input, message: '  ' })).rejects.toThrow('no message');
    expect(calls).toHaveLength(1);
  });

  it('sends the schema as an object and checks the answer against it', async () => {
    const schema = JSON.stringify({ type: 'object', properties: { n: { type: 'number' } }, required: ['n'] });
    const good = caller({ status: 200, body: { ...replied, structured: { n: 1 } } });
    await expect(good.agent.call({ ...input, schema })).resolves.toMatchObject({ structured: { n: 1 } });
    expect(JSON.parse(good.calls[0]!.init.body as string).structured_output_schema).toEqual(JSON.parse(schema));
    const bad = caller({ status: 200, body: { ...replied, structured: { n: 'one' } } });
    await expect(bad.agent.call({ ...input, schema })).rejects.toThrow('structured output');
    await expect(bad.agent.call({ ...input, schema: 'not json' })).rejects.toThrow('schema');
  });

  it('names the runs that are still under way', async () => {
    const { calls, agent } = caller({ status: 200, body: replied });
    await agent.call({ ...input, liveRuns: ['run-a'] });
    expect(JSON.parse(calls[0]!.init.body as string).live_runs).toEqual(['run-a']);
  });

  it('names the system event that started the run', async () => {
    const { calls, agent } = caller({ status: 200, body: replied });
    await agent.call({ ...input, systemEvent: 'bot_handover' });
    expect(JSON.parse(calls[0]!.init.body as string).system_event).toBe('bot_handover');
  });

  it('passes on what the customer wrote while an approval was waited for', async () => {
    const { calls, agent } = caller({ status: 200, body: replied });
    await agent.call({ ...input, interjection: 'a person please' });
    await agent.call(input);
    expect(JSON.parse(calls[0]!.init.body as string).customer_message).toBe('a person please');
    expect(JSON.parse(calls[1]!.init.body as string)).not.toHaveProperty('customer_message');
  });

  it.each([RUNNING, RUNNING_WITHOUT_CODE])('waits for a run of this step that is still going: $detail', async (running) => {
    const { calls, agent } = caller({ status: 409, body: running }, { status: 200, body: replied });
    await expect(agent.call(input)).resolves.toMatchObject({ status: 'replied' });
    expect(calls).toHaveLength(2);
    const stuck = caller({ status: 409, body: running });
    await expect(stuck.agent.call(input)).rejects.toThrow('did not answer');
  });

  it.each([
    [404, { detail: 'AI Agent not found' }],
    [409, { detail: 'The AI Agent is not active' }],
    [503, null],
    [200, { status: 'something' }],
  ])('fails the step on %i', async (status, body) => {
    const { calls, agent } = caller({ status, body });
    await expect(agent.call(input)).rejects.toMatchObject({ name: 'StepError' });
    expect(calls).toHaveLength(1);
  });

  it('fails the step when omni-ai cannot be reached', async () => {
    await expect(caller('down').agent.call(input)).rejects.toMatchObject({ name: 'StepError' });
  });
});

