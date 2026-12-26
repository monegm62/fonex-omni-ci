import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { createStep, type Draft } from '@/modules/automation-studio/editor/graph';
import { FlowEditorView } from '@/modules/automation-studio/editor/FlowEditorView';
import { FlowVersions } from '@/modules/automation-studio/FlowVersions';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

/** xyflow measures the DOM, which happy-dom does not lay out. */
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

const start = createStep('start', 'Start', { x: 60, y: 40 });
const hello = createStep('set_variable', 'Greeting', { x: 300, y: 40 });
const DRAFT: Draft = {
  steps: [start, hello],
  edges: [{ id: 'e1', source: start.id, target: hello.id, source_port: 'out' }],
  viewport: { x: 0, y: 0, zoom: 1 },
};
const FLOW = {
  id: 11,
  category_id: 1,
  name: 'Welcome Flow',
  type: 'web_chat' as const,
  version_label: '1.0',
  active: false,
  created_at: '2026-12-18T10:00:00Z',
  draft_revision: 3,
  draft: DRAFT,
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
    listFlowStepTypes: vi.fn().mockResolvedValue(['user_input', 'text', 'set_variable', 'note', 'quick_replies']),
    saveAutomationFlowDraft: vi.fn().mockImplementation((_id, revision: number) => Promise.resolve({ draft_revision: revision + 1 })),
    publishAutomationFlow: vi.fn().mockResolvedValue({}),
    setAutomationFlowActivation: vi.fn().mockResolvedValue({}),
    renameAutomationFlow: vi.fn().mockResolvedValue({}),
    getFlowVersion: vi.fn().mockResolvedValue({ id: 5, number: 2, version_label: '1.1', published_at: FLOW.created_at, graph: DRAFT }),
    listFlowVersions: vi.fn().mockResolvedValue([{ id: 5, number: 2, version_label: '1.1', published_at: FLOW.created_at }]),
    restoreFlowVersion: vi.fn().mockResolvedValue({}),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});

afterEach(() => Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, real));

