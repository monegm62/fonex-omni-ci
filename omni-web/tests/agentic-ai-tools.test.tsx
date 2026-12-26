import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiAgent, AiMcpServer, AiMcpTool, AiTask } from '@/app/aiApi';
import { i18n, setAppLocale } from '@/app/i18n';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { renderAppRouter } from './renderWithProviders';

const LAZY = { timeout: 15_000 };
/** One poll of a running task (every 2 s) plus room for a busy runner. */
const POLL = { timeout: 6_000 };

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

const BUILT_IN: AiMcpServer = {
  id: 'built-in',
  built_in: true,
  name: null,
  description: null,
  transport: null,
  url: null,
  headers: [],
  auto_sync: false,
  sync_status: 'synced',
  sync_error: null,
  notice: null,
  synced_at: null,
  tool_count: 2,
  task: null,
};

function server(overrides: Partial<AiMcpServer> & { id: number; name: string }): AiMcpServer {
  return {
    built_in: false,
    description: '',
    transport: 'streamable_http',
    url: 'https://mcp.example.com/mcp',
    command: null,
    headers: [],
    auto_sync: true,
    sync_status: 'synced',
    sync_error: null,
    notice: null,
    synced_at: '2026-12-18T10:00:00+00:00',
    next_sync_allowed_at: null,
    next_sync_at: null,
    tool_count: 2,
    task: null,
    updated_at: null,
    ...overrides,
  };
}

const SHOP = server({ id: 5, name: 'Demo Shop MCP', description: 'Orders and stock' });

function tool(overrides: Partial<AiMcpTool> & { name: string }): AiMcpTool {
  return { id: null, builtin_key: null, description: '', input_schema: {}, available: true, needs_approval: false, ...overrides };
}

const BUILTIN_TOOLS = [
  tool({ name: 'handover', builtin_key: 'handover', description: 'Hand this conversation over to a human workgroup.' }),
  tool({ name: 'send_carousel', builtin_key: 'send_carousel', description: 'Reply with a row of cards.' }),
];
const SHOP_TOOLS = [
  tool({ id: 31, name: 'check_items', description: 'Live price and stock of products.' }),
  tool({ id: 32, name: 'cancel_order', description: 'Cancel one order.', available: false }),
];

function agent(overrides: Partial<AiAgent> & Pick<AiAgent, 'id' | 'name'>): AiAgent {
  return {
    description: '',
    soul: `# Role\nYou are ${overrides.name}.`,
    is_active: true,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: null,
    ...overrides,
  };
}

function task(overrides: Partial<AiTask> & Pick<AiTask, 'id'>): AiTask {
  return { kind: 'mcp_sync', status: 'queued', progress: 0, error: null, ...overrides };
}

interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | null;
}

type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      signal: init?.signal ?? null,
    };
    calls.push(call);
    const answer = await handler(call);
    if (answer) return answer;
    return url.pathname === '/ai/v1/knowledge-bases' || url.pathname === '/ai/v1/custom-tools'
      ? json({ items: [] })
      : json({ ok: true });
  });
  return calls;
}

const aiCalls = (calls: Call[], method: string, path: string): Call[] =>
  calls.filter((c) => c.method === method && c.url.pathname === path);

