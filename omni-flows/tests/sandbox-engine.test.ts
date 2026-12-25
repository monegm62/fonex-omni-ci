/** The engine's Action and Condition steps in the real sandbox: what replay fixtures cannot show. */
import { afterEach, describe, expect, it } from 'vitest';
import { createCodeRunner } from '../src/code/index.js';
import { CoreError } from '../src/engine/ports.js';
import { createWorld, type WorldOptions } from './helpers/engine-world.js';
import { edge, graph, step } from './helpers/graph.js';

let world: ReturnType<typeof createWorld>;
afterEach(() => world.close());

function running(code: string, extra: Partial<WorldOptions> = {}) {
  const flow = {
    id: 1,
    graph: graph([step('s', 'start'), step('a', 'action', { code })], [edge('s', 'a')]),
    triggers: [{ key: 'NEW_MESSAGE' as const }],
  };
  world = createWorld({ flows: [flow], sandbox: 'local', ...extra });
  return world;
}
const rows = (event: string) => world.store.state.steps.filter((s) => s.event === event).map((s) => s.output);

describe('code in a run', () => {
  it('keeps what it logged, also when it fails', async () => {
    await running("log('before', 1); throw new Error('no stock');").say('hi');
    expect(rows('log')).toEqual([{ lines: ['before 1'] }]);
    expect(world.store.runs[0]!.errorMessage).toBe('code_thrown: no stock');
  });

  it('fails, and hands the customer back, without a sandbox', async () => {
    await running('return 1', { sandbox: 'off' }).say('hi', { id: '41' });
    expect(world.statuses()).toEqual(['failed']);
    expect(world.store.runs[0]!.errorMessage).toContain('code_unavailable');
    expect(world.released).toMatchObject([{ messageId: 41, reason: 'failed' }]);
  });

  it('cancels the run when a person holds the conversation, whatever the code catches', async () => {
    const w = running("try { await actions.resolve(); } catch {}\ntry { await actions.add_label({}); } catch {}");
    let calls = 0;
    w.deps.core.action = async () => {
      calls++;
      throw new CoreError(409, 'human_owns');
    };
    await w.say('hi');
    expect(w.statuses()).toEqual(['cancelled']);
    expect(calls).toBe(1);
    expect(w.released).toEqual([]);
  });

  it('lets the code handle another refusal', async () => {
    const w = running("try { await actions.add_label({ label: 'x' }); } catch (e) { log(e.message); }");
    w.deps.core.action = async () => {
      throw new CoreError(422, 'unknown_label');
    };
    await w.say('hi');
    expect(w.statuses()).toEqual(['completed']);
    expect(rows('log')).toEqual([{ lines: ['omni-core: 422 unknown_label'] }]);
  });

  it('stays handed over when the code goes on and fails', async () => {
    await running('await actions.handover(); await actions.resolve();').say('hi', { id: '41' });
    expect(world.statuses()).toEqual(['handed_over']);
    expect(world.actions.map((a) => a.key)).toEqual(['handover']);
    expect(world.released).toEqual([]);
  });

  it('stays handed over whatever the code then puts in params', async () => {
    await running("await actions.handover(); $.params.big = 'x'.repeat(70000);").say('hi', { id: '41' });
    expect(world.statuses()).toEqual(['handed_over']);
    expect(world.released).toEqual([]);
  });

  it('wants true or false from a condition', async () => {
    const condition = {
      id: 1,
      graph: graph(
        [step('s', 'start'), step('c', 'condition', { mode: 'code', code: "return 'false'" })],
        [edge('s', 'c')],
      ),
      triggers: [{ key: 'NEW_MESSAGE' as const }],
    };
    world = createWorld({ flows: [condition], sandbox: 'local' });
    await world.say('hi');
    expect(world.statuses()).toEqual(['failed']);
  });

  it('waits for an action the code did not await', async () => {
    await running('actions.handover();').say('hi');
    expect(world.statuses()).toEqual(['handed_over']);
  });

  it('knows only the platform actions', async () => {
    await running('await actions.delete_everything();').say('hi');
    expect(world.statuses()).toEqual(['failed']);
    expect(world.actions).toEqual([]);
  });

  it('gives actions to the step, not to the functions it calls', async () => {
    await running('await functions.sneaky();', { functions: { sneaky: 'await actions.resolve();' } }).say('hi');
    expect(world.statuses()).toEqual(['failed']);
    expect(world.actions).toEqual([]);
  });

  it('gives none to a condition or to a function run by itself', async () => {
    const condition = {
      id: 1,
      graph: graph(
        [step('s', 'start'), step('c', 'condition', { mode: 'code', code: 'await actions.resolve(); return true' })],
        [edge('s', 'c')],
      ),
      triggers: [{ key: 'NEW_MESSAGE' as const }],
    };
    world = createWorld({ flows: [condition], sandbox: 'local' });
    await world.say('hi');
    expect(world.statuses()).toEqual(['failed']);
    expect(world.actions).toEqual([]);

    const sandbox = createCodeRunner({ sandbox: 'local' });
    await expect(sandbox.invoke(1, 'await actions.resolve()', {})).rejects.toThrow('cannot call actions');
    sandbox.close();
  });
});