function open(path = '/setup/automation/flows/11/canvas') {
  const router = createMemoryRouter(
    [
      { path: '/setup/automation/flows/:id/canvas', element: <FlowEditorView /> },
      { path: '/setup/automation/flows/:id', element: <p>details page</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return { router, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** A click on the canvas itself: d3-drag reads `event.view`, which happy-dom leaves empty for userEvent. */
const clickNode = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const topSave = () => screen.getAllByRole('button', { name: 'Save' })[0];
const ready = () => screen.findByRole('button', { name: 'Greeting' });
const sent = (call = 0) => api.saveAutomationFlowDraft.mock.calls[call] as [number, number, { draft: Draft }];
const toasts = () => useUiStore.getState().toasts.map((t) => t.title);

async function addText(user: ReturnType<typeof userEvent.setup>) {
  await user.click(button('Actions'));
  await user.click(await screen.findByRole('button', { name: /^Text/ }));
}

describe('flow editor', () => {
  it('saves the graph with its revision, then with the next one', async () => {
    const { user } = open();
    await ready();
    await user.click(button('Save'));
    expect(sent()[1]).toBe(3);
    expect(sent()[2].draft).toEqual(DRAFT);
    await user.click(button('Save'));
    expect(sent(1)[1]).toBe(4);
    expect(toasts()).toContain('Flow saved successfully!');
  });

  it('adds from the palette: only the channel types, searched by name and description', async () => {
    const { user } = open();
    await ready();
    await user.click(button('Actions'));
    expect(screen.queryByRole('button', { name: /^Carousel/ })).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Search nodes ...' }), 'sticky');
    expect(screen.queryByRole('button', { name: /^Note/ })).toBeNull();
    await user.clear(screen.getByRole('textbox', { name: 'Search nodes ...' }));
    await user.type(screen.getByRole('textbox', { name: 'Search nodes ...' }), 'static text');
    await user.click(button(/^Text/));
    await user.click(button('Save'));
    expect(sent()[2].draft.steps.map((s) => s.type)).toEqual(['start', 'set_variable', 'text']);
  });

  it('connects from the keyboard: Enter on an output, then on an input', async () => {
    const { user } = open();
    await ready();
    await addText(user);
    screen.getByRole('button', { name: 'Connect Greeting' }).focus();
    await user.keyboard('{Enter}');
    screen.getByRole('button', { name: 'Connect to Text' }).focus();
    await user.keyboard('{Enter}');
    await user.click(button('Save'));
    const { steps, edges } = sent()[2].draft;
    expect(edges).toContainEqual(expect.objectContaining({ source: hello.id, source_port: 'out', target: steps[2].id }));
  });

  it('deletes, undoes and redoes', async () => {
    const { user } = open();
    await ready();
    await user.click(button('Delete Greeting'));
    expect(screen.queryByRole('button', { name: 'Greeting' })).toBeNull();
    await user.click(button('Undo'));
    expect(await ready()).toBeInTheDocument();
    await user.click(button('Redo'));
    expect(screen.queryByRole('button', { name: 'Greeting' })).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    expect(await ready()).toBeInTheDocument();
  });

  it('409: the work stays on screen, the revision is not replaced, and Reload is offered', async () => {
    api.saveAutomationFlowDraft.mockRejectedValue(new ApiError(409, 'stale', { error: 'conflict' }));
    const { user } = open();
    await ready();
    await addText(user);
    await user.click(button('Save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed by someone else');
    expect(button('Text')).toBeInTheDocument();
    await user.click(button('Save'));
    expect(sent(1)[1]).toBe(3);
    expect(api.getAutomationFlow).toHaveBeenCalledTimes(1);
    await user.click(button('Reload'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reload' }));
    await ready();
    expect(api.getAutomationFlow).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Text' })).toBeNull();
  });

  it('Save & Activate saves first and publishes that revision', async () => {
    const { user } = open();
    await ready();
    await user.click(button('Save & Activate'));
    await waitFor(() => expect(api.publishAutomationFlow).toHaveBeenCalledWith(11, 4, true));
    expect(screen.getByRole('switch', { name: 'Activation' })).toBeChecked();
  });

  it('warns after publishing a flow that never hands over to a person', async () => {
    api.publishAutomationFlow.mockResolvedValue({ warnings: ['no_way_to_person'] });
    const { user } = open();
    await ready();
    await user.click(button('Save & Activate'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((toast) => toast.title)).toContainEqual(expect.stringContaining('no handover to a person'))
    );
  });

  it('problems mark the step and its field, and a click in the list opens it', async () => {
    api.publishAutomationFlow.mockRejectedValue(
      new ApiError(422, 'bad', {
        error: 'flow_format_error',
        problems: [
          { step_id: hello.id, field: 'variable', code: 'required' },
          { step_id: null, field: 'start', code: 'required' },
        ],
      }),
    );
    const { user } = open();
    await ready();
    await user.click(button('Save & Activate'));
    const list = await screen.findByRole('region', { name: 'Errors' });
    expect(button('Greeting Errors').closest('[data-problem]')).not.toBeNull();
    await user.click(within(list).getByRole('button', { name: 'Greeting · Variable Name · Required' }));
    expect(screen.getByRole('textbox', { name: 'Variable Name' })).toHaveAttribute('aria-invalid', 'true');
    // The revision that was saved is kept for the next try.
    await user.click(topSave());
    expect(sent(1)[1]).toBe(4);
    // A save does not check what a publish does: the problems stay until a publish passes.
    await waitFor(() => expect(toasts()).toContain('Flow saved successfully!'));
    expect(button(/^Errors/)).toBeInTheDocument();
  });

  it('a refused Save shows the problems too', async () => {
    api.saveAutomationFlowDraft.mockRejectedValue(
      new ApiError(422, 'bad', { error: 'flow_format_error', problems: [{ step_id: hello.id, field: 'value', code: 'too_long' }] }),
    );
    const { user } = open();
    await ready();
    await user.click(button('Save'));
    expect(await screen.findByRole('region', { name: 'Errors' })).toHaveTextContent('Greeting · Value · Too long');
  });

  it('the top Save takes what is typed in the open panel', async () => {
    const { user } = open();
    await clickNode('Greeting');
    await user.type(screen.getByRole('textbox', { name: 'Variable Name' }), 'name');
    await user.click(topSave());
    expect(sent()[2].draft.steps[1].settings.variable).toBe('name');
  });

  it('asks before another step replaces unsaved typing', async () => {
    const { user } = open();
    await ready();
    await addText(user);
    await clickNode('Greeting');
    await user.type(screen.getByRole('textbox', { name: 'Variable Name' }), 'x');
    await clickNode('Text');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('textbox', { name: 'Variable Name' })).toHaveValue('x');
  });

  it('asks before leaving with unsaved work, and not after saving', async () => {
    const { user, router } = open();
    await ready();
    await addText(user);
    await user.click(button('Go Back'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toContain('/canvas');
    await user.click(button('Save'));
    await user.click(button('Go Back'));
    expect(await screen.findByText('details page')).toBeInTheDocument();
  });

  it('renames the flow from the pencil', async () => {
    const { user } = open();
    await ready();
    await user.click(button('Rename'));
    await user.clear(screen.getByRole('textbox', { name: 'Flow Name' }));
    await user.type(screen.getByRole('textbox', { name: 'Flow Name' }), 'Returns{Enter}');
    expect(api.renameAutomationFlow).toHaveBeenCalledWith(11, 'Returns');
    expect(await screen.findByRole('heading', { name: 'Returns' })).toBeInTheDocument();
  });

  it('says when there is nothing published to activate', async () => {
    api.setAutomationFlowActivation.mockRejectedValue(new ApiError(409, 'none'));
    const { user } = open();
    await ready();
    await user.click(screen.getByRole('switch', { name: 'Activation' }));
    expect(toasts()).toContain('This flow has no published version yet');
  });

  it('builds a sub-canvas in a Grouped step and comes back', async () => {
    api.listFlowStepTypes.mockResolvedValue(['grouped', 'text']);
    const { user } = open();
    await ready();
    await user.click(button('Actions'));
    await user.click(button(/^Grouped/));
    await clickNode('Grouped');
    await user.click(button('Start New Canvas'));
    expect(screen.queryByRole('button', { name: 'Greeting' })).toBeNull();
    await user.click(button(/^Text/));
    await user.click(button('Go Back'));
    await ready();
    await user.click(button('Save'));
    const group = sent()[2].draft.steps[2];
    expect(group.steps!.map((s) => s.type)).toEqual(['start', 'text']);
  });

  it.each([
    ['a supervisor', 'supervisor' as const, '/setup/automation/flows/11/canvas'],
    ['a published version', 'admin' as const, '/setup/automation/flows/11/canvas?version=2'],
  ])('is read-only for %s', async (_who, role, path) => {
    useAuthStore.setState({ role });
    open(path);
    await clickNode('Greeting');
    for (const name of ['Save', 'Save & Activate', 'Actions', 'Rename', 'Undo', 'Auto arrange', 'Delete Greeting', 'Duplicate Greeting']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Variable Name' })).toBeDisabled();
    expect(button('Zoom in')).toBeInTheDocument();
  });

  it('is in Arabic with the canvas still left to right', async () => {
    setAppLocale('ar');
    await i18n.changeLanguage('ar');
    open();
    await screen.findByRole('button', { name: 'Greeting' });
    expect(button('حفظ وتفعيل')).toBeInTheDocument();
    expect(document.querySelector('.react-flow')!.closest('[dir]')!.getAttribute('dir')).toBe('ltr');
  });
});

describe('Flow Details versions', () => {
  function versions(props: Partial<Parameters<typeof FlowVersions>[0]> = {}) {
    const onRestored = vi.fn();
    const router = createMemoryRouter(
      [
        { path: '/', element: <FlowVersions flowId={11} revision={3} canRestore unsaved={false} onRestored={onRestored} {...props} /> },
        { path: '/setup/automation/flows/:id/canvas', element: <p>canvas page</p> },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>,
    );
    return { router, onRestored, user: userEvent.setup() };
  }

  it('restores into the draft after asking, with the revision on screen', async () => {
    const { user, onRestored } = versions();
    await user.click(await screen.findByRole('button', { name: 'Restore 2' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
    expect(api.restoreFlowVersion).toHaveBeenCalledWith(11, 2, 3);
    expect(onRestored).toHaveBeenCalled();
  });

  it('says why a restore was refused', async () => {
    api.restoreFlowVersion.mockRejectedValue(new ApiError(409, 'rows', { error: 'table_has_rows' }));
    const { user, onRestored } = versions();
    await user.click(await screen.findByRole('button', { name: 'Restore 2' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Restore' }));
    expect(toasts()[0]).toContain('This table has data');
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('views a version on the canvas; a supervisor cannot restore', async () => {
    const { user, router } = versions({ canRestore: false });
    await user.click(await screen.findByRole('button', { name: 'View 2' }));
    expect(screen.queryByRole('button', { name: /Restore/ })).toBeNull();
    expect(router.state.location.search).toBe('?version=2');
  });

  it('has an empty state and a retry', async () => {
    api.listFlowVersions.mockRejectedValueOnce(new Error('x')).mockResolvedValue([]);
    const { user } = versions();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No data available')).toBeInTheDocument();
  });
});

describe('flow editor focus', () => {
  it('moves into the panel when it opens and back to the step when it closes', async () => {
    const { user } = open();
    const node = await ready();
    node.focus();
    fireEvent.click(node);
    const panel = await screen.findByRole('region', { name: 'Set Variable' });
    expect(panel).toHaveFocus();
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(node).toHaveFocus();
  });

  it('takes the reader to the error list when a publish is refused', async () => {
    api.publishAutomationFlow.mockRejectedValue(
      new ApiError(422, 'bad', { error: 'flow_format_error', problems: [{ step_id: hello.id, field: 'variable', code: 'required' }] }),
    );
    const { user } = open();
    await ready();
    await user.click(button('Save & Activate'));
    expect(await screen.findByRole('region', { name: 'Errors' })).toHaveFocus();
  });
});

describe('flow editor sub-canvas', () => {
  it('asks before Go Back drops typing in a step of a group', async () => {
    api.listFlowStepTypes.mockResolvedValue(['grouped', 'set_variable']);
    const { user } = open();
    await ready();
    await user.click(button('Actions'));
    await user.click(button(/^Grouped/));
    await clickNode('Grouped');
    await user.click(button('Start New Canvas'));
    await user.click(button(/^Set Variable/));
    await clickNode('Set Variable');
    await user.type(screen.getByRole('textbox', { name: 'Variable Name' }), 'x');
    await user.click(button('Go Back'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('textbox', { name: 'Variable Name' })).toHaveValue('x');
    await user.click(button('Go Back'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }));
    expect(await ready()).toBeInTheDocument();
  });
});

describe('flow editor problem marks', () => {
  const refuse = (problems: object[]) =>
    api.publishAutomationFlow.mockRejectedValue(new ApiError(422, 'bad', { error: 'flow_format_error', problems }));

  it('marks Start, offers no dead row and skips a removed step', async () => {
    refuse([
      { step_id: start.id, field: 'edges', code: 'not_connected' },
      { step_id: null, field: 'viewport', code: 'invalid' },
      { step_id: 'gone', field: 'url', code: 'required' },
    ]);
    const { user } = open();
    await ready();
    await user.click(button('Save & Activate'));
    const list = await screen.findByRole('region', { name: 'Errors' });
    expect(document.querySelector('.react-flow__node-start [data-problem]')).not.toBeNull();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    expect(button('Errors (2)')).toBeInTheDocument();
  });

  it('marks a note, and holds its fields to the server limits', async () => {
    const note = createStep('note', 'Note', { x: 300, y: 200 });
    api.getAutomationFlow.mockResolvedValue({ ...FLOW, draft: { ...DRAFT, steps: [...DRAFT.steps, note] } });
    refuse([{ step_id: note.id, field: 'title', code: 'too_long' }]);
    const { user } = open();
    await ready();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveAttribute('maxlength', '200');
    expect(screen.getByRole('textbox', { name: 'Enter notes description' })).toHaveAttribute('maxlength', '4096');
    await user.click(button('Save & Activate'));
    await screen.findByRole('region', { name: 'Errors' });
    expect(document.querySelector('.react-flow__node-note [data-problem]')).not.toBeNull();
  });
});

describe('Debug and Test in the editor header', () => {
  it('opens the console for an admin and saves a changed draft before starting', async () => {
    api.startFlowSession = vi.fn().mockRejectedValue(new Error('down'));
    api.saveAutomationFlowDraft.mockRejectedValueOnce(new ApiError(409, 'conflict'));
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Debug' }));
    const panel = screen.getByRole('complementary', { name: 'Debug Console' });
    // Nothing changed: nothing to save.
    await user.click(within(panel).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(api.startFlowSession).toHaveBeenCalledTimes(1));
    expect(api.saveAutomationFlowDraft).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('button', { name: /^Note/ }));
    await user.click(within(panel).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(api.saveAutomationFlowDraft).toHaveBeenCalledTimes(1));
    expect(api.startFlowSession).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Test on Web Chat' }));
    expect(screen.queryByRole('complementary', { name: 'Debug Console' })).not.toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Test on Web Chat' })).toBeInTheDocument();
  });

  it('does not save a second time over a save that is still on its way', async () => {
    api.startFlowSession = vi.fn().mockRejectedValue(new Error('down'));
    api.saveAutomationFlowDraft.mockReturnValue(new Promise(() => undefined));
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('button', { name: /^Note/ }));
    await user.click(screen.getByRole('button', { name: 'Debug' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const start = within(screen.getByRole('complementary', { name: 'Debug Console' })).getByRole('button', { name: 'Start' });
    expect(start).toBeDisabled();
    expect(api.saveAutomationFlowDraft).toHaveBeenCalledTimes(1);
    expect(api.startFlowSession).not.toHaveBeenCalled();
  });

  it('lists the problems the server found when it refuses to run the draft', async () => {
    const problems = [{ code: 'required', step_id: hello.id, field: 'name' }];
    api.startFlowSession = vi.fn().mockRejectedValue(new ApiError(422, 'invalid', { error: 'invalid_draft', problems }));
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Debug' }));
    await user.click(within(screen.getByRole('complementary', { name: 'Debug Console' })).getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('region', { name: 'Errors' })).toBeInTheDocument();
  });

  it.each([
    ['supervisor', '/setup/automation/flows/11/canvas'],
    ['admin', '/setup/automation/flows/11/canvas?version=5'],
  ])('has neither for %s at %s', async (role, path) => {
    useAuthStore.setState({ role: role as 'admin' });
    open(path);
    await screen.findByTestId('flow-editor');
    expect(screen.queryByRole('button', { name: 'Debug' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Test on/ })).not.toBeInTheDocument();
  });
});
