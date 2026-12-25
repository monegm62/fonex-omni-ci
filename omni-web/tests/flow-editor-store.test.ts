import { describe, expect, it } from 'vitest';
import { createStep, uuid, type Draft } from '@/modules/automation-studio/editor/graph';
import { createEditorStore, currentCanvas, isDirty, pathTo } from '@/modules/automation-studio/editor/editorStore';

const load = (draft?: Partial<Draft>) => createEditorStore(draft);
const canvas = (store: ReturnType<typeof load>) => currentCanvas(store.getState());
const startId = (store: ReturnType<typeof load>) => canvas(store).steps[0].id;

describe('flow editor store', () => {
  it('opens an empty draft with a Start and nothing to save', () => {
    const store = load();
    expect(canvas(store).steps.map((s) => s.type)).toEqual(['start']);
    expect(isDirty(store.getState())).toBe(false);
  });

  it('adds, connects and removes; one edge per port, none into Start or Note', () => {
    const store = load();
    const start = startId(store);
    const a = store.getState().add('text', 'Text', { x: 200, y: 0 });
    const b = store.getState().add('text', 'Text', { x: 400, y: 0 });
    store.getState().connect(start, 'out', a);
    store.getState().connect(start, 'out', b);
    expect(canvas(store).edges).toEqual([expect.objectContaining({ source: start, source_port: 'out', target: b })]);
    const note = store.getState().add('note', 'Note', { x: 0, y: 200 });
    store.getState().connect(a, 'out', note);
    store.getState().connect(a, 'out', start);
    store.getState().connect(a, 'out', a);
    store.getState().connect(a, 'nope', b);
    expect(canvas(store).edges).toHaveLength(1);
    store.getState().remove([b, start]);
    expect(canvas(store).steps.map((s) => s.id)).toEqual([start, a, note]);
    expect(canvas(store).edges).toEqual([]);
    expect(isDirty(store.getState())).toBe(true);
  });

  it('connects a new step to the chosen free port', () => {
    const store = load();
    const id = store.getState().add('text', 'Text', { x: 200, y: 0 }, { source: startId(store), port: 'out' });
    expect(canvas(store).edges[0]).toMatchObject({ source: startId(store), target: id });
  });

  it('keeps ids across edits and deletes the edge of a deleted option', () => {
    const store = load();
    const menu = store.getState().add('quick_replies', 'Quick Replies', { x: 200, y: 0 });
    const next = store.getState().add('text', 'Text', { x: 400, y: 0 });
    const step = () => canvas(store).steps.find((s) => s.id === menu)!;
    const [first] = step().settings.buttons as { id: string }[];
    store.getState().connect(menu, `option:${first.id}`, next);
    store.getState().connect(menu, 'failure', next);
    store.getState().update(menu, { settings: { ...step().settings, buttons: [] } });
    expect(canvas(store).edges.map((e) => e.source_port)).toEqual(['failure']);
  });

  it('undoes and redoes, and undoing back to the saved graph is clean again', () => {
    const store = load();
    const id = store.getState().add('text', 'Text', { x: 200, y: 0 });
    store.getState().move({ [id]: { x: 300, y: 50 } });
    store.getState().undo();
    expect(canvas(store).steps[1].position).toEqual({ x: 200, y: 0 });
    store.getState().undo();
    expect(isDirty(store.getState())).toBe(false);
    store.getState().redo();
    store.getState().redo();
    expect(canvas(store).steps[1].position).toEqual({ x: 300, y: 50 });
    store.getState().undo();
    store.getState().add('text', 'Text', { x: 0, y: 0 });
    expect(store.getState().future).toEqual([]);
  });

  it('does not record a move or a save that changes nothing', () => {
    const store = load();
    const [start] = canvas(store).steps;
    store.getState().move({ [start.id]: start.position });
    store.getState().update(start.id, { name: start.name });
    expect(store.getState().past).toEqual([]);
  });

  it('works inside a group canvas and finds a step there', () => {
    const store = load();
    const group = store.getState().add('grouped', 'Grouped', { x: 200, y: 0 });
    store.getState().enter(group);
    expect(canvas(store).steps.map((s) => s.type)).toEqual(['start']);
    const inner = store.getState().add('text', 'Text', { x: 200, y: 0 });
    expect(pathTo(store.getState().root, inner)).toEqual([group]);
    store.getState().back(0);
    expect(canvas(store).steps.map((s) => s.type)).toEqual(['start', 'grouped']);
    expect(canvas(store).steps[1].steps!.map((s) => s.type)).toEqual(['start', 'text']);
    // Undo past the group's creation leaves its canvas.
    store.getState().enter(group);
    store.getState().undo();
    store.getState().undo();
    expect(store.getState().path).toEqual([]);
  });

  it('a group switched to a built flow keeps a canvas that has work in it, and drops an unused one', () => {
    const store = load();
    const group = store.getState().add('grouped', 'Grouped', { x: 200, y: 0 });
    const step = () => canvas(store).steps.find((s) => s.id === group)!;
    store.getState().update(group, { settings: { mode: 'flow', flow_id: 3 } });
    expect(step().steps).toBeUndefined();
    store.getState().update(group, { settings: { mode: 'canvas', flow_id: null } });
    expect(step().steps!.map((s) => s.type)).toEqual(['start']);
    store.getState().enter(group);
    store.getState().add('text', 'Text', { x: 0, y: 100 });
    store.getState().back(0);
    store.getState().update(group, { settings: { mode: 'flow', flow_id: 3 } });
    expect(step().steps).toHaveLength(2);
  });

  it('loads a saved graph unchanged', () => {
    const start = createStep('start', 'Start', { x: 1, y: 2 });
    const jump = { id: uuid(), type: 'jump', name: 'Jump', position: { x: 0, y: 0 }, settings: { flow: 4 } };
    const draft: Draft = { steps: [start, jump], edges: [], viewport: { x: 5, y: 6, zoom: 0.5 } };
    const store = load(draft);
    expect(canvas(store).steps).toEqual(draft.steps);
    expect(isDirty(store.getState())).toBe(false);
  });
});
