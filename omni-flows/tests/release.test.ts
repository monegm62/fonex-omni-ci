/** A customer whose message a run took is never left without an answer (contract, Release). */
import { describe, expect, it } from 'vitest';
import { CoreError } from '../src/engine/ports.js';
import { createWorld } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

const say = (id: string, value: string, delay = 0) =>
  step(id, 'text', { responses: [{ id: `${id}r`, text: value, delay }] });
const flow = (id: number, steps: ReturnType<typeof step>[], edges: ReturnType<typeof edge>[] = []) => ({
  id,
  graph: graph([step('s', 'start'), ...steps], [edge('s', steps[0]!.id), ...edges]),
  triggers: id === 1 ? [{ key: 'NEW_MESSAGE' as const }] : [],
});
const hello = flow(1, [say('t', 'Hello')]);
/** A jump to a step that is not there: the run fails at once. */
const broken = (id: number) => flow(id, [step('j', 'jump', { step_id: 'gone' })]);
const ask = step('ask', 'user_input', { question: 'Name?', parameter: 'name', retry_count: 1, error_message: 'Again' });
const release = (runId: string, messageId: number, reason = 'failed') => ({
  accountId: 1, conversationId: 100, runId, messageId, reason,
});

describe('release', () => {
  it('hands the customer back when the run that took the message fails', async () => {
    const world = createWorld({ flows: [broken(1)] });
    await world.say('hi', { id: '41' });
    expect(world.released).toEqual([release(world.store.runs[0]!.id, 41)]);
  });

  it.each([
    ['ends normally', hello],
    ['waits for the customer', flow(1, [ask])],
  ])('releases nothing when the run %s', async (_name, f) => {
    const world = createWorld({ flows: [f] });
    await world.say('hi', { id: '41' });
    await world.advance(90_000);
    expect(world.released).toEqual([]);
  });

  it('releases nothing when a person holds the conversation', async () => {
    const world = createWorld({ flows: [hello] });
    world.failures.messages.push(new CoreError(409, 'human_owns'));
    await world.say('hi', { id: '41' });
    expect(world.released).toEqual([]);
  });

  it('releases a run that expires waiting for an agent', async () => {
    const world = createWorld({
      flows: [flow(1, [step('a', 'trigger_agent', { agent_id: 1 })])],
      agent: [{ status: 'awaiting_approval' }],
    });
    await world.say('hi', { id: '41' });
    expect(world.released).toEqual([]);
    await world.advance(90_000);
    expect(world.released).toEqual([release(world.store.runs[0]!.id, 41, 'expired')]);
  });

  it('names the message the run took last', async () => {
    const world = createWorld({
      flows: [flow(1, [ask, step('j', 'jump', { step_id: 'gone' })], [edge('ask', 'j')])],
    });
    await world.say('hi', { id: '41' });
    await world.say('Nour', { id: '42' });
    expect(world.released).toEqual([release(world.store.runs[0]!.id, 42)]);
  });

  it('releases once, for the parent, when the flow it called fails', async () => {
    const world = createWorld({ flows: [flow(1, [step('g', 'grouped', { mode: 'flow', flow_id: 2 })]), broken(2)] });
    await world.say('hi', { id: '41' });
    await world.advance(120);
    const parent = world.store.runs.find((r) => r.flowId === 1)!;
    expect(world.released).toEqual([release(parent.id, 41)]);
  });

  it('releases a queued message no run takes, under the run that held the conversation', async () => {
    const world = createWorld({ flows: [flow(1, [say('t', 'Later', 30)])] });
    await world.say('hi', { id: '41' });
    await world.say('are you there', { id: '42', mayStart: false });
    await world.advance(60);
    expect(world.released).toEqual([release(world.store.runs[0]!.id, 42, 'not_taken')]);
  });

  it('asks again until omni-core answers, and repairs a lost job', async () => {
    const world = createWorld({ flows: [broken(1)] });
    world.failures.release.push(new CoreError(503, 'busy'));
    await world.say('hi', { id: '41' });
    expect(world.released).toEqual([]);
    world.releaseJobs.length = 0;
    await world.advance(120);
    expect(world.released).toHaveLength(1);
    await world.advance(120);
    expect(world.released).toHaveLength(1);
  });

  it('stops asking once omni-core refuses', async () => {
    const world = createWorld({ flows: [broken(1)] });
    world.failures.release.push(new CoreError(409, 'conversation_resolved'));
    await world.say('hi', { id: '41' });
    await world.advance(120);
    expect(world.released).toEqual([]);
    expect(world.releaseJobs).toEqual([]);
  });

  it('purges the inbox and answered releases after the retention time', async () => {
    const world = createWorld({ flows: [broken(1)] });
    await world.say('hi', { id: '41' });
    await world.engine.purge();
    expect(world.store.state.inbox).toHaveLength(1);
    await world.advance(91 * 24 * 60 * 60);
    await world.engine.purge();
    expect(world.store.state.inbox).toHaveLength(0);
    expect(world.store.state.releases).toHaveLength(0);
  });
});
