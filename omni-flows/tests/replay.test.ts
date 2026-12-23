/**
 * Design 14: each fixture is a flow plus scripted inbound events, run with a fake clock and seeded
 * random; it states the messages that must leave and the audit trail.
 */
import { readdirSync, readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { EventInput } from '../src/engine/engine.js';
import { isChoice, NODE_TYPES, portsOf } from '../src/flows/catalogue.js';
import { checkDraft } from '../src/flows/graph.js';
import type { Graph, Step } from '../src/flows/schemas.js';
import { regenerateIds, withoutSecrets } from '../src/flows/transfer.js';
import { createWorld, type WorldOptions } from './helpers/engine-world.js';

interface Fixture extends WorldOptions {
  script: Array<
    | { say: string; payload?: string }
    | { advance: number }
    | { event: Partial<EventInput> & { id?: string } }
  >;
  expect: {
    outbound: unknown[];
    trail: string[];
    statuses: string[];
    calls?: unknown[];
    actions?: string[];
    agentCalls?: string[];
    errorTypes?: Array<string | null>;
  };
}

const folder = new URL('./replay/', import.meta.url);
const fixtures = readdirSync(folder).map(
  (file) => [file.replace('.json', ''), JSON.parse(readFileSync(new URL(file, folder), 'utf8')) as Fixture] as const,
);

async function replay(fixture: Fixture) {
  const world = createWorld(fixture);
  let events = 0;
  for (const line of fixture.script) {
    if ('say' in line) await world.say(line.say, { payload: line.payload });
    else if ('advance' in line) await world.advance(line.advance);
    else {
      const { id = `e${++events}`, event = '', ...rest } = line.event;
      await world.engine.event({
        accountId: 1,
        eventId: id,
        event,
        conversationId: null,
        contactId: null,
        inboxId: null,
        data: {},
        ...rest,
      });
      await world.engine.idle();
    }
  }
  world.close();
  return world;
}

describe('replay', () => {
  it.each(fixtures)('%s', async (_name, fixture) => {
    const world = await replay(fixture);
    const { expect: want } = fixture;
    expect(world.outbound()).toEqual(want.outbound);
    expect(world.trail()).toEqual(want.trail);
    expect(world.statuses()).toEqual(want.statuses);
    if (want.calls) expect(world.calls).toEqual(want.calls);
    if (want.actions) expect(world.actions.map((a) => a.key)).toEqual(want.actions);
    if (want.agentCalls) expect(world.agentCalls).toEqual(want.agentCalls);
    if (want.errorTypes) expect(world.store.runs.map((r) => r.errorType)).toEqual(want.errorTypes);
    // No secret header ever reaches a step log.
    expect(JSON.stringify(world.store.state.steps)).not.toContain('Bearer sample');
  });
});

const allSteps = (graph: Partial<Graph>): Step[] =>
  (graph.steps ?? []).flatMap((s) => [s, ...(s.steps ? allSteps(s as unknown as Graph) : [])]);
const graphs = fixtures.flatMap(([name, f]) => f.flows.map((flow) => [name, flow.graph as Graph] as const));

describe('the fixtures as a whole', () => {
  it('cover every node type', () => {
    const used = new Set(graphs.flatMap(([, g]) => allSteps(g).map((s) => s.type)));
    expect(NODE_TYPES.filter((type) => !used.has(type))).toEqual([]);
  });

  it('take the failure path of every step that has one', () => {
    const failing = NODE_TYPES.filter(
      (type) => type === 'user_input' || isChoice(type) || portsOf(type, {}).includes('failure'),
    );
    const taken = new Set<string>();
    for (const [, f] of fixtures) {
      for (const flow of f.flows) {
        const { steps, edges } = flow.graph as Graph;
        for (const edge of edges) {
          if (edge.source_port !== 'failure' || !f.expect.trail.includes(edge.target)) continue;
          taken.add(steps.find((s) => s.id === edge.source)!.type);
        }
      }
    }
    expect(failing.filter((type) => !taken.has(type))).toEqual([]);
  });

  it('import again what an export of them holds', async () => {
    const app = Fastify({ ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
    app.post('/', async (request) => {
      for (const graph of request.body as Graph[]) {
        const exported = withoutSecrets({ draft: graph, draft_configurations: {}, draft_configuration_schema: [] });
        const file = JSON.parse(JSON.stringify(exported.draft)) as Graph;
        checkDraft(regenerateIds(file), (schema) => request.compileValidationSchema(schema));
      }
      return {};
    });
    for (const [name, graph] of graphs) {
      const answer = await app.inject({ method: 'POST', url: '/', payload: [graph] });
      expect(answer.statusCode, `${name}: ${answer.body}`).toBe(200);
    }
  });
});
