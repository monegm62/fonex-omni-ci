import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OmniAiClient } from '@/app/aiApi';
import { ApiError } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { loadCodeEditor } from '@/modules/agentic-ai/codeEditorLoader';
import { FunctionFormView } from '@/modules/automation-studio/functions/FunctionFormView';
import { FunctionsListView } from '@/modules/automation-studio/functions/FunctionsListView';
import { argsFrom, fieldsOf, parseSchema } from '@/modules/automation-studio/functions/functionModel';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderAppRouter } from './renderWithProviders';

vi.mock('@/modules/agentic-ai/codeEditorLoader', () => ({ loadCodeEditor: vi.fn() }));

function FakeEditor({ value, onChange, label }: { value: string; onChange: (next: string) => void; label: string }) {
  return <textarea aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />;
}

const schema = {
  type: 'object',
  properties: { city: { type: 'string' }, count: { type: 'integer' }, urgent: { type: 'boolean' }, extra: { type: 'object' } },
  required: ['city'],
};
const fn = {
  id: 3,
  name: 'lookup_order',
  description: 'Finds an order',
  params_schema: schema,
  call_function: 'return args.city;',
  updated_at: '2026-12-22T09:00:00Z',
};
const inUse = new ApiError(409, 'Flows use this function', {
  error: 'function_in_use',
  flows: [{ id: 11, name: 'Welcome Flow' }],
});

let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  vi.mocked(loadCodeEditor).mockResolvedValue(FakeEditor);
  // No agent uses the function, unless a test says otherwise.
  vi.spyOn(OmniAiClient.prototype, 'functionAgents').mockResolvedValue([]);
  api = {
    listAutomationFunctions: vi.fn().mockResolvedValue([fn]),
    getAutomationFunction: vi.fn().mockResolvedValue(fn),
    createAutomationFunction: vi.fn().mockResolvedValue({ ...fn, id: 9 }),
    updateAutomationFunction: vi.fn().mockResolvedValue(fn),
    deleteAutomationFunction: vi.fn().mockResolvedValue(undefined),
    runAutomationFunction: vi.fn().mockResolvedValue({ result: { total: 4 }, logs: ['looked up'] }),
  };
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
});
afterEach(() => vi.clearAllMocks());

