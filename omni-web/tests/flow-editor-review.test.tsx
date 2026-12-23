/** Findings of the S3 review: depth, lost typing, sparse imports, limits, focus, labels. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { createEditorStore, currentCanvas } from '@/modules/automation-studio/editor/editorStore';
import { FlowEditorView } from '@/modules/automation-studio/editor/FlowEditorView';
import { checkSettings, createStep, limitFor, outputPorts, type Draft, type Step } from '@/modules/automation-studio/editor/graph';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

beforeAll(() => {
  class Observer {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; });
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get: () => 40 },
    offsetWidth: { configurable: true, get: () => 200 },
  });
});

const at = { x: 0, y: 0 };

describe('group depth', () => {
  it('stops at five groups, and a group is never copied', () => {
    const store = createEditorStore();
    for (let depth = 0; depth < 5; depth += 1) store.getState().enter(store.getState().add('grouped', 'G', at));
    expect(store.getState().path).toHaveLength(5);
    const before = currentCanvas(store.getState());
    expect(store.getState().add('grouped', 'G', at)).toBe('');
    expect(currentCanvas(store.getState())).toBe(before);
    store.getState().back(0);
    const top = currentCanvas(store.getState()).steps.length;
    store.getState().duplicate(currentCanvas(store.getState()).steps[1].id);
    expect(currentCanvas(store.getState()).steps).toHaveLength(top);
  });
});

describe('a sparse imported draft', () => {
  const sparse = {
    steps: [
      { id: 's', type: 'start' },
      { id: 'c', type: 'carousel', settings: { cards: [{ buttons: [{}] }] } },
      { id: 'q', type: 'dynamic_quick_reply' },
      { id: 'g', type: 'grouped' },
      { id: 'n', type: 'note' },
      { id: 'a', type: 'api', settings: { headers: [{ key: 'x' }] } },
    ],
    edges: [{ source: 's', target: 'c' }],
  } as unknown as Draft;

  it('gets every missing name, position, setting and list-item field', () => {
    const { root } = createEditorStore(sparse).getState();
    const by = Object.fromEntries(root.steps.map((s) => [s.id, s])) as Record<string, Step>;
    for (const step of root.steps) {
      expect(typeof step.name, step.id).toBe('string');
      expect(step.name).not.toBe('');
      expect(Number.isFinite(step.position.x + step.position.y)).toBe(true);
      expect(checkSettings(step, 'general')).toEqual([]);
      expect(() => outputPorts(step)).not.toThrow();
    }
    const [card] = by.c.settings.cards as Array<{ id: string; title: string; buttons: Array<Record<string, unknown>> }>;
    expect(card).toMatchObject({ title: '', subtitle: '', media_url: '' });
    expect(card.id).toBeTruthy();
    expect(card.buttons[0]).toMatchObject({ title: '', description: '', payload: [], kind: 'flow', url: '' });
    expect(by.q.settings.button).toEqual({ title: '', description: '', payload: [] });
    expect(by.g.settings.mode).toBe('canvas');
    expect(by.g.steps!.map((s) => s.type)).toEqual(['start']);
    expect(by.n).toMatchObject({ width: 220, height: 130, settings: { title: '', comment: '' } });
    expect(by.a.settings.headers).toEqual([{ id: expect.any(String), key: 'x', value: '' }]);
    expect(root.edges[0]).toMatchObject({ source_port: 'out', id: expect.any(String) });
  });
});

describe('limits', () => {
  it('holds the silent ones too', () => {
    const step = createStep('set_variable', 'x', at);
    step.settings.variable = 'v'.repeat(201);
    expect(checkSettings(step, 'general')).toEqual([{ path: 'variable', code: 'too_long', blocking: true }]);
    expect(limitFor('api', 'body', 'general')).toBe(65_536);
    const api = createStep('api', 'x', at);
    api.settings.query = Array.from({ length: 101 }, (_, i) => ({ id: String(i), key: '', value: '' }));
    expect(checkSettings(api, 'general')).toContainEqual({ path: 'query', code: 'too_many', blocking: true });
  });
});

const start = createStep('start', 'Start', { x: 60, y: 40 });
const hello = createStep('set_variable', 'Greeting', { x: 300, y: 40 });
const list = createStep('interactive_list', 'Menu', { x: 600, y: 40 });
const rule = createStep('condition', 'Check', { x: 900, y: 40 });
const note = createStep('note', 'Note', { x: 300, y: 300 });
const DRAFT: Draft = {
  steps: [start, hello, list, rule, note],
  edges: [{ id: 'e1', source: start.id, target: hello.id, source_port: 'out' }],
  viewport: { x: 0, y: 0, zoom: 1 },
};
const FLOW = {
  id: 11, category_id: 1, name: 'Welcome Flow', type: 'whatsapp' as const, version_label: '1.0', active: false,
  created_at: '2026-12-18T10:00:00Z', draft_revision: 3, draft: DRAFT,
};

let api: Record<string, ReturnType<typeof vi.fn>>;
const real = { ...(useAuthStore.getState().api as unknown as Record<string, unknown>) };

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  useAuthStore.setState({ role: 'admin', initialized: true, isAuthenticated: true });
  useUiStore.getState().reset();
  api = {
    getAutomationFlow: vi.fn().mockResolvedValue(FLOW),
    listFlowStepTypes: vi.fn().mockResolvedValue(['set_variable']),
    saveAutomationFlowDraft: vi.fn().mockResolvedValue({ draft_revision: 4 }),
    publishAutomationFlow: vi.fn().mockResolvedValue({}),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, real));

async function open() {
  const router = createMemoryRouter(
    [
      { path: '/setup/automation/flows/:id/canvas', element: <FlowEditorView /> },
      { path: '/setup/automation/flows/:id', element: <p>details page</p> },
    ],
    { initialEntries: ['/setup/automation/flows/11/canvas'] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  await screen.findByRole('button', { name: 'Greeting' });
  return { router, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const variable = () => screen.getByRole('textbox', { name: 'Variable Name' });
const dialog = () => screen.queryByRole('dialog');

/** A step added (so there is something to undo), then typing left unsaved in Greeting's panel. */
async function typeInPanel() {
  const all = await open();
  await all.user.click(button('Actions'));
  await all.user.click(await screen.findByRole('button', { name: /^Set Variable/ }));
  fireEvent.click(button('Greeting'));
  await all.user.type(variable(), 'x');
  return all;
}

