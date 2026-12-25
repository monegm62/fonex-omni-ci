import { createHmac, randomUUID } from 'node:crypto';
import { isChoice, isObject, optionsOf } from './catalogue.js';
import type { Graph, Step } from './schemas.js';

export const MASK = '••••';
const SECRET_HEADER = /^(authorization|x-api-key|cookie)$/i;

/** Masks secret headers, both `{Authorization: x}` and `{key: 'Authorization', value: x}`. */
export function maskHeaders(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskHeaders);
  if (typeof value !== 'object' || value === null) return value;
  const row = value as Record<string, unknown>;
  const secretRow = [row.key, row.name].some(
    (label) => typeof label === 'string' && SECRET_HEADER.test(label.trim()),
  );
  return Object.fromEntries(
    Object.entries(row).map(([key, child]) => [
      key,
      (SECRET_HEADER.test(key.trim()) || (secretRow && key === 'value')) && child
        ? MASK
        : maskHeaders(child),
    ]),
  );
}

export interface FlowContent {
  draft: unknown;
  draft_configurations: unknown;
  draft_configuration_schema: unknown;
}

/**
 * What an export may carry: no secret header. Secret configuration values are not a type yet
 * (design open question Q8-17).
 */
export function withoutSecrets(flow: FlowContent) {
  return {
    draft: maskHeaders(flow.draft),
    draft_configurations: maskHeaders(flow.draft_configurations),
    draft_configuration_schema: flow.draft_configuration_schema,
  };
}

/**
 * Names the workspace of an export without giving away its number. Another installation, or a
 * changed secrets key, gives another marker.
 */
export const workspaceMarker = (secretsKey: Buffer, accountId: number): string =>
  createHmac('sha256', secretsKey).update(`omni-flows:workspace:${accountId}`).digest('hex').slice(0, 32);

const FOREIGN: Record<string, string> = { grouped: 'flow_id', trigger_agent: 'agent_id' };

/** Nulls the flows and agents a graph chose: their ids mean something else in another workspace. */
export function clearReferences(graph: Partial<Graph>): boolean {
  let cleared = false;
  for (const step of graph.steps ?? []) {
    const field = FOREIGN[step.type];
    if (field && isObject(step.settings) && step.settings[field] != null) {
      step.settings[field] = null;
      cleared = true;
    }
    if (step.steps && clearReferences(step)) cleared = true;
  }
  return cleared;
}

/** A step's settings with new option ids, and which old id became which. */
function renameOptions(step: Step): { step: Step; ports: Map<string, string> } {
  const ports = new Map<string, string>();
  if (!isChoice(step.type) || !isObject(step.settings)) return { step, ports };
  const settings = structuredClone(step.settings);
  for (const option of optionsOf(settings)) {
    const id = randomUUID();
    ports.set(`option:${String(option.id)}`, `option:${id}`);
    option.id = id;
  }
  return { step: { ...step, settings }, ports };
}

/** New step, edge and option ids, so an import never collides with the flow it was copied from. */
export function regenerateIds(graph: Graph): Graph {
  const ids = new Map<string, string>();
  const collect = (steps: Step[]) => {
    for (const step of steps) {
      ids.set(step.id, randomUUID());
      if (step.steps) collect(step.steps);
    }
  };
  collect(graph.steps ?? []);
  // By the step's old id: that is what an edge names.
  const ports = new Map<string, Map<string, string>>();

  const remap = <T extends Partial<Graph>>(level: T): T => ({
    ...level,
    steps: level.steps?.map((step) => {
      const renamed = renameOptions(step);
      ports.set(step.id, renamed.ports);
      const copy = { ...renamed.step, id: ids.get(step.id)! };
      return step.steps ? remap(copy) : copy;
    }),
    edges: level.edges?.map((edge) => ({
      ...edge,
      id: randomUUID(),
      source: ids.get(edge.source)!,
      target: ids.get(edge.target)!,
      ...(typeof edge.source_port === 'string'
        ? { source_port: ports.get(edge.source)?.get(edge.source_port) ?? edge.source_port }
        : {}),
    })),
  });
  return remap(graph);
}
