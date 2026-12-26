import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiAgent, AiCustomTool } from '@/app/aiApi';
import { setAppLocale } from '@/app/i18n';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { loadCodeEditor } from '@/modules/agentic-ai/codeEditorLoader';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderAppRouter } from './renderWithProviders';

/** The real editor is CodeMirror (loaded on demand); tests use a plain text area. */
vi.mock('@/modules/agentic-ai/codeEditorLoader', () => ({ loadCodeEditor: vi.fn() }));

function FakeEditor({ value, onChange, label }: { value: string; onChange: (next: string) => void; label: string }) {
  return <textarea aria-label={label} data-testid="code-editor" value={value} onChange={(e) => onChange(e.target.value)} />;
}

const LAZY = { timeout: 15_000 };
/** The parse call waits for typing to pause. */
const PARSE = { timeout: 4_000 };

function seedAdmin() {
  useAuthStore.setState({
    accessToken: 'jwt-p7',
    initialized: true,
    isAuthenticated: true,
    role: 'admin',
    selectedWorkspaceId: 100,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role: 'admin',
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

const SOURCE = 'def lookup(sku: str):\n    return {"sku": sku}\n';

function customTool(overrides: Partial<AiCustomTool> & Pick<AiCustomTool, 'id' | 'name'>): AiCustomTool {
  return {
    description: '',
    language: 'python',
    entry_function: 'lookup',
    parameters: [{ name: 'sku', type: 'string', required: true, default: null, description: 'The SKU' }],
    secrets: [],
    env_prefix: 'OMNI',
    context_env: [
      { name: 'OMNI_JWT', key: 'JWT', note: 'Auto injected' },
      { name: 'OMNI_MESSAGE', key: 'MESSAGE', note: 'Auto injected' },
    ],
    network_allow_list: [],
    network_notice: null,
    created_at: null,
    updated_at: null,
    source_code: SOURCE,
    ...overrides,
  };
}

const LANGUAGES = {
  items: [
    { key: 'python', name: 'Python', available: true, packages: ['requests', 'httpx'], empty_message: 'No packages available', notice: null },
    {
      key: 'javascript',
      name: 'JavaScript',
      available: false,
      packages: [],
      empty_message: 'No packages available',
      notice: 'JavaScript tools are not available yet. Write this tool in Python.',
    },
  ],
};

function parsed(overrides: Record<string, unknown> = {}) {
  return {
    functions: ['lookup', 'helper'],
    entry_found: false,
    parameters: [],
    syntax_error: null,
    from_last_good: false,
    messages: { functions: null, parameters: 'Select an entry function to see its parameters.' },
    ...overrides,
  };
}

interface Call {
  url: URL;
  method: string;
  body: unknown;
}

type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

function json(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const answer = await handler(call);
    if (answer) return answer;
    if (url.pathname === '/ai/v1/custom-tools/languages') return json(LANGUAGES);
    return json({ ok: true });
  });
  return calls;
}

const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.url.pathname === path);

