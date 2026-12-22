/** One store per open editor: the nested graph, its history, and which canvas is on screen. */
import { createStore } from 'zustand/vanilla';
import {
  MAX_GROUP_DEPTH,
  completeStep,
  createStep,
  duplicateStep,
  arrange,
  hasInput,
  normalizeField,
  outputPorts,
  pruneEdges,
  uuid,
  withStart,
  emptyDraft,
  type Canvas,
  type Draft,
  type Position,
  type Step,
} from './graph';

export interface Problem {
  step_id?: string | null;
  field?: string | null;
  code: string;
}

export interface EditorState {
  root: Canvas;
  /** What the server holds; the graph is dirty while `root` is another object. */
  saved: Canvas;
  past: Canvas[];
  future: Canvas[];
  /** Ids of the groups entered, outermost first. */
  path: string[];
  problems: Problem[];
  /** Notes holding text that is not in the graph yet (it goes in when the field is left). */
  typing: string[];
  setTyping: (id: string, on: boolean) => void;
  /** The step to select on the canvas (the last one added or picked from the errors). */
  focus: { id: string } | null;
  setFocus: (id: string) => void;
  add: (type: string, name: string, position: Position, from?: { source: string; port: string }) => string;
  move: (positions: Record<string, Position>) => void;
  remove: (stepIds: string[], edgeIds?: string[]) => void;
  duplicate: (id: string) => void;
  connect: (source: string, port: string, target: string) => void;
  update: (id: string, patch: Partial<Step>) => void;
  autoArrange: () => void;
  undo: () => void;
  redo: () => void;
  enter: (groupId: string) => void;
  back: (depth: number) => void;
  markSaved: (snapshot: Canvas) => void;
  setProblems: (problems: Problem[]) => void;
}

const HISTORY = 100;

/** Fills what an imported file left out, and gives every canvas-mode group a canvas with a Start. */
function normalize(canvas: Canvas, nameOf: (type: string) => string, depth = 0): Canvas {
  return {
    steps: canvas.steps.map((raw, index) => {
      const step = completeStep(raw, index, nameOf);
      if (step.type !== 'grouped' || depth >= MAX_GROUP_DEPTH || (step.settings.mode === 'flow' && !step.steps)) return step;
      const inner = normalize(withStart(step), nameOf, depth + 1);
      return { ...step, steps: inner.steps, edges: inner.edges };
    }),
    edges: canvas.edges.map((edge) => ({ ...edge, id: edge.id ?? uuid(), source_port: edge.source_port ?? 'out' })),
  };
}

function canvasAt(root: Canvas, path: string[]): Canvas {
  let canvas = root;
  for (const id of path) {
    const group = canvas.steps.find((s) => s.id === id)!;
    canvas = group as Required<Step>;
  }
  return canvas;
}

export const currentCanvas = (state: Pick<EditorState, 'root' | 'path'>): Canvas => canvasAt(state.root, state.path);
export const isDirty = (state: Pick<EditorState, 'root' | 'saved'> & { typing?: string[] }) =>
  state.root !== state.saved || Boolean(state.typing?.length);

/** The groups to enter to see a step, or null when it is nowhere in the graph. */
export function pathTo(canvas: Canvas, stepId: string): string[] | null {
  for (const step of canvas.steps) {
    if (step.id === stepId) return [];
    if (!step.steps) continue;
    const inner = pathTo(step as Required<Step>, stepId);
    if (inner) return [step.id, ...inner];
  }
  return null;
}

function replaceAt(canvas: Canvas, path: string[], next: Canvas): Canvas {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  return {
    ...canvas,
    steps: canvas.steps.map((step) => {
      if (step.id !== head) return step;
      const inner = replaceAt(step as Required<Step>, rest, next);
      return { ...step, steps: inner.steps, edges: inner.edges };
    }),
  };
}

/** The part of the path that still exists. */
function reachable(root: Canvas, path: string[]): string[] {
  let canvas = root;
  const kept: string[] = [];
  for (const id of path) {
    const group = canvas.steps.find((s) => s.id === id);
    if (!group?.steps || group.settings.mode === 'flow') break;
    kept.push(id);
    canvas = group as Required<Step>;
  }
  return kept;
}

const lone = (step: Step) => (step.steps ?? []).every((s) => s.type === 'start');