function sse(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A stream that stays open until the request is aborted (then it errors like a fetch does). */
function heldStream(signal: AbortSignal | null, first = ''): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first) controller.enqueue(new TextEncoder().encode(first));
      signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function stream(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** The standard MCP answers: the list, the built-in and Demo Shop servers and their tools. */
function mcpRoutes({ url }: Call): Response | undefined {
  if (url.pathname === '/ai/v1/mcps') return json({ items: [BUILT_IN, SHOP] });
  if (url.pathname === '/ai/v1/mcps/built-in') return json(BUILT_IN);
  if (url.pathname === '/ai/v1/mcps/built-in/tools') return json({ items: BUILTIN_TOOLS, notice: null });
  if (url.pathname === '/ai/v1/mcps/5/tools') return json({ items: SHOP_TOOLS, notice: null });
  return undefined;
}

beforeEach(() => {
  setAppLocale('en');
  seedAdmin();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Phase 7 S4 — MCPs list', () => {
  const FAILED = server({ id: 6, name: 'Broken MCP', sync_status: 'failed', sync_error: 'Timed out' });
  const NEW_ONE = server({ id: 7, name: 'Fresh MCP', sync_status: 'requires_sync', synced_at: null });

  it('shows the built-in server under the product name, external servers, statuses, tabs and search', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url }) => {
      if (url.pathname !== '/ai/v1/mcps') return undefined;
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json({ items: [BUILT_IN, ...[SHOP, FAILED, NEW_ONE].filter((s) => (s.name ?? '').toLowerCase().includes(q))] });
    });
    renderAppRouter(['/agentic-ai/mcps']);
    const builtIn = await screen.findByTestId('mcp-card-built-in', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('MCPs')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: "Connect MCP servers to give your agents tools from external systems. Fonex Omni's built-in tools are available by default.",
      })
    ).toBeInTheDocument();
    expect(within(builtIn).getByText('Fonex Omni')).toBeInTheDocument();
    expect(within(builtIn).getByText('Built-in')).toBeInTheDocument();
    expect(within(builtIn).getByText('Ready')).toBeInTheDocument();
    expect(within(builtIn).queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(screen.getByTestId('mcp-manage-built-in')).toHaveAttribute('href', '/agentic-ai/mcps/built-in');

    const shop = screen.getByTestId('mcp-card-5');
    expect(within(shop).getByText('External')).toBeInTheDocument();
    expect(within(shop).getByText('Ready')).toBeInTheDocument();
    expect(within(shop).getByRole('button', { name: 'Actions for Demo Shop MCP' })).toBeInTheDocument();
    expect(within(screen.getByTestId('mcp-card-6')).getByText('Sync Failed')).toBeInTheDocument();
    expect(within(screen.getByTestId('mcp-card-7')).getByText('Requires Sync')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'External' }));
    expect(screen.queryByTestId('mcp-card-built-in')).not.toBeInTheDocument();
    expect(screen.getByTestId('mcp-card-5')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Installed' }));
    await user.type(screen.getByPlaceholderText('Search connections'), 'broken');
    await waitFor(() => expect(screen.queryByTestId('mcp-card-5')).not.toBeInTheDocument());
    expect(screen.getByTestId('mcp-card-6')).toBeInTheDocument();
    expect(aiCalls(calls, 'GET', '/ai/v1/mcps').some((c) => c.url.searchParams.get('q') === 'broken')).toBe(true);

    await user.click(screen.getByRole('button', { name: 'New' }));
    expect(await screen.findByTestId('mcp-form', {}, LAZY)).toBeInTheDocument();
  });

  it('deletes an external server after a confirmation naming the agents that use it', async () => {
    const user = userEvent.setup();
    let items = [BUILT_IN, SHOP];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'DELETE' && url.pathname === '/ai/v1/mcps/5') {
        items = [BUILT_IN];
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/ai/v1/mcps/5') return json({ ...SHOP, used_by: [{ id: 9, name: 'Sales Agent' }] });
      if (url.pathname === '/ai/v1/mcps') return json({ items });
      return undefined;
    });
    renderAppRouter(['/agentic-ai/mcps']);
    await screen.findByTestId('mcp-card-5', {}, LAZY);
    await user.click(screen.getByRole('button', { name: 'Actions for Demo Shop MCP' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByTestId('mcp-delete-dialog');
    expect(within(dialog).getByText(/Are you sure you want to delete Demo Shop MCP\?/)).toBeInTheDocument();
    expect(await within(dialog).findByTestId('mcp-delete-dependents')).toHaveTextContent('Sales Agent');
    await user.click(within(dialog).getByTestId('mcp-delete-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('mcp-card-5')).not.toBeInTheDocument());
    expect(aiCalls(calls, 'DELETE', '/ai/v1/mcps/5')).toHaveLength(1);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The MCP server has been deleted successfully');
  });
});

describe('Phase 7 S4 — MCP server page', () => {
  it('external: tool cards, Sync Tools with progress, then the reference toast and fresh tools', async () => {
    const user = userEvent.setup();
    let synced = false;
    const calls = mockFetch((call) => {
      const { url, method } = call;
      if (method === 'POST' && url.pathname === '/ai/v1/mcps/5/sync') return json(task({ id: 77, status: 'progress', progress: 50 }), 202);
      if (url.pathname === '/ai/v1/tasks/77') {
        synced = true;
        return json(task({ id: 77, status: 'completed', progress: 100 }));
      }
      if (url.pathname === '/ai/v1/mcps/5') return json({ ...SHOP, used_by: [] });
      if (url.pathname === '/ai/v1/mcps/5/tools') {
        return json({ items: synced ? [...SHOP_TOOLS, tool({ id: 33, name: 'find_order' })] : SHOP_TOOLS, notice: null });
      }
      return mcpRoutes(call);
    });
    renderAppRouter(['/agentic-ai/mcps/5']);
    await screen.findByTestId('mcp-server-view', {}, LAZY);
    const header = screen.getByTestId('omni-breadcrumb-card');
    expect(within(header).getByText('MCPs')).toBeInTheDocument();
    expect(within(header).getByText('Demo Shop MCP')).toBeInTheDocument();
    expect(within(header).getByText('Ready')).toBeInTheDocument();
    expect(within(header).getByText('External')).toBeInTheDocument();

    const tools = screen.getByTestId('mcp-tools');
    expect(within(tools).getByRole('heading', { name: 'Tools' })).toBeInTheDocument();
    const check = within(tools).getByTestId('mcp-tool-check_items');
    // The reference shows MCP tool names in the UI font (Phase 7 compare).
    expect(within(check).getByText('check_items')).not.toHaveClass('font-mono');
    expect(within(check).getByText('Available')).toBeInTheDocument();
    expect(within(check).getByText('Live price and stock of products.')).toHaveClass('line-clamp-3');
    expect(within(within(tools).getByTestId('mcp-tool-cancel_order')).getByText('Unavailable on this server')).toBeInTheDocument();

    await user.click(within(tools).getByRole('button', { name: 'Sync Tools' }));
    expect(within(await screen.findByTestId('mcp-task-progress')).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    expect(within(tools).getByRole('button', { name: 'Sync Tools' })).toBeDisabled();
    await waitFor(() => expect(within(tools).getByTestId('mcp-tool-find_order')).toBeInTheDocument(), POLL);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('Tools have been successfully synced');
    expect(screen.getByTestId('mcp-announcer')).toHaveTextContent('Tools have been successfully synced');
    expect(aiCalls(calls, 'POST', '/ai/v1/mcps/5/sync')).toHaveLength(1);
  });

  it('a broken server shows the reference notice; 429 starts the cool-down; 409 says so', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    mockFetch((call) => {
      const { url, method } = call;
      if (method === 'POST' && url.pathname === '/ai/v1/mcps/6/sync') {
        attempt += 1;
        return attempt === 1
          ? json({ detail: 'This server is already syncing' }, 409)
          : json({ detail: 'Wait 10 minutes after the last sync before you sync again.' }, 429, { 'Retry-After': '90' });
      }
      if (url.pathname === '/ai/v1/mcps/6') {
        return json({
          ...server({ id: 6, name: 'Broken MCP', sync_status: 'failed', sync_error: 'Timed out' }),
          notice: 'Tools on this server do not run until it is fixed in MCP settings.',
          used_by: [],
        });
      }
      if (url.pathname === '/ai/v1/mcps/6/tools') {
        return json({ items: [], notice: 'Tools on this server do not run until it is fixed in MCP settings.' });
      }
      return mcpRoutes(call);
    });
    renderAppRouter(['/agentic-ai/mcps/6']);
    await screen.findByTestId('mcp-server-view', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Sync Failed')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-notice')).toHaveTextContent('Tools on this server do not run until it is fixed in MCP settings.');
    expect(screen.getByTestId('mcp-notice')).toHaveTextContent('Timed out');
    expect(screen.getByText('No tools on this server.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sync Tools' }));
    expect(await screen.findByTestId('mcp-sync-error')).toHaveTextContent('This server is already syncing');
    await user.click(screen.getByRole('button', { name: 'Sync Tools' }));
    expect(await screen.findByTestId('mcp-cooldown')).toHaveTextContent(
      'Wait 10 minutes after the last sync before you sync again.'
    );
    expect(screen.getByTestId('mcp-cooldown')).toHaveTextContent(/01:\d\d/);
    expect(screen.getByRole('button', { name: 'Sync Tools' })).toBeDisabled();
  });

  it('built-in: the product name, no Sync Tools, the built-in tools', async () => {
    mockFetch(mcpRoutes);
    renderAppRouter(['/agentic-ai/mcps/built-in']);
    await screen.findByTestId('mcp-server-view', {}, LAZY);
    const header = screen.getByTestId('omni-breadcrumb-card');
    expect(within(header).getByText('Fonex Omni')).toBeInTheDocument();
    expect(within(header).getByText('Built-in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync Tools' })).toBeNull();
    expect(screen.getByTestId('mcp-tool-handover')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-tool-send_carousel')).toBeInTheDocument();
    expect(getHelpKeyForPath('/agentic-ai/mcps/built-in')).toBe('help.mcps');
    // The full reference sentence, with the product's name in place of the vendor's.
    expect(i18n.t('help.mcps', { product: 'Fonex Omni' })).toBe(
      "Connect MCP servers to give your agents tools from external systems. Fonex Omni's built-in tools are available by default."
    );
  });
});