describe('typed panel text is never dropped without asking', () => {
  it.each([
    ['Undo', async (user: ReturnType<typeof userEvent.setup>) => user.click(button('Undo'))],
    ['the toolbar delete', async (user: ReturnType<typeof userEvent.setup>) => user.click(button('Delete Greeting'))],
    ['Ctrl+Z', async () => void fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })],
  ])('%s asks first', async (_name, act) => {
    const { user } = await typeInPanel();
    await act(user);
    await user.click(within(dialog()!).getByRole('button', { name: 'Keep editing' }));
    expect(variable()).toHaveValue('x');
    expect(button('Set Variable')).toBeInTheDocument();
    await act(user);
    await user.click(within(dialog()!).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('textbox', { name: 'Variable Name' })).toBeNull();
  });

  it('keeps Backspace in the question away from the canvas', async () => {
    const { user } = await typeInPanel();
    await user.click(button('Undo'));
    expect(dialog()!.closest('.nokey')).not.toBeNull();
  });

  it('counts typing in a note as unsaved before it is left', async () => {
    const { router } = await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'remember' } });
    void router.navigate('/setup/automation/flows/11');
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(router.state.location.pathname).toContain('/canvas');
  });

  it('Save with an invalid panel goes to the first invalid field', async () => {
    const { user } = await open();
    fireEvent.click(button('Greeting'));
    fireEvent.change(variable(), { target: { value: 'v'.repeat(201) } });
    await user.click(screen.getAllByRole('button', { name: 'Save' })[0]);
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();
    expect(variable()).toHaveFocus();
  });
});

describe('screen reader', () => {
  it('hears that a keyboard connection has started', async () => {
    const { user } = await open();
    screen.getByRole('button', { name: 'Connect Greeting' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Connecting from Greeting')).toHaveAttribute('role', 'status');
  });
});

describe('problem labels', () => {
  it('name the field as the panel of that step type does', async () => {
    api.publishAutomationFlow.mockRejectedValue(
      new ApiError(422, 'bad', {
        error: 'flow_format_error',
        problems: [
          { step_id: list.id, field: 'rows', code: 'required' },
          { step_id: rule.id, field: 'code', code: 'required' },
        ],
      }),
    );
    const { user } = await open();
    await user.click(button('Save & Activate'));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Errors' })).toBeInTheDocument());
    expect(button('Menu · Buttons · Required')).toBeInTheDocument();
    expect(button('Check · Condition · Required')).toBeInTheDocument();
  });
});