export function createEditorStore(draft?: Partial<Draft>, nameOf: (type: string) => string = (type) => type) {
  const root = normalize(emptyDraft(draft), nameOf);

  return createStore<EditorState>()((set, get) => {
    /** Records one history step, unless the edit returned the canvas unchanged. */
    const edit = (change: (canvas: Canvas) => Canvas) => {
      const state = get();
      const canvas = currentCanvas(state);
      const next = change(canvas);
      if (next === canvas) return;
      set({
        root: replaceAt(state.root, state.path, next),
        past: [...state.past, state.root].slice(-HISTORY),
        future: [],
      });
    };

    const travel = (from: 'past' | 'future') => {
      const state = get();
      const stack = state[from];
      if (stack.length === 0) return;
      const next = stack[stack.length - 1];
      const other = from === 'past' ? 'future' : 'past';
      set({
        root: next,
        [from]: stack.slice(0, -1),
        [other]: [...state[other], state.root],
        path: reachable(next, state.path),
      } as Partial<EditorState>);
    };

    const connected = (canvas: Canvas, source: string, port: string, target: string): Canvas => {
      const from = canvas.steps.find((s) => s.id === source);
      const to = canvas.steps.find((s) => s.id === target);
      if (!from || !to || source === target || !hasInput(to.type)) return canvas;
      if (!outputPorts(from).some((p) => p.id === port)) return canvas;
      const taken = canvas.edges.find((e) => e.source === source && e.source_port === port);
      if (taken?.target === target) return canvas;
      const edges = canvas.edges.filter((e) => e !== taken);
      return { ...canvas, edges: [...edges, { id: uuid(), source, target, source_port: port }] };
    };

    return {
      root,
      saved: root,
      past: [],
      future: [],
      path: [],
      problems: [],
      focus: null,
      typing: [],
      setTyping: (id, on) => set({ typing: [...get().typing.filter((other) => other !== id), ...(on ? [id] : [])] }),
      setFocus: (id) => set({ focus: { id } }),

      add(type, name, position, from) {
        if (type === 'grouped' && get().path.length >= MAX_GROUP_DEPTH) return '';
        let step = createStep(type, name, position);
        if (type === 'grouped') step = { ...step, ...withStart(undefined) };
        edit((canvas) => {
          const added = { ...canvas, steps: [...canvas.steps, step] };
          return from ? connected(added, from.source, from.port, step.id) : added;
        });
        set({ focus: { id: step.id } });
        return step.id;
      },

      move(positions) {
        edit((canvas) => {
          let moved = false;
          const steps = canvas.steps.map((step) => {
            const to = positions[step.id];
            if (!to || (to.x === step.position.x && to.y === step.position.y)) return step;
            moved = true;
            return { ...step, position: { x: to.x, y: to.y } };
          });
          return moved ? { ...canvas, steps } : canvas;
        });
      },

      remove(stepIds, edgeIds = []) {
        edit((canvas) => {
          const gone = new Set(canvas.steps.filter((s) => s.type !== 'start' && stepIds.includes(s.id)).map((s) => s.id));
          const edges = canvas.edges.filter((e) => !gone.has(e.source) && !gone.has(e.target) && !edgeIds.includes(e.id));
          if (gone.size === 0 && edges.length === canvas.edges.length) return canvas;
          return { steps: canvas.steps.filter((s) => !gone.has(s.id)), edges };
        });
      },

      duplicate(id) {
        edit((canvas) => {
          const step = canvas.steps.find((s) => s.id === id);
          if (!step || step.type === 'start' || step.type === 'grouped') return canvas;
          return { ...canvas, steps: [...canvas.steps, duplicateStep(step)] };
        });
      },

      connect(source, port, target) {
        edit((canvas) => connected(canvas, source, port, target));
      },

      update(id, patch) {
        edit((canvas) => {
          const old = canvas.steps.find((s) => s.id === id);
          if (!old) return canvas;
          const step: Step = { ...old, ...patch };
          if (step.type === 'grouped') {
            const nests = get().path.length < MAX_GROUP_DEPTH;
            if (step.settings.mode === 'canvas' && !step.steps && nests) Object.assign(step, withStart(undefined));
            if (step.settings.mode === 'flow' && lone(step)) {
              delete step.steps;
              delete step.edges;
            }
          }
          if (JSON.stringify(step) === JSON.stringify(old)) return canvas;
          return { steps: canvas.steps.map((s) => (s === old ? step : s)), edges: pruneEdges(step, canvas.edges) };
        });
        set({ problems: get().problems.filter((p) => p.step_id !== id) });
      },

      autoArrange() {
        edit((canvas) => {
          const steps = arrange(canvas.steps, canvas.edges);
          const same = steps.every((s, i) => {
            const old = canvas.steps[i].position;
            return s.position.x === old.x && s.position.y === old.y;
          });
          return same ? canvas : { ...canvas, steps };
        });
      },

      undo: () => travel('past'),
      redo: () => travel('future'),
      enter(groupId) {
        const path = [...get().path, groupId];
        if (reachable(get().root, path).length === path.length) set({ path });
      },
      back: (depth) => set({ path: get().path.slice(0, depth) }),
      markSaved: (snapshot) => set({ saved: snapshot }),
      setProblems: (problems) => set({ problems: problems.map((p) => ({ ...p, field: normalizeField(p.field) })) }),
    };
  });
}

export type EditorStore = ReturnType<typeof createEditorStore>;