describe('Phase 7 S4 — MCP server form', () => {
  it('new: checks every field next to it, then posts and opens the server page', async () => {
    const user = userEvent.setup();
    let posts = 0;
    const calls = mockFetch((call) => {
      const { url, method } = call;
      if (method === 'POST' && url.pathname === '/ai/v1/mcps') {
        posts += 1;
        if (posts === 1) return json({ detail: 'Another server has this name', code: 'duplicate_name' }, 409);
        return json(server({ id: 8, name: 'Orders MCP', sync_status: 'requires_sync', synced_at: null }), 201);
      }
      if (url.pathname === '/ai/v1/mcps/8') return json({ ...server({ id: 8, name: 'Orders MCP' }), used_by: [] });
      if (url.pathname === '/ai/v1/mcps/8/tools') return json({ items: [], notice: null });
      return mcpRoutes(call);
    });
    const { router } = renderAppRouter(['/agentic-ai/mcps/new']);
    const form = await screen.findByTestId('mcp-form', {}, LAZY);
    expect(within(form).getByRole('heading', { name: 'Server Details' })).toBeInTheDocument();
    expect(within(form).getByRole('heading', { name: 'Authentication Headers' })).toBeInTheDocument();
    expect(
      within(form).getByRole('button', { name: 'Define the headers this server requires for authentication. Values are stored securely.' })
    ).toBeInTheDocument();
    expect(within(form).getByPlaceholderText('What does this MCP server provide?')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-auto-sync')).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-name-error')).toHaveTextContent('Name is required');
    expect(screen.getByTestId('mcp-url-error')).toHaveTextContent('URL is required');
    expect(screen.getByTestId('mcp-name')).toHaveFocus();

    await user.type(screen.getByTestId('mcp-name'), 'Orders MCP');
    await user.type(screen.getByTestId('mcp-url'), 'ftp://orders');
    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-url-error')).toHaveTextContent('Enter a valid http:// or https:// URL');
    await user.clear(screen.getByTestId('mcp-url'));
    await user.type(screen.getByTestId('mcp-url'), 'https://orders.example.com/mcp');
    await user.click(screen.getByTestId('mcp-save'));
    expect(await screen.findByTestId('mcp-name-error')).toHaveTextContent('Duplicate name');
    await user.click(screen.getByTestId('mcp-save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/mcps/8'));
    expect(aiCalls(calls, 'POST', '/ai/v1/mcps')[1].body).toEqual({
      name: 'Orders MCP',
      description: '',
      transport: 'streamable_http',
      url: 'https://orders.example.com/mcp',
      headers: [],
      auto_sync: true,
    });
  });

  it('new: header rows need unique names and a value; Delete header removes a row', async () => {
    const user = userEvent.setup();
    const calls = mockFetch((call) => {
      const { url, method } = call;
      if (method === 'POST' && url.pathname === '/ai/v1/mcps') return json(server({ id: 8, name: 'Orders MCP' }), 201);
      if (url.pathname === '/ai/v1/mcps/8') return json({ ...server({ id: 8, name: 'Orders MCP' }), used_by: [] });
      if (url.pathname === '/ai/v1/mcps/8/tools') return json({ items: [], notice: null });
      return mcpRoutes(call);
    });
    const { router } = renderAppRouter(['/agentic-ai/mcps/new']);
    await screen.findByTestId('mcp-form', {}, LAZY);
    await user.type(screen.getByTestId('mcp-name'), 'Orders MCP');
    await user.type(screen.getByTestId('mcp-url'), 'https://orders.example.com/mcp');

    // Two headers with the same name, and one without a value.
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const rows = screen.getAllByTestId(/^mcp-header-row-/);
    await user.type(within(rows[0]).getByRole('textbox', { name: 'Name' }), 'Authorization');
    await user.type(within(rows[0]).getByLabelText('Header value'), 'Bearer abc');
    await user.type(within(rows[1]).getByRole('textbox', { name: 'Name' }), 'authorization');
    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Header names must be unique');
    await user.clear(within(rows[1]).getByRole('textbox', { name: 'Name' }));
    await user.type(within(rows[1]).getByRole('textbox', { name: 'Name' }), 'X-Store');
    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Value is required');
    await user.click(within(rows[1]).getByRole('button', { name: 'Delete header' }));
    expect(screen.getAllByTestId(/^mcp-header-row-/)).toHaveLength(1);

    await user.click(screen.getByTestId('mcp-save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/mcps/8'));
    expect(aiCalls(calls, 'POST', '/ai/v1/mcps')[0].body).toEqual({
      name: 'Orders MCP',
      description: '',
      transport: 'streamable_http',
      url: 'https://orders.example.com/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer abc' }],
      auto_sync: true,
    });
  });

  it('edit: a saved header value is never shown, blank keeps it; delete names the agents', async () => {
    const user = userEvent.setup();
    const saved = server({ id: 5, name: 'Demo Shop MCP', headers: [{ name: 'Authorization', saved: true }] });
    const calls = mockFetch((call) => {
      const { url, method } = call;
      if (method === 'PUT' && url.pathname === '/ai/v1/mcps/5') return json({ ...saved, ...(call.body as object) });
      if (method === 'DELETE' && url.pathname === '/ai/v1/mcps/5') return new Response(null, { status: 204 });
      if (url.pathname === '/ai/v1/mcps/5') return json({ ...saved, used_by: [{ id: 9, name: 'Sales Agent' }] });
      return mcpRoutes(call);
    });
    const { router } = renderAppRouter(['/agentic-ai/mcps/5/edit']);
    await screen.findByTestId('mcp-form', {}, LAZY);
    expect(screen.getByTestId('mcp-name')).toHaveValue('Demo Shop MCP');
    const value = screen.getByLabelText('Header value');
    expect(value).toHaveValue('');
    expect(value).toHaveAttribute('placeholder', 'Saved — leave blank to keep');
    expect(value).toHaveAttribute('type', 'password');

    await user.type(screen.getByTestId('mcp-description'), 'Orders');
    await user.click(screen.getByTestId('mcp-save'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/mcps/5')).toHaveLength(1));
    expect(aiCalls(calls, 'PUT', '/ai/v1/mcps/5')[0].body).toEqual({
      name: 'Demo Shop MCP',
      description: 'Orders',
      url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', value: null }],
      auto_sync: true,
    });

    await user.click(screen.getByTestId('mcp-delete'));
    const dialog = await screen.findByTestId('mcp-delete-dialog');
    expect(within(dialog).getByTestId('mcp-delete-dependents')).toHaveTextContent('Sales Agent');
    await user.click(within(dialog).getByTestId('mcp-delete-dialog-confirm'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/mcps'));
  });
});

describe('Phase 7 S4 — MCP server form, saved headers', () => {
  const SAVED = server({ id: 5, name: 'Demo Shop MCP', headers: [{ name: 'Authorization', saved: true }] });

  function editFetch(): Call[] {
    return mockFetch((call) => {
      const { url, method } = call;
      if (method === 'PUT' && url.pathname === '/ai/v1/mcps/5') return json({ ...SAVED, ...(call.body as object) });
      if (url.pathname === '/ai/v1/mcps/5') return json({ ...SAVED, used_by: [] });
      return mcpRoutes(call);
    });
  }

  it('a changed URL needs the saved header values again', async () => {
    const user = userEvent.setup();
    const calls = editFetch();
    renderAppRouter(['/agentic-ai/mcps/5/edit']);
    await screen.findByTestId('mcp-form', {}, LAZY);
    await user.clear(screen.getByTestId('mcp-url'));
    await user.type(screen.getByTestId('mcp-url'), 'https://other.example.com/mcp');
    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Value is required');
    expect(aiCalls(calls, 'PUT', '/ai/v1/mcps/5')).toHaveLength(0);
    await user.type(screen.getByLabelText('Header value'), 'Bearer new');
    await user.click(screen.getByTestId('mcp-save'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/mcps/5')).toHaveLength(1));
    expect((aiCalls(calls, 'PUT', '/ai/v1/mcps/5')[0].body as { headers: unknown }).headers).toEqual([
      { name: 'Authorization', value: 'Bearer new' },
    ]);
  });

  it('a renamed saved header needs its value again', async () => {
    const user = userEvent.setup();
    const calls = editFetch();
    renderAppRouter(['/agentic-ai/mcps/5/edit']);
    await screen.findByTestId('mcp-form', {}, LAZY);
    const headerName = within(screen.getAllByTestId(/^mcp-header-row-/)[0]).getByRole('textbox', { name: 'Name' });
    await user.clear(headerName);
    await user.type(headerName, 'X-Api-Key');
    await user.click(screen.getByTestId('mcp-save'));
    expect(screen.getByTestId('mcp-headers-error')).toHaveTextContent('Value is required');
    expect(aiCalls(calls, 'PUT', '/ai/v1/mcps/5')).toHaveLength(0);
  });
});

describe('Phase 7 S4 — Agent form Tools', () => {
  it('adds tools from a picker grouped by server (built-in first); HITL turns Terminal on and holds it', async () => {
    const user = userEvent.setup();
    const calls = mockFetch((call) => {
      const { url, method } = call;
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (method === 'GET' && url.pathname === '/ai/v1/agents') return json({ items: [] });
      if (method === 'POST' && url.pathname === '/ai/v1/agents') return json(agent({ id: 5, name: 'Billing Agent' }), 201);
      if (url.pathname === '/ai/v1/agents/5') return json(agent({ id: 5, name: 'Billing Agent' }));
      if (url.pathname === '/ai/v1/agents/5/team') return json({ nodes: [], edges: [] });
      return mcpRoutes(call);
    });
    renderAppRouter(['/agentic-ai/agents/new']);
    await screen.findByTestId('agent-form', {}, LAZY);
    const section = screen.getByTestId('agent-tools');
    expect(within(section).getByText('Tools')).toBeInTheDocument();
    expect(within(section).getByText('No tools. The agent can only reply.')).toBeInTheDocument();

    await user.type(screen.getByTestId('agent-name'), 'Billing Agent');
    await user.type(screen.getByTestId('agent-soul'), 'You answer billing questions.');
    await user.click(screen.getByTestId('agent-tools-add'));
    const panel = await screen.findByTestId('agent-tools-add-panel');
    const groups = within(panel).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Fonex Omni', 'Demo Shop MCP']);
    expect(within(groups[1]).getByText('Unavailable on this server')).toBeInTheDocument();
    await user.click(within(panel).getByRole('checkbox', { name: /handover/ }));
    await user.click(within(panel).getByRole('checkbox', { name: /check_items/ }));
    await user.keyboard('{Escape}');

    // Reference layout: tools are small chips (name + server, ×); the HITL / Terminal flags live
    // in the tool's own settings panel, opened from the chip.
    const row = screen.getByTestId('agent-tool-m-31');
    expect(within(row).getByText('check_items')).toHaveClass('font-mono');
    expect(within(row).getByText('Demo Shop MCP')).toBeInTheDocument();
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('agent-tool-b-handover')).getByText('Fonex Omni')).toBeInTheDocument();
    const open = within(row).getByRole('button', { name: 'Settings for check_items' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    await user.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    const settings = screen.getByRole('dialog', { name: 'Settings for check_items' });
    expect(
      within(settings).getByRole('button', {
        name: 'The agent pauses before it calls this tool and waits for a reviewer to approve or reject the call. Terminal turns on with it.',
      })
    ).toBeInTheDocument();
    expect(
      within(settings).getByRole('button', {
        name: 'The agent ends the turn as soon as this tool returns, and replies with the raw result. The model never reads that result, so it cannot summarize it or call another tool afterwards.',
      })
    ).toBeInTheDocument();
    const hitl = within(settings).getByRole('switch', { name: 'HITL' });
    const terminal = within(settings).getByRole('switch', { name: 'Terminal' });
    expect(terminal).not.toHaveAttribute('aria-describedby');
    await user.click(hitl);
    expect(terminal).toHaveAttribute('aria-checked', 'true');
    expect(terminal).toBeDisabled();
    // Why it is held: the HITL sentence, read with the switch.
    expect(terminal).toHaveAccessibleDescription(
      'The agent pauses before it calls this tool and waits for a reviewer to approve or reject the call. Terminal turns on with it.'
    );
    // HITL off gives Terminal back its own value (off here); on, then HITL on/off keeps it on.
    await user.click(hitl);
    expect(terminal).toHaveAttribute('aria-checked', 'false');
    expect(terminal).toBeEnabled();
    await user.click(terminal);
    await user.click(hitl);
    await user.click(hitl);
    expect(terminal).toHaveAttribute('aria-checked', 'true');
    await user.click(terminal);
    await user.click(hitl);
    // A chip whose call waits for a reviewer says so.
    expect(within(row).getByRole('img', { name: 'HITL' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Settings for check_items' })).not.toBeInTheDocument();
    expect(open).toHaveFocus();
    expect(within(section).getByText('2')).toBeInTheDocument();

    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(aiCalls(calls, 'POST', '/ai/v1/agents')).toHaveLength(1));
    expect((aiCalls(calls, 'POST', '/ai/v1/agents')[0].body as { tools: unknown }).tools).toEqual([
      { kind: 'builtin', builtin_key: 'handover', mcp_tool_id: null, hitl: false, terminal: false },
      { kind: 'mcp', builtin_key: null, mcp_tool_id: 31, hitl: true, terminal: true },
    ]);
  });

  it('shows saved tools with their server and an unavailable one', async () => {
    const saved = agent({
      id: 1,
      name: 'Support Agent',
      tools: [
        {
          kind: 'mcp',
          mcp_tool_id: 32,
          builtin_key: null,
          name: 'cancel_order',
          server_id: 5,
          server_name: 'Demo Shop MCP',
          hitl: true,
          terminal: true,
          available: false,
        },
      ],
    });
    mockFetch((call) => {
      const { url } = call;
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/agents') return json({ items: [saved] });
      if (url.pathname === '/ai/v1/agents/1') return json(saved);
      if (url.pathname === '/ai/v1/agents/1/team') return json({ nodes: [], edges: [] });
      return mcpRoutes(call);
    });
    renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    const row = screen.getByTestId('agent-tool-m-32');
    expect(within(row).getByText('Unavailable on this server')).toBeInTheDocument();
    await userEvent.setup().click(within(row).getByRole('button', { name: 'Settings for cancel_order' }));
    const settings = screen.getByRole('dialog', { name: 'Settings for cancel_order' });
    expect(within(settings).getByRole('switch', { name: 'HITL' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Phase 7 S4 — Test Chat approvals, carousel, handover', () => {
  const SUPPORT = agent({ id: 1, name: 'Support Agent' });

  it('a HITL call shows an approval card; sending waits; Approve streams the rest of the turn', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') {
        return stream(
          sse('run_started', { run_id: 4 }) +
            sse('approval_required', {
              approval_id: 3,
              session_id: 12,
              tool_name: 'demo_shop_mcp__cancel_order',
              tool: 'cancel_order',
              server: 'Demo Shop MCP',
              arguments: { order: 'A-100' },
            }) +
            sse('done', { run_id: 4, status: 'awaiting_approval', reply: '', error: null, approval_id: 3 })
        );
      }
      if (method === 'POST' && url.pathname === '/ai/v1/test-console/sessions/12/approvals/3') {
        return stream(sse('done', { run_id: 5, status: 'replied', reply: 'Order A-100 is cancelled.', error: null }));
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Cancel A-100{Enter}');

    const card = await screen.findByTestId('console-approval');
    expect(screen.getByTestId('console-announcer')).toHaveTextContent(
      'cancel_order: Approve or reject the pending tool call first'
    );
    expect(within(card).getByText('cancel_order')).toHaveClass('font-mono');
    expect(within(card).getByText('Demo Shop MCP')).toBeInTheDocument();
    expect(within(card).getByText('Pending')).toBeInTheDocument();
    expect(card).toHaveTextContent('"order": "A-100"');
    expect(screen.queryByTestId('console-outcome')).not.toBeInTheDocument();

    // While the call waits, a new message is not sent.
    await user.type(screen.getByTestId('console-input'), 'Hello?{Enter}');
    expect(screen.getByTestId('console-pending')).toHaveTextContent('Approve or reject the pending tool call first');
    expect(aiCalls(calls, 'POST', '/ai/v1/agents/1/test')).toHaveLength(1);
    expect(screen.getByTestId('console-input')).toHaveValue('Hello?');

    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('Order A-100 is cancelled.');
    expect(aiCalls(calls, 'POST', '/ai/v1/test-console/sessions/12/approvals/3')[0].body).toEqual({ decision: 'approve' });
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByTestId('console-pending')).not.toBeInTheDocument();
    expect(screen.getByTestId('console-outcome')).toHaveTextContent('Replied');
    await waitFor(() => expect(screen.getByTestId('console-input')).toHaveFocus());
  });

  it('Reject sends the decision; a server 409 on send is shown', async () => {
    const user = userEvent.setup();
    let sends = 0;
    const calls = mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') {
        sends += 1;
        if (sends === 2) return json({ detail: 'Approve or reject the pending tool call first' }, 409);
        return stream(
          sse('approval_required', { approval_id: 4, session_id: 12, tool_name: 'x', tool: 'add_label', server: null, arguments: {} }) +
            sse('done', { status: 'awaiting_approval', reply: '', error: null, approval_id: 4 })
        );
      }
      if (method === 'POST' && url.pathname === '/ai/v1/test-console/sessions/12/approvals/4') {
        return stream(sse('done', { status: 'replied', reply: 'I did not add the label.', error: null }));
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Label it{Enter}');
    const card = await screen.findByTestId('console-approval');
    expect(within(card).getByText('Fonex Omni')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('I did not add the label.');
    expect(within(card).getByText('Rejected')).toBeInTheDocument();
    expect(aiCalls(calls, 'POST', '/ai/v1/test-console/sessions/12/approvals/4')[0].body).toEqual({ decision: 'reject' });

    await user.type(screen.getByTestId('console-input'), 'Again{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(2));
    expect(screen.getAllByTestId('console-outcome')[1]).toHaveTextContent('Approve or reject the pending tool call first');
  });

  /** A turn that stops for approval 3 of session 12 (cancel_order on Demo Shop MCP). */
  const PAUSED =
    sse('approval_required', {
      approval_id: 3,
      session_id: 12,
      tool_name: 'x',
      tool: 'cancel_order',
      server: 'Demo Shop MCP',
      arguments: {},
    }) + sse('done', { status: 'awaiting_approval', reply: '', error: null, approval_id: 3 });
  const DECIDE = '/ai/v1/test-console/sessions/12/approvals/3';

  async function pause(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Cancel A-100{Enter}');
    return screen.findByTestId('console-approval');
  }

  it('a refused decision brings the buttons back; asking again renders the stored outcome', async () => {
    const user = userEvent.setup();
    let asks = 0;
    mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') return stream(PAUSED);
      if (method === 'POST' && url.pathname === DECIDE) {
        asks += 1;
        if (asks === 1) return json({ detail: 'Approval not found' }, 404);
        if (asks === 2) return stream(''); // cut before the first event
        if (asks === 3) return stream(sse('done', { status: 'failed', reply: '', error: 'No LLM provider is configured' }));
        return stream(sse('done', { status: 'replied', reply: 'Order A-100 is cancelled.', error: null }));
      }
      return undefined;
    });
    const card = await pause(user);

    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(1));
    expect(screen.getAllByTestId('console-outcome')[0]).toHaveTextContent('Approval not found');
    expect(within(card).getByText('Pending')).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(2));
    expect(screen.getAllByTestId('console-outcome')[1]).toHaveTextContent('The connection closed before the run finished.');
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeEnabled();

    // A failure the server answers before deciding (no provider): the call still waits.
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(3));
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeInTheDocument();

    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('Order A-100 is cancelled.');
    expect(within(card).getByText('Approved')).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('Stop during a decision brings the buttons back', async () => {
    const user = userEvent.setup();
    mockFetch(({ url, method, signal }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') return stream(PAUSED);
      if (method === 'POST' && url.pathname === DECIDE) return heldStream(signal);
      return undefined;
    });
    const card = await pause(user);
    await user.click(within(card).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByTestId('console-working')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('console-stop'));
    });
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(1));
    expect(screen.getAllByTestId('console-outcome')[0]).toHaveTextContent('Stopped');
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('the decision stream is aborted by New session and on leaving the page', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method, signal }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') return stream(PAUSED);
      if (method === 'POST' && url.pathname === DECIDE) return heldStream(signal, sse('run_started', { run_id: 9 }));
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return undefined;
    });
    const card = await pause(user);
    await user.click(within(card).getByRole('button', { name: 'Reject' }));
    await screen.findByTestId('console-working');
    await user.click(screen.getByTestId('console-new-conversation'));
    expect(aiCalls(calls, 'POST', DECIDE)[0].signal?.aborted).toBe(true);
    cleanup();

    const again = await pause(user);
    await user.click(within(again).getByRole('button', { name: 'Approve' }));
    await screen.findByTestId('console-working');
    cleanup();
    expect(aiCalls(calls, 'POST', DECIDE)[1].signal?.aborted).toBe(true);
  });

  it('renders a send_carousel reply as cards and a handover with its workgroup', async () => {
    const user = userEvent.setup();
    let turn = 0;
    mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') {
        turn += 1;
        if (turn === 1) {
          return stream(
            sse('done', {
              status: 'replied',
              reply: 'Here are two laptops.',
              error: null,
              payload: {
                type: 'carousel',
                cards: [
                  { title: 'Laptop A', subtitle: '10 EGP', image_url: 'https://img.example.com/a.png', url: 'https://shop.example.com/a' },
                  { title: 'Laptop B', subtitle: null, image_url: null, url: 'javascript:alert(1)' },
                  { title: 'Laptop C', subtitle: null, image_url: null, url: 'http://shop.example.com/c' },
                ],
              },
            })
          );
        }
        return stream(sse('done', { status: 'handover', reply: '', error: 'As sent', error_code: 'asked_for_person', error_values: {}, workgroup: 'Billing' }));
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Laptops?{Enter}');
    const carousel = await screen.findByTestId('console-carousel');
    const cards = within(carousel).getAllByRole('listitem');
    expect(cards).toHaveLength(3);
    expect(carousel).toHaveAttribute('tabindex', '0');
    expect(carousel).toHaveAttribute('aria-label', 'AI agent');
    // A decorative image (alt=""), loaded without sending the page as referrer.
    expect(cards[0].querySelector('img')).toHaveAttribute('referrerpolicy', 'no-referrer');
    // Only https links: javascript: and plain http are shown as text.
    expect(within(cards[2]).queryByRole('link')).toBeNull();
    expect(within(cards[0]).getByText('Laptop A')).toBeInTheDocument();
    expect(within(cards[0]).getByText('10 EGP')).toBeInTheDocument();
    expect(within(cards[0]).getByRole('link', { name: 'Laptop A' })).toHaveAttribute('href', 'https://shop.example.com/a');
    expect(within(cards[1]).queryByRole('link')).toBeNull();

    await user.type(screen.getByTestId('console-input'), 'A person please{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(2));
    const outcome = screen.getAllByTestId('console-outcome')[1];
    expect(outcome).toHaveTextContent('Handed over');
    expect(within(outcome).getByTestId('console-outcome-workgroup')).toHaveTextContent('Billing');
    expect(outcome).toHaveTextContent('The customer asked for a person');
  });
});