beforeEach(() => {
  setAppLocale('en');
  seedAdmin();
  vi.mocked(loadCodeEditor).mockResolvedValue(FakeEditor);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Phase 7 S5 — Custom Tools list', () => {
  it('shows cards, searches, and deletes after a confirmation naming the agents', async () => {
    const user = userEvent.setup();
    let items = [
      customTool({ id: 4, name: 'stock_lookup', description: 'Live stock of one SKU' }),
      customTool({ id: 5, name: 'order_status' }),
    ];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'DELETE' && url.pathname === '/ai/v1/custom-tools/4') {
        items = items.filter((t) => t.id !== 4);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/ai/v1/custom-tools/4') return json({ ...items[0], used_by: [{ id: 9, name: 'Sales Agent' }] });
      if (url.pathname === '/ai/v1/custom-tools') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        return json({ items: items.filter((t) => t.name.includes(q)) });
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/custom-tools']);
    const card = await screen.findByTestId('custom-tool-card-4', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Custom Tools')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Write custom functions in your preferred language for your AI agents to call as tools. Each tool runs in a sandboxed environment.',
      })
    ).toBeInTheDocument();
    // The reference shows tool names in the UI font (Phase 7 compare).
    expect(within(card).getByText('stock_lookup')).not.toHaveClass('font-mono');
    expect(within(card).getByText('Live stock of one SKU')).toBeInTheDocument();
    expect(within(screen.getByTestId('custom-tool-card-5')).getByText('No description provided')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Manage stock_lookup' })).toHaveAttribute('href', '/agentic-ai/custom-tools/4');

    await user.type(screen.getByPlaceholderText('Search custom tools'), 'order');
    await waitFor(() => expect(screen.queryByTestId('custom-tool-card-4')).not.toBeInTheDocument());
    expect(calls.some((c) => c.url.searchParams.get('q') === 'order')).toBe(true);
    await user.clear(screen.getByPlaceholderText('Search custom tools'));

    await user.click(await screen.findByRole('button', { name: 'Actions for stock_lookup' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByTestId('custom-tool-delete-dialog');
    expect(within(dialog).getByText(/Are you sure you want to delete stock_lookup\?/)).toBeInTheDocument();
    expect(await within(dialog).findByTestId('custom-tool-delete-dependents')).toHaveTextContent('Sales Agent');
    await user.click(within(dialog).getByTestId('custom-tool-delete-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('custom-tool-card-4')).not.toBeInTheDocument());
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The custom tool has been deleted successfully');
    expect(getHelpKeyForPath('/agentic-ai/custom-tools/4')).toBe('help.customTools');
  });

  it('shows the reference empty state with "Create custom tool"', async () => {
    const user = userEvent.setup();
    mockFetch(({ url }) => (url.pathname === '/ai/v1/custom-tools' ? json({ items: [] }) : undefined));
    const { router } = renderAppRouter(['/agentic-ai/custom-tools']);
    const empty = await screen.findByTestId('custom-tools-empty', {}, LAZY);
    expect(within(empty).getByText('No custom tools yet')).toBeInTheDocument();
    expect(within(empty).getByText('Create your first custom tool to give your agents new capabilities.')).toBeInTheDocument();
    await user.click(within(empty).getByRole('button', { name: 'Create custom tool' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/custom-tools/new'));
  });
});

describe('Phase 7 S5 — Custom tool form', () => {
  it('new: the reference breadcrumb, name placeholder and section order (Secrets before the code)', async () => {
    mockFetch(() => undefined);
    renderAppRouter(['/agentic-ai/custom-tools/new']);
    const form = await screen.findByTestId('custom-tool-form', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Create custom tool')).toBeInTheDocument();
    expect(within(form).getByPlaceholderText('e.g. get_weather')).toBeInTheDocument();
    expect(within(form).getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Main Details',
      'Secrets',
      'Source code',
      'Parameters',
      'Available Packages',
    ]);
    // Language sits with the editor it loads, not in Main Details.
    const code = within(form).getByRole('region', { name: 'Source code' });
    expect(within(code).getByRole('combobox', { name: 'Language' })).toBeInTheDocument();
    expect(
      within(form).getByRole('button', {
        name: 'Available to your code as environment variables (for example, os.environ["API_KEY"] in Python). Values are encrypted and never shown again.',
      })
    ).toBeInTheDocument();
  });

  it('new: language loads the editor, parse fills the entry function and parameters, then it is created', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method, body }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/custom-tools/parse') {
        const entry = (body as { entry_function: string }).entry_function;
        return json(
          entry === 'lookup'
            ? parsed({
                entry_found: true,
                parameters: [{ name: 'sku', type: 'string', required: true, default: null }],
                messages: { functions: null, parameters: null },
              })
            : parsed()
        );
      }
      if (method === 'POST' && url.pathname === '/ai/v1/custom-tools') return json(customTool({ id: 6, name: 'stock_lookup' }), 201);
      if (url.pathname === '/ai/v1/custom-tools/6') return json({ ...customTool({ id: 6, name: 'stock_lookup' }), used_by: [] });
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/custom-tools/new']);
    const form = await screen.findByTestId('custom-tool-form', {}, LAZY);
    expect(within(form).getByRole('heading', { name: 'Main Details' })).toBeInTheDocument();
    expect(within(form).getByPlaceholderText('What does this tool do? Agents use this to decide when to call it.')).toBeInTheDocument();
    expect(within(form).getByText('Select a language and the editor will load its configuration.')).toBeInTheDocument();
    expect(loadCodeEditor).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('custom-tool-save'));
    expect(screen.getByTestId('custom-tool-name-error')).toHaveTextContent('Name is required');
    expect(screen.getByTestId('custom-tool-language-error')).toHaveTextContent('Language is required');

    await user.type(screen.getByTestId('custom-tool-name'), 'stock lookup');
    await user.click(screen.getByTestId('custom-tool-save'));
    expect(screen.getByTestId('custom-tool-name-error')).toHaveTextContent(
      'Use up to 64 letters, numbers, hyphens or underscores, no spaces.'
    );
    await user.clear(screen.getByTestId('custom-tool-name'));
    await user.type(screen.getByTestId('custom-tool-name'), 'stock_lookup');

    const language = screen.getByRole('combobox', { name: 'Language' });
    expect(within(language).getByRole('option', { name: 'JavaScript' })).toBeDisabled();
    await user.selectOptions(language, 'python');
    const editor = await screen.findByTestId('code-editor');
    expect(loadCodeEditor).toHaveBeenCalledTimes(1);
    expect(within(form).getByText('requests')).toBeInTheDocument();

    await user.click(screen.getByTestId('custom-tool-save'));
    expect(screen.getByTestId('custom-tool-code-error')).toHaveTextContent('Source code is required');
    expect(screen.getByTestId('custom-tool-entry-error')).toHaveTextContent('Entry function is required');

    await user.type(editor, 'def lookup(sku: str): pass');
    const entry = screen.getByRole('combobox', { name: 'Entry Function *' });
    await waitFor(() => expect(within(entry).getByRole('option', { name: 'lookup' })).toBeInTheDocument(), PARSE);
    expect(within(entry).getByRole('option', { name: 'Select a function' })).toBeInTheDocument();
    expect(screen.getByText('Select an entry function to see its parameters.')).toBeInTheDocument();
    // Typing waits: one parse for the whole burst of keys.
    expect(posts(calls, '/ai/v1/custom-tools/parse')).toHaveLength(1);

    await user.selectOptions(entry, 'lookup');
    const description = await screen.findByPlaceholderText('What should agents pass here?', {}, PARSE);
    expect(screen.getByTestId('custom-tool-param-sku')).toHaveTextContent('sku');
    await user.type(description, 'The SKU');
    await user.click(within(screen.getByTestId('custom-tool-secrets')).getByRole('button', { name: 'Add' }));
    const secretRow = screen.getAllByTestId(/^custom-tool-secret-/)[0];
    await user.type(within(secretRow).getByRole('textbox'), 'API_KEY');
    await user.type(within(secretRow).getByLabelText('Secret value'), 's3cret');

    await user.click(screen.getByTestId('custom-tool-save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/custom-tools/6'));
    expect(posts(calls, '/ai/v1/custom-tools')[0].body).toEqual({
      name: 'stock_lookup',
      description: '',
      language: 'python',
      source_code: 'def lookup(sku: str): pass',
      entry_function: 'lookup',
      parameters: [{ name: 'sku', description: 'The SKU' }],
      secrets: [{ name: 'API_KEY', value: 's3cret' }],
      env_prefix: 'OMNI',
    });
    // Owner decision (#15): no network allow-list until the egress proxy ships.
    expect(posts(calls, '/ai/v1/custom-tools')[0].body).not.toHaveProperty('network_allow_list');
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('Custom tool created successfully');
  });

  it('says the parse messages: last good parameters, an unsupported type, no parameters', async () => {
    const user = userEvent.setup();
    let answer = parsed({
      functions: ['lookup'],
      entry_found: true,
      from_last_good: true,
      syntax_error: 'invalid syntax',
      parameters: [
        { name: 'sku', type: 'string', required: true, default: null },
        { name: 'when', type: 'unknown', required: true, default: null, error: 'This parameter type is not supported.' },
      ],
      messages: {
        functions: "Your code has a syntax error, so this list is from the last version that didn't.",
        parameters: "Your code has a syntax error, so these parameters are from the last version that didn't.",
      },
    });
    mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/custom-tools/parse') return json(answer);
      if (url.pathname === '/ai/v1/custom-tools/4') return json({ ...customTool({ id: 4, name: 'stock_lookup' }), used_by: [] });
      return undefined;
    });
    renderAppRouter(['/agentic-ai/custom-tools/4']);
    await screen.findByTestId('custom-tool-form', {}, LAZY);
    await user.type(await screen.findByTestId('code-editor'), ' #');
    expect(
      await screen.findByText("Your code has a syntax error, so these parameters are from the last version that didn't.", {}, PARSE)
    ).toBeInTheDocument();
    const when = screen.getByTestId('custom-tool-param-when');
    expect(within(when).getByText('This parameter type is not supported.')).toBeInTheDocument();
    expect(within(when).getByPlaceholderText('Fix this parameter in your code before describing it.')).toBeDisabled();

    answer = parsed({ functions: ['lookup'], entry_found: true, parameters: [], messages: { functions: null, parameters: 'This function takes no parameters.' } });
    await user.type(screen.getByTestId('code-editor'), '#');
    expect(await screen.findByText('This function takes no parameters.', {}, PARSE)).toBeInTheDocument();
  });

  it('edit: saved secrets, context env, packages; Test runs the saved tool; unsaved changes block it', async () => {
    const user = userEvent.setup();
    const saved = customTool({
      id: 4,
      name: 'stock_lookup',
      secrets: [{ name: 'API_KEY', saved: true }],
      network_allow_list: ['api.example.com'],
      network_notice: 'This tool has a network allow-list. Allow-lists need the egress proxy, which is not installed yet, so the tool does not run until the list is empty.',
    });
    const calls = mockFetch(({ url, method, body }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/custom-tools/4/test') {
        return json({ ok: true, value: { sku: 'A1', stock: 3 }, error: null, error_code: null, output: 'checking A1\n', output_truncated: false, duration_ms: 42 });
      }
      if (method === 'POST' && url.pathname === '/ai/v1/custom-tools/parse') {
        return json(parsed({ functions: ['lookup'], entry_found: true, parameters: saved.parameters, messages: { functions: null, parameters: null } }));
      }
      if (method === 'PUT' && url.pathname === '/ai/v1/custom-tools/4') return json({ ...saved, ...(body as object) });
      if (url.pathname === '/ai/v1/custom-tools/4') return json({ ...saved, used_by: [] });
      return undefined;
    });
    renderAppRouter(['/agentic-ai/custom-tools/4']);
    const form = await screen.findByTestId('custom-tool-form', {}, LAZY);
    expect(screen.getByTestId('custom-tool-name')).toHaveValue('stock_lookup');
    expect(await screen.findByTestId('code-editor')).toHaveValue(SOURCE);
    const secret = within(screen.getAllByTestId(/^custom-tool-secret-/)[0]).getByLabelText('Secret value');
    expect(secret).toHaveValue('');
    expect(secret).toHaveAttribute('placeholder', 'Saved — leave blank to keep');
    expect(secret).toHaveAttribute('type', 'password');
    expect(within(form).getByText(/Your code can read context values from environment variables prefixed with/)).toHaveTextContent('OMNI_');
    expect(within(screen.getByTestId('custom-tool-env-OMNI_JWT')).getByText('Auto injected')).toBeInTheDocument();
    expect(within(form).getByText('httpx')).toBeInTheDocument();
    // Hidden until the egress proxy ships (#15): no field, no label, no notice.
    expect(screen.queryByTestId('custom-tool-network-notice')).toBeNull();
    expect(screen.queryByText(/allow-list/i)).toBeNull();
    expect(screen.queryByPlaceholderText('api.example.com')).toBeNull();

    const test = screen.getByTestId('custom-tool-test');
    expect(within(test).getByText('Run the test to see its output.')).toBeInTheDocument();
    await user.type(within(test).getByRole('textbox', { name: 'sku' }), 'A1');
    await user.click(within(test).getByRole('button', { name: 'Test' }));
    expect(await within(test).findByTestId('custom-tool-test-value')).toHaveTextContent('"stock": 3');
    expect(within(test).getByText('Terminal output')).toBeInTheDocument();
    expect(within(test).getByTestId('custom-tool-test-output')).toHaveTextContent('checking A1');
    expect(posts(calls, '/ai/v1/custom-tools/4/test')[0].body).toEqual({
      source_code: SOURCE,
      entry_function: 'lookup',
      arguments: { sku: 'A1' },
      message: '',
    });

    // Changed code: save first.
    await user.type(screen.getByTestId('code-editor'), '# more');
    await user.click(within(test).getByRole('button', { name: 'Test' }));
    expect(within(test).getByTestId('custom-tool-test-unsaved')).toHaveTextContent(
      'You have unsaved changes. Please save first before testing.'
    );
    expect(posts(calls, '/ai/v1/custom-tools/4/test')).toHaveLength(1);

    await user.click(screen.getByTestId('custom-tool-save'));
    await waitFor(() => expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('Custom tool updated successfully'));
    const put = calls.find((c) => c.method === 'PUT')?.body as { secrets: unknown };
    expect(put.secrets).toEqual([{ name: 'API_KEY', value: null }]);
    expect(put).not.toHaveProperty('network_allow_list');
  });

  it('falls back to a plain text area when the editor cannot load', async () => {
    const user = userEvent.setup();
    vi.mocked(loadCodeEditor).mockRejectedValue(new Error('chunk failed'));
    mockFetch(() => undefined);
    renderAppRouter(['/agentic-ai/custom-tools/new']);
    await screen.findByTestId('custom-tool-form', {}, LAZY);
    // The languages arrive after the form renders; select once the option is there.
    await screen.findByRole('option', { name: 'Python' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'python');
    expect(await screen.findByText("The code editor couldn't be loaded. Check your connection and try again.")).toBeInTheDocument();
    expect(screen.getByText('You can still write and save code here, but highlighting and completion are turned off.')).toBeInTheDocument();
    await user.type(screen.getByTestId('custom-tool-code-fallback'), 'def f(): pass');
    expect(screen.getByTestId('custom-tool-code-fallback')).toHaveValue('def f(): pass');
  });
});

describe('Phase 7 S5 — Agent form custom tools', () => {
  it('the Tools picker has a "Custom tools" group and saves kind custom', async () => {
    const user = userEvent.setup();
    const agentBody = (agent: Partial<AiAgent>) => ({
      id: 5,
      name: 'Billing Agent',
      description: '',
      soul: 'x',
      is_active: true,
      is_attachment_aware: false,
      skill_ids: [],
      sub_agent_ids: [],
      source_ids: [],
      tools: [],
      updated_at: null,
      ...agent,
    });
    const calls = mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/mcps') return json({ items: [] });
      if (url.pathname === '/ai/v1/custom-tools') return json({ items: [customTool({ id: 4, name: 'stock_lookup' })] });
      if (method === 'GET' && url.pathname === '/ai/v1/agents') return json({ items: [] });
      if (method === 'POST' && url.pathname === '/ai/v1/agents') return json(agentBody({}), 201);
      if (url.pathname === '/ai/v1/agents/5') return json(agentBody({}));
      if (url.pathname === '/ai/v1/agents/5/team') return json({ nodes: [], edges: [] });
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/new']);
    await screen.findByTestId('agent-form', {}, LAZY);
    await user.type(screen.getByTestId('agent-name'), 'Billing Agent');
    await user.type(screen.getByTestId('agent-soul'), 'You answer billing questions.');
    await user.click(screen.getByTestId('agent-tools-add'));
    const panel = await screen.findByTestId('agent-tools-add-panel');
    const group = within(panel).getByRole('group', { name: 'Custom tools' });
    await user.click(within(group).getByRole('checkbox', { name: /stock_lookup/ }));
    await user.keyboard('{Escape}');
    const row = screen.getByTestId('agent-tool-c-4');
    expect(within(row).getByText('Custom tools')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Settings for stock_lookup' }));
    // A custom tool may change something: approval starts On.
    expect(within(screen.getByRole('dialog', { name: 'Settings for stock_lookup' })).getByRole('switch', { name: 'HITL' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.url.pathname === '/ai/v1/agents')).toHaveLength(1));
    expect((calls.find((c) => c.method === 'POST' && c.url.pathname === '/ai/v1/agents')?.body as { tools: unknown }).tools).toEqual([
      { kind: 'custom', custom_tool_id: 4, builtin_key: null, mcp_tool_id: null, hitl: true, terminal: true },
    ]);
  });
});
