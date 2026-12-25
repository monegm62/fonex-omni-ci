import { uid } from './nodes.js';

export const step = (id: string, type: string, settings: Record<string, unknown> = {}, extra: object = {}) => ({
  id,
  type,
  name: type,
  position: { x: 0, y: 0 },
  settings,
  ...extra,
});
export const edge = (source: string, target: string, port = 'out') => ({
  id: `${source}-${port}-${target}`,
  source,
  target,
  source_port: port,
});
export const graph = (steps: object[], edges: object[]) => ({ steps, edges, viewport: { x: 0, y: 0, zoom: 1 } });
/** start → one node of the type, its first port leading to an end text. */
export const around = (type: string, settings: Record<string, unknown>, port?: string) =>
  graph(
    [step('s', 'start'), step('n', type, settings), ...(port ? [step('end', 'end_typing')] : [])],
    [edge('s', 'n'), ...(port ? [edge('n', 'end', port)] : [])],
  );
export { uid };
