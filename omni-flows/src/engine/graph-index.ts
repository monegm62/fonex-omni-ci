/** A version's graph, groups included, as the engine walks it. */
import type { Graph, Step } from '../flows/schemas.js';

export interface GraphIndex {
  step: (id: string) => Step | undefined;
  start: string | undefined;
  /** The start of a group's own canvas. */
  inner: (groupId: string) => string | undefined;
  /** Where a port leads; at the end of a group's canvas, on from the group. */
  next: (stepId: string, port: string) => string | null;
}

export function indexGraph(graph: Graph): GraphIndex {
  const steps = new Map<string, Step>();
  const owner = new Map<string, string>();
  const starts = new Map<string, string>();
  const edges = new Map<string, string>();
  const key = (step: string, port: string) => JSON.stringify([step, port]);

  const walk = (level: Partial<Graph>, group: string) => {
    for (const step of level.steps ?? []) {
      steps.set(step.id, step);
      if (group) owner.set(step.id, group);
      if (step.type === 'start') starts.set(group, step.id);
      if (step.steps) walk(step, step.id);
    }
    for (const edge of level.edges ?? []) {
      edges.set(key(edge.source, String(edge.source_port ?? 'out')), edge.target);
    }
  };
  walk(graph, '');

  const next = (stepId: string, port: string): string | null => {
    const target = edges.get(key(stepId, port));
    if (target) return target;
    const group = owner.get(stepId);
    return group ? next(group, 'out') : null;
  };
  return {
    step: (id) => steps.get(id),
    start: starts.get(''),
    inner: (groupId) => starts.get(groupId),
    next,
  };
}