function open(path = '/setup/automation/functions') {
  const router = createMemoryRouter(
    [
      { path: '/setup/automation', element: <p>home</p> },
      { path: '/setup/automation/functions', element: <FunctionsListView /> },
      { path: '/setup/automation/functions/new', element: <FunctionFormView /> },
      { path: '/setup/automation/functions/:id', element: <FunctionFormView /> },
      { path: '/setup/automation/flows/:id', element: <p>flow page</p> },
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

const field = (name: string) => screen.findByRole('textbox', { name });
const button = (name: string) => screen.getByRole('button', { name });

describe('function parameters', () => {
  it('accepts an object with properties and nothing else', () => {
    expect(parseSchema(JSON.stringify(schema))).toEqual(schema);
    for (const bad of ['{', '[]', '{"type":"string"}', '{"type":"object","properties":[]}']) {
      expect(parseSchema(bad)).toBeNull();
    }
  });

  it('builds typed arguments and leaves empty ones out', () => {
    const fields = fieldsOf(schema);
    expect(argsFrom(fields, { city: 'Cairo', count: '2', urgent: 'false', extra: '{"a":1}' })).toEqual({
      args: { city: 'Cairo', count: 2, urgent: false, extra: { a: 1 } },
      invalid: [],
      missing: [],
    });
    expect(argsFrom(fields, { city: '', count: 'x', extra: '{' })).toEqual({
      args: {},
      invalid: ['count', 'extra'],
      missing: ['city'],
    });
  });
});

describe('Functions list', () => {
  it('shows name and description with edit and delete', async () => {
    open();
    const row = (await screen.findByRole('cell', { name: 'lookup_order' })).closest('tr')!;
    expect(within(row).getByText('Finds an order')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Edit lookup_order' })).toHaveAttribute('href', '/setup/automation/functions/3');
    expect(screen.getByRole('link', { name: 'Create New Function' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Automation Dashboard' })).toHaveAttribute('href', '/setup/automation');
  });

  it('shows the empty state', async () => {
    api.listAutomationFunctions.mockResolvedValue([]);
    open();
    expect(await screen.findByText('There are no functions yet')).toBeInTheDocument();
    // Only the header one, as the reference.
    expect(screen.getAllByRole('link', { name: 'Create New Function' })).toHaveLength(1);
  });

  it('says when the list cannot be read and retries', async () => {
    api.listAutomationFunctions.mockRejectedValueOnce(new Error('down'));
    const { user } = open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to get functions');
    await user.click(button('Try again'));
    expect(await screen.findByRole('cell', { name: 'lookup_order' })).toBeInTheDocument();
  });

  it('deletes after a confirmation', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Delete lookup_order' }));
    expect(api.deleteAutomationFunction).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('Delete lookup_order?');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(api.deleteAutomationFunction).toHaveBeenCalledWith(3);
  });

  it('names the AI agents that use the function before deleting it', async () => {
    const users = vi.spyOn(OmniAiClient.prototype, 'functionAgents').mockResolvedValue(['Sales', 'Support']);
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Delete lookup_order' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('list', { name: 'AI Agents' })).toHaveTextContent('SalesSupport');
    expect(users).toHaveBeenCalledWith(3, expect.anything());
  });

  it('shows the flows that stop a delete, with links', async () => {
    api.deleteAutomationFunction.mockRejectedValue(inUse);
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Delete lookup_order' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('link', { name: 'Welcome Flow' })).toHaveAttribute('href', '/setup/automation/flows/11');
  });

  it('names the function in the Arabic confirmation', async () => {
    setAppLocale('ar');
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'حذف lookup_order' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('حذف lookup_order؟');
  });

  it('says when a delete fails', async () => {
    api.deleteAutomationFunction.mockRejectedValue(new Error('down'));
    const { user } = open();
    await user.click(await screen.findByRole('button', { name: 'Delete lookup_order' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.title === 'Failed to delete function')).toBe(true),
    );
  });
});

describe('New Function and Function Details', () => {
  it('asks for a name, code and a usable schema before saving', async () => {
    const { user } = open('/setup/automation/functions/new');
    const params = await field('Parameters');
    await user.clear(params);
    await user.type(params, 'nope');
    await user.click(button('Save'));
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Call function is required')).toBeInTheDocument();
    expect(screen.getByText('Invalid schema: expected an object with properties')).toBeInTheDocument();
    expect(api.createAutomationFunction).not.toHaveBeenCalled();
    await user.type(await field('Function Name'), 'constructor');
    expect(screen.queryByText('Name is required')).not.toBeInTheDocument();
    expect(await field('Function Name')).toHaveAttribute('aria-invalid', 'true');
  });

  it('creates the function and opens its page without the leave question', async () => {
    const { user, router } = open('/setup/automation/functions/new');
    await user.type(await field('Function Name'), 'lookup_order');
    await user.type(await field('Call Function'), 'return 1;');
    await user.click(button('Save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/setup/automation/functions/9'));
    expect(api.createAutomationFunction).toHaveBeenCalledWith({
      name: 'lookup_order',
      description: '',
      params_schema: { type: 'object', properties: {} },
      call_function: 'return 1;',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cannot test what is not saved', async () => {
    const { user } = open('/setup/automation/functions/new');
    await field('Function Name');
    expect(button('Test')).toBeDisabled();
    expect(screen.getByText('No Params available')).toBeInTheDocument();
    await user.type(await field('Function Name'), 'x');
    expect(button('Test')).toBeDisabled();
  });

  it('runs the saved function with arguments from the schema and shows result and logs', async () => {
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('city'), 'Cairo');
    await user.type(await field('count'), '2');
    await user.click(button('Test'));
    expect(api.runAutomationFunction).toHaveBeenCalledWith(3, { city: 'Cairo', count: 2 });
    expect(await screen.findByText(/"total": 4/)).toBeInTheDocument();
    expect(screen.getByText('looked up')).toBeInTheDocument();
    await user.type(await field('Description'), '!');
    expect(button('Test')).toBeDisabled();
  });

  it('keeps what is typed while the save is on its way', async () => {
    let answer: (value: unknown) => void = () => undefined;
    api.updateAutomationFunction.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('Description'), '!');
    await user.click(button('Save'));
    await user.type(await field('Description'), '?');
    answer({ ...fn, description: 'Finds an order!' });
    await waitFor(() => expect(button('Save')).toBeEnabled());
    expect(await field('Description')).toHaveValue('Finds an order!?');
    expect(button('Test')).toBeDisabled();
  });

  it('lists the arguments of parameters that are not saved yet', async () => {
    const { user } = open('/setup/automation/functions/new');
    const params = await field('Parameters');
    await user.clear(params);
    await user.click(params);
    await user.paste(JSON.stringify(schema));
    expect(screen.queryByText('No Params available')).not.toBeInTheDocument();
    expect(await field('city')).toBeInTheDocument();
  });

  it('asks before leaving while a save is on its way, even with nothing else changed', async () => {
    api.updateAutomationFunction.mockReturnValue(new Promise(() => undefined));
    const { user, router } = open('/setup/automation/functions/3');
    await field('Description');
    await user.click(button('Save'));
    await user.click(screen.getByRole('link', { name: 'Functions' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/setup/automation/functions/3');
    expect(within(screen.getByTestId('function-form')).getByRole('button', { name: 'Discard', hidden: true })).toBeDisabled();
  });

  it('cannot be typed into while it is being created', async () => {
    api.createAutomationFunction.mockReturnValue(new Promise(() => undefined));
    const { user } = open('/setup/automation/functions/new');
    await user.type(await field('Function Name'), 'fresh');
    await user.type(await field('Call Function'), 'return 1;');
    const form = (await field('Function Name')).closest('form')!;
    expect(form).not.toHaveAttribute('inert');
    await user.click(button('Save'));
    expect(form).toHaveAttribute('inert');
  });

  it('starts a parameter named like an object method empty', async () => {
    api.getAutomationFunction.mockResolvedValue({ ...fn, params_schema: { type: 'object', properties: { toString: { type: 'string' } } } });
    open('/setup/automation/functions/3');
    expect(await field('toString')).toHaveValue('');
  });

  it('shows the code error with its logs', async () => {
    api.runAutomationFunction.mockRejectedValue(
      new ApiError(422, 'boom is not defined', { error: 'code_thrown', message: 'boom is not defined', logs: ['before'] }),
    );
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('city'), 'Cairo');
    await user.click(button('Test'));
    expect(await screen.findByRole('alert')).toHaveTextContent('boom is not defined');
    expect(screen.getByText('before')).toBeInTheDocument();
  });

  it('asks for a required argument itself', async () => {
    const { user } = open('/setup/automation/functions/3');
    await field('city');
    await user.click(button('Test'));
    expect(await field('city')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Required');
    expect(api.runAutomationFunction).not.toHaveBeenCalled();
  });

  it.each([
    ['code_timeout', 'The code ran for too long'],
    ['code_memory', 'The code used too much memory'],
    ['internal', 'Failed to run function'],
  ])('says %s in the screen language', async (error, english) => {
    api.runAutomationFunction.mockRejectedValue(new ApiError(422, 'server words', { error }));
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('city'), 'Cairo');
    await user.click(button('Test'));
    expect(await screen.findByRole('alert')).toHaveTextContent(english);
  });

  it('says shortly that code cannot run, and still saves', async () => {
    api.runAutomationFunction.mockRejectedValue(
      new ApiError(503, 'The code sandbox is not available', { error: 'code_unavailable' }),
    );
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('city'), 'Cairo');
    await user.click(button('Test'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Code cannot run right now');
    await user.type(await field('Description'), '!');
    await user.click(button('Save'));
    await waitFor(() => expect(api.updateAutomationFunction).toHaveBeenCalled());
  });

  it('shows the flows that stop a rename', async () => {
    api.updateAutomationFunction.mockRejectedValue(inUse);
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('Function Name'), '2');
    await user.click(button('Save'));
    expect(await screen.findByRole('link', { name: 'Welcome Flow' })).toBeInTheDocument();
  });

  it('marks a taken name', async () => {
    api.updateAutomationFunction.mockRejectedValue(new ApiError(409, 'taken', { error: 'conflict' }));
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('Function Name'), '2');
    await user.click(button('Save'));
    expect(await screen.findByText('Please enter a different descriptive name')).toBeInTheDocument();
  });

  it('shows a schema the server refuses under Parameters', async () => {
    api.updateAutomationFunction.mockRejectedValue(
      new ApiError(422, 'Invalid schema: "pattern" is not supported', { error: 'invalid_schema' }),
    );
    const { user } = open('/setup/automation/functions/3');
    await user.type(await field('Description'), '!');
    await user.click(button('Save'));
    expect(await screen.findByText('The data schema is not valid: "pattern" is not supported')).toBeInTheDocument();
  });

  it('asks before leaving with changes, and Discard leaves without asking', async () => {
    const { user, router } = open('/setup/automation/functions/3');
    await user.type(await field('Description'), '!');
    await user.click(screen.getByRole('link', { name: 'Functions' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.click(button('Keep editing'));
    await user.click(button('Discard'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/setup/automation/functions'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says when the function cannot be read', async () => {
    api.getAutomationFunction.mockRejectedValue(new ApiError(404, 'x'));
    open('/setup/automation/functions/77');
    expect(await screen.findByText('Failed to get functions')).toBeInTheDocument();
  });
});

describe('who reaches Functions', () => {
  const signIn = (role: 'admin' | 'supervisor') => useAuthStore.setState({ initialized: true, isAuthenticated: true, role, selectedWorkspaceId: 1 } as never);

  it('opens for an admin from Profile Settings', async () => {
    signIn('admin');
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
      getAutomationSettings: vi.fn().mockResolvedValue({ intent_confidence_threshold: 0.4, handover_timeout_sec: 60, language_detection: false }),
    });
    renderAppRouter(['/setup/automation/profile-settings']);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Functions' }, { timeout: 15_000 }));
    expect(await screen.findByRole('cell', { name: 'lookup_order' }, { timeout: 15_000 })).toBeInTheDocument();
  });

  it.each(['/setup/automation/functions', '/setup/automation/functions/new', '/setup/automation/functions/3'])(
    'refuses a supervisor at %s',
    async (path) => {
      signIn('supervisor');
      const view = renderAppRouter([path]);
      await waitFor(() => expect(view.router.state.location.pathname).toBe('/access-denied'), { timeout: 15_000 });
      expect(api.listAutomationFunctions).not.toHaveBeenCalled();
      expect(api.getAutomationFunction).not.toHaveBeenCalled();
    },
  );
});
