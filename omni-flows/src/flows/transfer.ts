import { randomUUID } from 'node:crypto';
import type { Graph, Step } from './schemas.js';

export const MASK = '••••';
const SECRET_HEADER = /^(authorization|x-api-key|cookie)$/i;

/** Masks secret headers, both `{Authorization: x}` and `{key: 'Authorization', value: x}`. */
function maskHeaders(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskHeaders);
  if (typeof value !== 'object' || value === null) return value;
  const row = value as Record<string, unknown>;
  const secretRow = [row.key, row.name].some(
    (label) => typeof label === 'string' && SECRET_HEADER.test(label),
  );
  return Object.fromEntries(
    Object.entries(row).map(([key, child]) => [
      key,
      (SECRET_HEADER.test(key) || (secretRow && key === 'value')) && child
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

/** New step and edge ids, so an import never collides with the flow it was copied from. */
export function regenerateIds(graph: Graph): Graph {
  const ids = new Map<string, string>();
  const collect = (steps: Step[]) => {
    for (const step of steps) {
      ids.set(step.id, randomUUID());
      if (step.steps) collect(step.steps);
    }
  };
  collect(graph.steps);

  const remap = <T extends Partial<Graph>>(level: T): T => ({
    ...level,
    steps: level.steps?.map((step) => {
      const copy = { ...step, id: ids.get(step.id)! };
      return step.steps ? remap(copy) : copy;
    }),
    edges: level.edges?.map((edge) => ({
      ...edge,
      id: randomUUID(),
      source: ids.get(edge.source)!,
      target: ids.get(edge.target)!,
    })),
  });
  return remap(graph);
}
