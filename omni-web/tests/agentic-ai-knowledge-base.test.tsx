import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AiApiError, type AiAgent, type AiSource, type AiTask } from '@/app/aiApi';
import { i18n, setAppLocale } from '@/app/i18n';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { formatLastUpdated } from '@/modules/agentic-ai/format';
import { useTaskProgress } from '@/modules/agentic-ai/useTaskProgress';
import { sayServerError } from '@/modules/agentic-ai/sourceForm';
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

/** 8 Dec 2026, 17:37 in the test machine's own time zone. */
const DEC_8_1737 = new Date(2026, 11, 8, 17, 37).toISOString();

function source(overrides: Partial<AiSource> & Pick<AiSource, 'id' | 'name'>): AiSource {
  return {
    kind: 'file',
    description: '',
    structured: false,
    column_config: null,
    columns: null,
    top_k: 5,
    options: {},
    file_name: 'faq.pdf',
    file_size: 2 * 1024 * 1024,
    sync_status: 'synced',
    sync_error: null,
    synced_at: DEC_8_1737,
    next_sync_allowed_at: null,
    periodic_sync: false,
    next_sync_at: null,
    access_token_set: false,
    agent_desktop: false,
    item_count: 12,
    updated_at: DEC_8_1737,
    needs_resync: false,
    task: null,
    ...overrides,
  };
}

const PRODUCTS = source({
  id: 3,
  name: 'Demo Products',
  description: 'One row per product',
  structured: true,
  file_name: 'products.csv',
  columns: ['sku', 'name', 'price', 'notes'],
  column_config: {
    embedding_columns: ['name'],
    enum_columns: [{ column: 'sku', whitespace_mode: 'remove' }],
    range_columns: [{ column: 'price' }],
    skip_columns: ['notes'],
  },
  top_k: 3,
});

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
  return { kind: 'kb_sync', status: 'queued', progress: 0, error: null, ...overrides };
}

interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  form: FormData | null;
  signal: AbortSignal | null;
}

type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** A fetch mock that records every call (JSON bodies parsed, multipart kept); unknown requests get `{ ok: true }`. */
function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      form: init?.body instanceof FormData ? init.body : null,
      signal: init?.signal ?? null,
    };
    calls.push(call);
    return (await handler(call)) ?? json({ ok: true });
  });
  return calls;
}

const aiCalls = (calls: Call[], method: string, path: string): Call[] =>
  calls.filter((c) => c.method === method && c.url.pathname === path);

function csvFile(name = 'products.csv'): File {
  return new File(['sku,name,price,notes\nA1,Laptop,100,x\n'], name, { type: 'text/csv' });
}

beforeEach(() => {
  setAppLocale('en');
  seedAdmin();
});

afterEach(() => {
  // Unmount while fetch is still mocked: after-hooks run in reverse order, so the shared
  // cleanup in tests/setup.ts would otherwise run after the real fetch is back.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Phase 7 S3 — Knowledge Base list', () => {
  const SOURCES = [
    source({ id: 1, name: 'Store FAQ', description: 'Delivery and payment answers' }),
    PRODUCTS,
    source({ id: 4, name: 'Old Offers', sync_status: 'failed', sync_error: 'Bad file' }),
    source({ id: 5, name: 'Branch Codes', sync_status: 'syncing', synced_at: null }),
    source({ id: 6, name: 'Demo Shop', kind: 'shopify', structured: true, file_name: null }),
    source({ id: 7, name: 'Demo Magento', kind: 'magento', structured: true, file_name: null }),
    source({ id: 9, name: 'Stale Shop', kind: 'shopify', structured: true, needs_resync: true }),
    source({ id: 10, name: 'Broken Shop', kind: 'shopify', sync_status: 'failed', needs_resync: true }),
  ];

  it('renders source cards with status, type, Smart Search badge and last update, and searches', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/knowledge-bases') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        return json({ items: SOURCES.filter((s) => s.name.toLowerCase().includes(q)) });
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/knowledge-base']);
    const card = await screen.findByTestId('source-card-1', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Knowledge Base')).toBeInTheDocument();
    expect(within(card).getByText('Store FAQ')).toBeInTheDocument();
    expect(within(card).getByText('Delivery and payment answers')).toBeInTheDocument();
    expect(within(card).getByText('Synced')).toBeInTheDocument();
    expect(within(card).getByText('File')).toBeInTheDocument();
    expect(within(card).queryByText('Smart Search')).not.toBeInTheDocument();
    expect(within(card).getByText('Last updated at 08/12/2026 05:37 PM')).toBeInTheDocument();
    expect(within(screen.getByTestId('source-card-3')).getByText('Smart Search')).toBeInTheDocument();
    expect(within(screen.getByTestId('source-card-4')).getByText('Sync Failed')).toBeInTheDocument();
    // Never synced yet: "Requires Sync". The product has no "Syncing" status word.
    expect(within(screen.getByTestId('source-card-5')).getByText('Requires Sync')).toBeInTheDocument();
    expect(screen.queryByText('Syncing')).not.toBeInTheDocument();
    expect(screen.getByTestId('source-manage-3')).toHaveAttribute('href', '/agentic-ai/knowledge-base/3');
    // The type badge says the kind: File, Shopify or Magento.
    expect(within(screen.getByTestId('source-card-6')).getByText('Shopify')).toBeInTheDocument();
    expect(within(screen.getByTestId('source-card-6')).queryByText('File')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('source-card-7')).getByText('Magento')).toBeInTheDocument();
    // A changed setting or embedding model: "Requires Sync" (a failed sync still says "Sync Failed").
    expect(within(screen.getByTestId('source-card-9')).getByText('Requires Sync')).toBeInTheDocument();
    expect(within(screen.getByTestId('source-card-10')).getByText('Sync Failed')).toBeInTheDocument();

    const first = aiCalls(calls, 'GET', '/ai/v1/knowledge-bases')[0];
    expect(first.headers.get('Authorization')).toBe('Bearer jwt-p7');
    expect(first.headers.get('X-Omni-Workspace-Id')).toBe('100');

    await user.type(screen.getByTestId('sources-search'), 'branch');
    await waitFor(() => expect(screen.queryByTestId('source-card-1')).not.toBeInTheDocument());
    expect(screen.getByTestId('source-card-5')).toBeInTheDocument();
    expect(
      aiCalls(calls, 'GET', '/ai/v1/knowledge-bases').some((c) => c.url.searchParams.get('q') === 'branch')
    ).toBe(true);

    await user.clear(screen.getByTestId('sources-search'));
    await user.type(screen.getByTestId('sources-search'), 'nothing');
    expect(await screen.findByText('No options found.')).toBeInTheDocument();
  });

  it('re-reads the list every 2 s while a source syncs, until it is done', async () => {
    let reads = 0;
    mockFetch(({ url, signal }) => {
      if (url.pathname !== '/ai/v1/knowledge-bases') return undefined;
      reads += 1;
      const syncing = reads === 1;
      expect(signal).not.toBeNull();
      return json({
        items: [source({ id: 5, name: 'Branch Codes', sync_status: syncing ? 'syncing' : 'synced', synced_at: syncing ? null : DEC_8_1737 })],
      });
    });
    renderAppRouter(['/agentic-ai/knowledge-base']);
    const card = await screen.findByTestId('source-card-5', {}, LAZY);
    expect(within(card).getByText('Requires Sync')).toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByTestId('source-card-5')).getByText('Synced')).toBeInTheDocument(), POLL);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    });
    expect(reads).toBe(2);
  });

  it('shows the empty state and the New Source menu (File, Shopify, Magento)', async () => {
    const user = userEvent.setup();
    mockFetch(({ url }) => (url.pathname === '/ai/v1/knowledge-bases' ? json({ items: [] }) : undefined));
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base']);
    const empty = await screen.findByTestId('sources-empty', {}, LAZY);
    expect(within(empty).getByText('No sources yet')).toBeInTheDocument();

    const trigger = screen.getByTestId('btn-new-source');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await user.click(trigger);
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['File', 'Shopify', 'Magento', 'Website']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Shopify' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base/new/shopify'));
    await act(async () => {
      await router.navigate('/agentic-ai/knowledge-base');
    });
    await user.click(await screen.findByTestId('btn-new-source', {}, LAZY));
    await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'File' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base/new'));
  });

  it('deletes a source after a confirmation that names the agents using it', async () => {
    const user = userEvent.setup();
    let items = [...SOURCES];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'DELETE' && url.pathname === '/ai/v1/knowledge-bases/3') {
        items = items.filter((s) => s.id !== 3);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items });
      if (url.pathname === '/ai/v1/agents') {
        return json({ items: [agent({ id: 7, name: 'Sales Agent', source_ids: [3] })] });
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/knowledge-base']);
    await screen.findByTestId('source-card-3', {}, LAZY);
    await user.click(screen.getByTestId('source-menu-3'));
    await user.click(screen.getByTestId('source-menu-3-delete'));

    const dialog = await screen.findByTestId('source-delete-dialog');
    expect(within(dialog).getByText('Delete Source')).toBeInTheDocument();
    expect(within(dialog).getByText(/Are you sure you want to delete Demo Products\?/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "If there's any agents referencing this source, they will stop referencing it in their answers."
      )
    ).toBeInTheDocument();
    expect(await within(dialog).findByTestId('source-delete-dependents')).toHaveTextContent('Sales Agent');

    await user.click(screen.getByTestId('source-delete-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('source-card-3')).not.toBeInTheDocument());
    expect(aiCalls(calls, 'DELETE', '/ai/v1/knowledge-bases/3')).toHaveLength(1);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('Source deleted successfully');
  });

  it('renders RTL in Arabic', async () => {
    setAppLocale('ar');
    mockFetch(({ url }) => (url.pathname === '/ai/v1/knowledge-bases' ? json({ items: SOURCES }) : undefined));
    renderAppRouter(['/agentic-ai/knowledge-base']);
    const card = await screen.findByTestId('source-card-1', {}, LAZY);
    expect(document.documentElement.dir).toBe('rtl');
    expect(within(card).getByText('تمت المزامنة')).toBeInTheDocument();
  });
});

describe('Phase 7 S3 — New source', () => {
  it('document: checks name and file next to the fields, then posts multipart and follows the task', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/preview') {
        return json({ columns: ['sku'], rows: [{ sku: 'A1' }], row_count: 1 });
      }
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases') {
        return json({ ...source({ id: 9, name: 'Store FAQ' }), task: task({ id: 31, status: 'completed', progress: 100 }) }, 201);
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    expect(screen.getByText('New File Source')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('What content will this source contain?')).toBeInTheDocument();
    expect(screen.getByText('Click to upload or drag and drop')).toBeInTheDocument();
    expect(screen.getByText('PDF, DOCX, TXT, MD, CSV, XLSX, XLS')).toBeInTheDocument();
    expect(screen.getByTestId('source-file-input')).toHaveAttribute('accept', '.pdf,.docx,.txt,.md,.csv,.xlsx,.xls');

    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('source-name-error')).toHaveTextContent('Name is required');
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('Select a file to add as a source.');
    expect(screen.getByTestId('source-name')).toHaveFocus();
    expect(screen.getByTestId('source-name')).toHaveAttribute('aria-invalid', 'true');
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases')).toHaveLength(0);

    // The drop zone is a labelled group; the hidden input is out of the tab order.
    const group = screen.getByRole('group', { name: 'Select a file' });
    expect(within(group).getByTestId('source-file-input')).toHaveAttribute('tabindex', '-1');
    const browse = within(group).getByRole('button', { name: 'Browse files' });
    expect(browse).toHaveAttribute('aria-invalid', 'true');
    expect(browse.getAttribute('aria-describedby')).toBe(screen.getByTestId('source-file-error').id);

    // Too big, or a type the source does not take, is refused on pick.
    const zone = screen.getByTestId('source-file-dropzone');
    const big = new File(['x'], 'big.pdf');
    Object.defineProperty(big, 'size', { value: 21 * 1024 * 1024 });
    fireEvent.drop(zone, { dataTransfer: { files: [big] } });
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('The file is larger than 20 MB');
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'sheet.ods')] } });
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('The spreadsheet format is not supported.');
    fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'tool.exe')] } });
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('Supported files: PDF, DOCX, TXT, MD, CSV, XLSX, XLS');
    expect(screen.queryByTestId('source-file-selected')).not.toBeInTheDocument();

    // Two files dropped at once are refused.
    fireEvent.drop(zone, {
      dataTransfer: { files: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')] },
    });
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('Only one file allowed');

    await user.type(screen.getByTestId('source-name'), 'Store FAQ');
    await user.type(screen.getByTestId('source-description'), 'Delivery answers');
    // A table first (Smart Search), then replaced by a document: the column step goes away.
    await user.upload(screen.getByTestId('source-file-input'), csvFile());
    expect(await screen.findByTestId('column-roles')).toBeInTheDocument();
    await user.upload(screen.getByTestId('source-file-input'), new File(['# FAQ'], 'faq.md', { type: 'text/markdown' }));
    expect(screen.queryByTestId('column-roles')).not.toBeInTheDocument();
    expect(screen.getByTestId('source-file-selected')).toHaveTextContent('faq.md');
    expect(screen.queryByTestId('source-file-error')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('source-create'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'));
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/structured')).toHaveLength(0);
    const post = aiCalls(calls, 'POST', '/ai/v1/knowledge-bases')[0];
    expect(post.headers.get('Content-Type')).toBeNull();
    expect(post.headers.get('X-Omni-Workspace-Id')).toBe('100');
    expect(post.form?.get('name')).toBe('Store FAQ');
    expect(post.form?.get('description')).toBe('Delivery answers');
    expect((post.form?.get('file') as File).name).toBe('faq.md');
    const toasts = useUiStore.getState().toasts.map((t) => t.title);
    expect(toasts).toContain('Source created successfully');
    expect(toasts).toContain('Source is synced successfully.');
  });

  it('shows the server refusal of a document next to the file field', async () => {
    const user = userEvent.setup();
    mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases') {
        return json({ detail: 'The PDF has no text to read' }, 422);
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    await user.type(screen.getByTestId('source-name'), 'Scan');
    await user.upload(screen.getByTestId('source-file-input'), new File(['%PDF'], 'scan.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByTestId('source-create'));
    expect(await screen.findByTestId('source-file-error')).toHaveTextContent('The PDF has no text to read');
  });

  it('Smart Search: previews the table, checks a Search column, and sends the column roles', async () => {
    const user = userEvent.setup();
    let polls = 0;
    let structuredPosts = 0;
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/preview') {
        return json({
          columns: ['sku', 'name', 'price', 'notes'],
          rows: [
            { sku: 'A1', name: 'Laptop', price: '100', notes: 'x' },
            { sku: 'B2', name: 'Mouse', price: '5', notes: '' },
          ],
          row_count: 2,
        });
      }
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/structured') {
        structuredPosts += 1;
        if (structuredPosts === 1) return json({ detail: 'A column can have only one role' }, 422);
        return json({ ...PRODUCTS, id: 12, task: task({ id: 40, status: 'queued' }) }, 201);
      }
      if (url.pathname === '/ai/v1/tasks/40') {
        polls += 1;
        return json(task({ id: 40, status: 'completed', progress: 100 }));
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    expect(screen.getByText('New File Source')).toBeInTheDocument();
    await user.type(screen.getByTestId('source-name'), 'Demo Products');
    await user.upload(screen.getByTestId('source-file-input'), csvFile());

    const table = await screen.findByTestId('column-roles');
    expect(
      screen.getByRole('button', { name: 'If the spreadsheet has multiple tabs, only the first tab will be used.' })
    ).toBeInTheDocument();
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/preview')[0].form?.get('file')).toBeInstanceOf(File);
    expect(screen.getByText('Smart Search for "products.csv"')).toBeInTheDocument();
    const legend = screen.getByTestId('column-roles-legend');
    for (const role of ['Search', 'Match', 'Range', 'Readonly', 'Ignore']) {
      expect(within(legend).getByText(role)).toBeInTheDocument();
    }
    expect(within(legend).getByText('Use for text columns customers describe in natural language.')).toBeInTheDocument();
    expect(within(legend).getByText('e.g. Product Name, Description.')).toBeInTheDocument();
    expect(within(legend).getByText('e.g. Internal Notes, Legacy ID.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search columns…')).toBeInTheDocument();
    // Column names across the top (no "Role" / "Preview" headers), the role under each name,
    // then the preview rows; every column starts as Readonly.
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['sku', 'name', 'price', 'notes']);
    expect(table).toHaveTextContent('Laptop');
    expect(table).toHaveTextContent('Mouse');
    expect(within(table).getByTestId('column-cell-sku')).toContainElement(screen.getByTestId('column-role-sku'));
    expect(screen.getByTestId('column-role-sku')).toHaveValue('readonly');

    // Search columns filters the columns.
    await user.type(screen.getByTestId('column-search'), 'pri');
    expect(within(table).queryByTestId('column-cell-sku')).not.toBeInTheDocument();
    expect(within(table).getByTestId('column-cell-price')).toBeInTheDocument();
    await user.type(screen.getByTestId('column-search'), 'zzz');
    expect(screen.getByText('No matching columns')).toBeInTheDocument();
    await user.clear(screen.getByTestId('column-search'));

    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('column-roles-error')).toHaveTextContent(
      'At least one column should be marked as Search.'
    );
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/structured')).toHaveLength(0);

    await user.selectOptions(screen.getByTestId('column-role-name'), 'search');
    expect(screen.queryByTestId('column-roles-error')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('column-role-sku'), 'match');
    await user.selectOptions(screen.getByTestId('column-whitespace-sku'), 'remove');
    await user.selectOptions(screen.getByTestId('column-role-price'), 'range');
    expect(screen.queryByTestId('column-whitespace-price')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('column-role-notes'), 'ignore');
    await user.selectOptions(screen.getByTestId('source-top-k'), '3');

    // A 422 on the table endpoint after a good preview is about the roles.
    await user.click(screen.getByTestId('source-create'));
    expect(await screen.findByTestId('column-roles-error')).toHaveTextContent('A column can have only one role');
    expect(screen.queryByTestId('source-file-error')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('source-create'));
    const progress = within(await screen.findByTestId('source-task-progress')).getByRole('progressbar');
    expect(progress).toHaveAttribute('aria-valuenow', '0');
    expect(screen.queryByText(/Syncing/)).not.toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'), POLL);
    expect(polls).toBe(1);

    const post = aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/structured')[1];
    expect(post.form?.get('name')).toBe('Demo Products');
    expect(post.form?.get('top_k')).toBe('3');
    expect((post.form?.get('file') as File).name).toBe('products.csv');
    expect(JSON.parse(String(post.form?.get('column_config')))).toEqual({
      embedding_columns: ['name'],
      enum_columns: [{ column: 'sku', whitespace_mode: 'remove' }],
      range_columns: [{ column: 'price' }],
      skip_columns: ['notes'],
    });
  });

  it('Smart Search: a table the server cannot read is shown on the file field', async () => {
    const user = userEvent.setup();
    mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/preview') {
        return json(
          {
            detail:
              'This spreadsheet has no data rows. Add a header row and at least one row of data, then re-upload.',
          },
          422
        );
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    await user.upload(screen.getByTestId('source-file-input'), csvFile('empty.csv'));
    expect(await screen.findByTestId('source-file-error')).toHaveTextContent('This spreadsheet has no data rows.');
    expect(screen.queryByTestId('column-roles')).not.toBeInTheDocument();

    // Submitting keeps the preview's error on the file field.
    await user.type(screen.getByTestId('source-name'), 'Empty');
    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('source-file-error')).toHaveTextContent('This spreadsheet has no data rows.');
    expect(screen.getByRole('button', { name: 'Replace file' })).toHaveFocus();
  });

  it('an .xls file is a Smart Search table: it is previewed', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) =>
      method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/preview'
        ? json({ columns: ['sku'], rows: [{ sku: 'A1' }], row_count: 1 })
        : undefined
    );
    renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    await user.upload(
      screen.getByTestId('source-file-input'),
      new File(['x'], 'legacy.xls', { type: 'application/vnd.ms-excel' })
    );
    expect(await screen.findByTestId('column-roles')).toBeInTheDocument();
    expect((aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/preview')[0].form?.get('file') as File).name).toBe('legacy.xls');
  });

  it('maps the backend sentences through i18n, keeping the host of a redirect', () => {
    setAppLocale('ar');
    const say = (detail: string, status = 422) => sayServerError(i18n.t, new AiApiError(status, detail, { detail }), 'x');
    expect(say('The store redirects to shop2.example.com; use that address')).toBe(
      'المتجر يعيد التوجيه إلى shop2.example.com؛ استخدم هذا العنوان'
    );
    expect(say('The address could not be resolved')).toBe('تعذّر الوصول إلى هذا العنوان');
    expect(say('The request body is larger than 20 MB', 413)).toBe('حجم الطلب أكبر من 20 ميجابايت');
    expect(say('The spreadsheet format is not supported.')).toBe('تنسيق الجدول غير مدعوم.');
    expect(say('Something new')).toBe('Something new');
  });

  it('says a known server sentence in the UI language', async () => {
    const user = userEvent.setup();
    setAppLocale('ar');
    mockFetch(({ url, method }) =>
      method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/preview'
        ? json({ detail: 'The spreadsheet format is not supported.' }, 422)
        : undefined
    );
    renderAppRouter(['/agentic-ai/knowledge-base/new']);
    await screen.findByTestId('source-form', {}, LAZY);
    await user.upload(screen.getByTestId('source-file-input'), csvFile('odd.csv'));
    expect(await screen.findByTestId('source-file-error')).toHaveTextContent('تنسيق الجدول غير مدعوم.');
  });
});

describe('Phase 7 S3 — store sources', () => {
  it('New Shopify Source: reference fields, checks, and the JSON body', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/shopify') {
        return json({ ...source({ id: 20, name: 'Demo Shop', kind: 'shopify', structured: true }), task: task({ id: 70, status: 'completed', progress: 100 }) }, 201);
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/new/shopify']);
    const form = await screen.findByTestId('store-source-form', {}, LAZY);
    expect(screen.getByText('New Shopify Source')).toBeInTheDocument();
    expect(
      within(form).getByText(
        "This creates a Smart Search source from your store's products.json URL. Your catalog is indexed so agents can search products and include relevant details in answers."
      )
    ).toBeInTheDocument();
    for (const label of [
      'Shopify store URL',
      'Exclude out of stock products',
      'Append UTM tags to product links',
      'Use product type as a filter',
      'Use variant price as a filter',
      'Sync automatically',
      'Results per search (top k)',
    ]) {
      expect(within(form).getByText(label)).toBeInTheDocument();
    }
    for (const tip of [
      "Enter the full URL to the store's products.json feed.",
      'When enabled, product links include utm_source=fonex and utm_medium=chat for attribution.',
      'When enabled, agents can filter products by product type. Best for stores with 50 or fewer product types.',
      'When enabled, agents can filter products by minimum variant price. This enables the agent to filter by products that are below a specific price.',
      'Syncs this source from your store once a day automatically.',
    ]) {
      expect(within(form).getByRole('button', { name: tip })).toBeInTheDocument();
    }

    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('source-name-error')).toHaveTextContent('Name is required');
    expect(screen.getByTestId('store-url-error')).toHaveTextContent('URL is required');
    await user.type(screen.getByTestId('source-name'), 'Demo Shop');
    await user.type(screen.getByTestId('store-url'), 'https://shop.example.com/');
    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('store-url-error')).toHaveTextContent(
      'URL must be a direct link to /products.json (e.g. https://store.com/products.json)'
    );
    await user.type(screen.getByTestId('store-url'), 'products.json');
    await user.click(screen.getByTestId('store-append-utm'));
    await user.selectOptions(screen.getByTestId('source-top-k'), '3');
    await user.click(screen.getByTestId('source-create'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'));
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/shopify')[0].body).toEqual({
      name: 'Demo Shop',
      description: '',
      url: 'https://shop.example.com/products.json',
      exclude_out_of_stock: true,
      append_utm: true,
      product_type_filter: true,
      variant_price_filter: true,
      periodic_sync: true,
      agent_desktop: false,
      top_k: 3,
    });
  });

  it('New Magento source: URL, secret value, interval, and the JSON body', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/magento') {
        return json({ ...source({ id: 21, name: 'Demo Magento', kind: 'magento', structured: true }), task: task({ id: 71, status: 'completed', progress: 100 }) }, 201);
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/new/magento']);
    await screen.findByTestId('store-source-form', {}, LAZY);
    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('store-url-error')).toHaveTextContent('URL is required');
    expect(screen.queryByTestId('store-token-error')).not.toBeInTheDocument();
    await user.type(screen.getByTestId('source-name'), 'Demo Magento');
    await user.type(screen.getByTestId('store-url'), 'ftp://shop');
    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('store-url-error')).toHaveTextContent('Enter a valid http:// or https:// URL');
    await user.clear(screen.getByTestId('store-url'));
    await user.type(screen.getByTestId('store-url'), 'https://shop.example.com');
    expect(screen.getByTestId('store-token')).toHaveAttribute('type', 'password');
    await user.type(screen.getByTestId('store-token'), 'secret-token');
    await user.selectOptions(screen.getByTestId('store-interval'), '120');
    await user.click(screen.getByTestId('source-create'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'));
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/magento')[0].body).toEqual({
      name: 'Demo Magento',
      description: '',
      base_url: 'https://shop.example.com',
      access_token: 'secret-token',
      sync_interval_minutes: 120,
      exclude_out_of_stock: true,
      periodic_sync: true,
      agent_desktop: false,
      top_k: 5,
    });
  });

  it('New Magento source without token sends store_view and omits access_token', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/magento') {
        return json({ ...source({ id: 22, name: 'Public Store', kind: 'magento', structured: true }), task: task({ id: 72, status: 'completed', progress: 100 }) }, 201);
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/new/magento']);
    await screen.findByTestId('store-source-form', {}, LAZY);
    await user.type(screen.getByTestId('source-name'), 'Public Store');
    await user.type(screen.getByTestId('store-url'), 'https://public.example.com');
    await user.type(screen.getByTestId('store-view'), 'bad/view');
    await user.click(screen.getByTestId('source-create'));
    expect(screen.getByTestId('store-view-error')).toHaveTextContent('Use only letters, numbers, hyphens, and underscores');
    await user.clear(screen.getByTestId('store-view'));
    await user.type(screen.getByTestId('store-view'), 'ar');
    await user.click(screen.getByTestId('source-create'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'));
    expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/magento')[0].body).toEqual({
      name: 'Public Store',
      description: '',
      base_url: 'https://public.example.com',
      store_view: 'ar',
      sync_interval_minutes: 60,
      exclude_out_of_stock: true,
      periodic_sync: true,
      agent_desktop: false,
      top_k: 5,
    });
  });
});

describe('Phase 7 S3 — task polling', () => {
  it('polls every 2 s while the task runs, stops when it completes, and calls back once', async () => {
    vi.useFakeTimers();
    const answers = [task({ id: 5, status: 'progress', progress: 40 }), task({ id: 5, status: 'completed', progress: 100 })];
    const calls = mockFetch(({ url }) => (url.pathname === '/ai/v1/tasks/5' ? json(answers.shift()) : undefined));
    const settled = vi.fn();
    const { result } = renderHook(() => useTaskProgress(settled));

    act(() => result.current.follow(task({ id: 5 })));
    expect(calls).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls).toHaveLength(1);
    expect(result.current.task?.progress).toBe(40);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(result.current.task?.status).toBe('completed');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(calls).toHaveLength(2);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
  });

  it('stops polling when the view unmounts', async () => {
    vi.useFakeTimers();
    const calls = mockFetch(() => json(task({ id: 6, status: 'progress', progress: 10 })));
    const { result, unmount } = renderHook(() => useTaskProgress(() => undefined));
    act(() => result.current.follow(task({ id: 6 })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(calls).toHaveLength(1);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(calls).toHaveLength(1);
  });

  it('stops on a 404 and settles as failed', async () => {
    vi.useFakeTimers();
    const calls = mockFetch(() => json({ detail: 'Task not found' }, 404));
    const settled = vi.fn();
    const { result } = renderHook(() => useTaskProgress(settled));
    act(() => result.current.follow(task({ id: 7 })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(calls).toHaveLength(1);
    expect(result.current.task?.status).toBe('failed');
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('gives up after 5 failed reads in a row', async () => {
    vi.useFakeTimers();
    const calls = mockFetch(() => json({ detail: 'down' }, 503));
    const settled = vi.fn();
    const { result } = renderHook(() => useTaskProgress(settled));
    act(() => result.current.follow(task({ id: 8 })));
    for (let tick = 0; tick < 8; tick += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }
    expect(calls).toHaveLength(5);
    expect(result.current.task?.status).toBe('failed');
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it('formats the card date as dd/mm/yyyy hh:mm AM', () => {
    expect(formatLastUpdated(new Date(2026, 10, 30, 0, 24).toISOString(), 'en')).toBe('30/11/2026 12:24 AM');
    expect(formatLastUpdated(null, 'en')).toBe('');
    expect(getHelpKeyForPath('/agentic-ai/knowledge-base/3')).toBe('help.knowledgeBase');
  });
});

describe('Phase 7 S3 — Manage source', () => {
  function manageFetch(current: AiSource, extra: Handler = () => undefined): Call[] {
    let saved = current;
    return mockFetch(async (call) => {
      const handled = await extra(call);
      if (handled) return handled;
      const { url, method, body } = call;
      if (url.pathname === `/ai/v1/knowledge-bases/${current.id}`) {
        if (method === 'PUT') saved = { ...saved, ...(body as object) };
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return json(saved);
      }
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
      if (url.pathname === '/ai/v1/agents') return json({ items: [] });
      return undefined;
    });
  }

  it('matches the reference page: header badges, Source Main Details with Agent Desktop and top k, column roles', async () => {
    const user = userEvent.setup();
    const calls = manageFetch(PRODUCTS);
    renderAppRouter(['/agentic-ai/knowledge-base/3']);
    await screen.findByTestId('source-manage-view', {}, LAZY);

    const header = screen.getByTestId('omni-breadcrumb-card');
    expect(within(header).getByText('Demo Products')).toBeInTheDocument();
    expect(within(header).getByText('Synced')).toBeInTheDocument();
    expect(within(header).getByText('File')).toBeInTheDocument();
    expect(within(header).getByText('Smart Search')).toBeInTheDocument();
    expect(within(header).getByTestId('source-sync-now')).toHaveTextContent('Sync Now');
    expect(within(header).getByTestId('source-actions')).toHaveTextContent('Actions');

    // The invented details card is gone.
    expect(screen.queryByText('Source settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Items')).not.toBeInTheDocument();
    expect(screen.queryByText(/Last synced at/)).not.toBeInTheDocument();

    const details = screen.getByTestId('source-details-form');
    expect(within(details).getByText('Source Main Details')).toBeInTheDocument();
    expect(within(details).getByText('Description (optional)')).toBeInTheDocument();
    expect(within(details).getByTestId('source-top-k')).toHaveValue('3');
    // Agent Desktop is the label alone: no (i).
    const desktop = within(details).getByTestId('source-agent-desktop');
    expect(desktop.closest('div')?.querySelector('[role="tooltip"], button[aria-label]:not([role="switch"])')).toBeNull();

    const columns = screen.getByTestId('source-columns');
    expect(within(columns).getByText('Smart Search for "products.csv"')).toBeInTheDocument();
    expect(within(columns).getByText('Column roles configured for this source.')).toBeInTheDocument();
    expect(
      within(columns).getByText(
        'Column setup is fixed when you create a source. To change it, replace the file with one that has the same columns, or delete this source and create a new one.'
      )
    ).toBeInTheDocument();
    expect(within(columns).getByText('Use for numbers or dates where users ask for amounts, or time ranges.')).toBeInTheDocument();
    expect(within(columns).getByText('e.g. Price, Quantity, Available From.')).toBeInTheDocument();
    expect(within(columns).getByPlaceholderText('Search columns…')).toBeInTheDocument();
    const table = screen.getByTestId('column-roles');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['sku', 'name', 'price', 'notes']);
    expect(within(table).queryByRole('columnheader', { name: 'Role' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Preview' })).toBeNull();
    expect(within(screen.getByTestId('column-cell-name')).getByText('Search')).toBeInTheDocument();
    expect(within(screen.getByTestId('column-cell-sku')).getByText('Match')).toBeInTheDocument();
    expect(within(screen.getByTestId('column-cell-price')).getByText('Range')).toBeInTheDocument();
    expect(within(screen.getByTestId('column-cell-notes')).getByText('Ignore')).toBeInTheDocument();
    expect(screen.queryByTestId('column-role-sku')).not.toBeInTheDocument();

    expect(screen.getByTestId('source-update')).toBeDisabled();
    await user.clear(screen.getByTestId('source-name'));
    await user.click(screen.getByTestId('source-update'));
    expect(screen.getByTestId('source-name-error')).toHaveTextContent('Name is required');
    await user.type(screen.getByTestId('source-name'), 'Demo Catalog');
    await user.click(screen.getByTestId('source-update'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('Source updated successfully')
    );
    expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/3')[0].body).toEqual({
      name: 'Demo Catalog',
      description: 'One row per product',
      agent_desktop: false,
      top_k: 3,
    });
    expect(screen.getByTestId('source-update')).toBeDisabled();

    // Agent Desktop and Results per search are saved with Update.
    await user.click(screen.getByTestId('source-agent-desktop'));
    await user.selectOptions(screen.getByTestId('source-top-k'), '5');
    expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/3')).toHaveLength(1);
    await user.click(screen.getByTestId('source-update'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/3')).toHaveLength(2));
    expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/3')[1].body).toEqual({
      name: 'Demo Catalog',
      description: 'One row per product',
      agent_desktop: true,
      top_k: 5,
    });
    await waitFor(() => expect(screen.getByTestId('source-update')).toBeDisabled());
    expect(screen.getByTestId('source-agent-desktop')).toHaveAttribute('aria-checked', 'true');
  });

  it('a document source has no Results per search and sends no top_k', async () => {
    const user = userEvent.setup();
    const calls = manageFetch(source({ id: 8, name: 'Store FAQ' }));
    renderAppRouter(['/agentic-ai/knowledge-base/8']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(screen.queryByTestId('source-top-k')).not.toBeInTheDocument();
    expect(screen.queryByTestId('source-columns')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('source-agent-desktop'));
    await user.click(screen.getByTestId('source-update'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/8')).toHaveLength(1));
    expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/8')[0].body).toEqual({
      name: 'Store FAQ',
      description: '',
      agent_desktop: true,
    });
  });

  it('keeps Sync Now disabled during the 10-minute cool-down', async () => {
    manageFetch({ ...PRODUCTS, next_sync_allowed_at: new Date(Date.now() + 5 * 60_000).toISOString() });
    renderAppRouter(['/agentic-ai/knowledge-base/3']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(screen.getByTestId('source-sync-now')).toBeDisabled();
    expect(screen.getByTestId('source-cooldown')).toHaveTextContent(
      'Wait 10 minutes after the last sync before you sync again.'
    );
    expect(screen.getByTestId('source-cooldown')).toHaveTextContent(/0[45]:\d\d/);
  });

  it('a 429 on Sync Now starts the cool-down from Retry-After', async () => {
    const user = userEvent.setup();
    const calls = manageFetch(PRODUCTS, ({ url, method }) =>
      method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/3/sync'
        ? json({ detail: 'Wait 10 minutes after the last sync before you sync again.' }, 429, { 'Retry-After': '120' })
        : undefined
    );
    renderAppRouter(['/agentic-ai/knowledge-base/3']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(screen.queryByTestId('source-cooldown')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('source-sync-now'));
    const dialog = await screen.findByTestId('source-sync-dialog');
    expect(within(dialog).getByText('Replace file', { selector: 'h2' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('Select a new file to replace the current source. The source will re-sync after replacing.')
    ).toBeInTheDocument();
    expect(within(dialog).getByText('This is a Smart Search source. Select a file with the same columns.')).toBeInTheDocument();
    expect(screen.getByTestId('source-sync-dialog-confirm')).toBeDisabled();
    await user.upload(within(dialog).getByTestId('sync-file-input'), csvFile('products-2.csv'));
    await user.click(screen.getByTestId('source-sync-dialog-confirm'));

    expect(await screen.findByTestId('source-cooldown')).toHaveTextContent(
      'Wait 10 minutes after the last sync before you sync again.'
    );
    expect(screen.getByTestId('source-cooldown')).toHaveTextContent(/0[12]:\d\d/);
    expect(screen.getByTestId('source-sync-now')).toBeDisabled();
    expect(screen.queryByTestId('source-sync-dialog')).not.toBeInTheDocument();
    expect((aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/3/sync')[0].form?.get('file') as File).name).toBe(
      'products-2.csv'
    );
  });

  it('a new source id remounts the page: no cool-down carried over', async () => {
    const user = userEvent.setup();
    const other = source({ id: 8, name: 'Store FAQ' });
    mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/3/sync') {
        return json({ detail: 'Wait 10 minutes after the last sync before you sync again.' }, 429, { 'Retry-After': '120' });
      }
      if (url.pathname === '/ai/v1/knowledge-bases/3') return json(PRODUCTS);
      if (url.pathname === '/ai/v1/knowledge-bases/8') return json(other);
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/3']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    await user.click(screen.getByTestId('source-sync-now'));
    await user.upload(within(await screen.findByTestId('source-sync-dialog')).getByTestId('sync-file-input'), csvFile());
    await user.click(screen.getByTestId('source-sync-dialog-confirm'));
    expect(await screen.findByTestId('source-cooldown')).toBeInTheDocument();
    await act(async () => {
      await router.navigate('/agentic-ai/knowledge-base/8');
    });
    await waitFor(() => expect(screen.getByTestId('source-name')).toHaveValue('Store FAQ'));
    expect(screen.queryByTestId('source-cooldown')).not.toBeInTheDocument();
    expect(screen.getByTestId('source-sync-now')).toBeEnabled();
  });

  it('keeps Cancel disabled while the new file uploads, and says known server sentences in Arabic', async () => {
    const user = userEvent.setup();
    setAppLocale('ar');
    let release: (() => void) | null = null;
    manageFetch(source({ id: 8, name: 'Store FAQ' }), ({ url, method }) =>
      method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/8/sync'
        ? new Promise<Response>((resolve) => {
            release = () => resolve(json({ detail: 'This source is already syncing' }, 409));
          })
        : undefined
    );
    renderAppRouter(['/agentic-ai/knowledge-base/8']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    await user.click(screen.getByTestId('source-sync-now'));
    const dialog = await screen.findByTestId('source-sync-dialog');
    await user.upload(within(dialog).getByTestId('sync-file-input'), new File(['# new'], 'faq-2.md'));
    await user.click(screen.getByTestId('source-sync-dialog-confirm'));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'إلغاء' })).toBeDisabled());
    await act(async () => release?.());
    expect(await within(dialog).findByTestId('sync-file-error')).toHaveTextContent('هذا المصدر قيد المزامنة بالفعل');
    expect(within(dialog).getByRole('button', { name: 'إلغاء' })).toBeEnabled();
  });

  it('follows a sync started elsewhere: re-reads the source every 2 s, Sync Now disabled meanwhile', async () => {
    let reads = 0;
    const calls = mockFetch(({ url }) => {
      if (url.pathname !== '/ai/v1/knowledge-bases/8') return undefined;
      reads += 1;
      return json(
        reads === 1
          ? source({ id: 8, name: 'Store FAQ', sync_status: 'syncing', synced_at: null })
          : source({ id: 8, name: 'Store FAQ' })
      );
    });
    const { unmount } = renderAppRouter(['/agentic-ai/knowledge-base/8']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    const header = screen.getByTestId('omni-breadcrumb-card');
    // Never synced and syncing: "Requires Sync", never "Synced".
    expect(within(header).getByText('Requires Sync')).toBeInTheDocument();
    expect(screen.getByTestId('source-sync-now')).toBeDisabled();
    await waitFor(() => expect(within(header).getByText('Synced')).toBeInTheDocument(), POLL);
    expect(screen.getByTestId('source-sync-now')).toBeEnabled();
    const sourceReads = aiCalls(calls, 'GET', '/ai/v1/knowledge-bases/8');
    expect(sourceReads).toHaveLength(2);
    expect(sourceReads.every((c) => c.signal !== null)).toBe(true);
    unmount();
    expect(sourceReads.every((c) => c.signal?.aborted)).toBe(true);
  });

  it('follows the running task the source reports', async () => {
    let polls = 0;
    mockFetch(({ url }) => {
      if (url.pathname === '/ai/v1/knowledge-bases/8') {
        return json(
          polls === 0
            ? source({ id: 8, name: 'Store FAQ', sync_status: 'syncing', task: task({ id: 60, status: 'progress', progress: 30 }) })
            : source({ id: 8, name: 'Store FAQ' })
        );
      }
      if (url.pathname === '/ai/v1/tasks/60') {
        polls += 1;
        return json(task({ id: 60, status: 'completed', progress: 100 }));
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/knowledge-base/8']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(within(screen.getByTestId('source-task-progress')).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30');
    await waitFor(
      () => expect(screen.getByTestId('source-announcer')).toHaveTextContent('Source is synced successfully.'),
      POLL
    );
    expect(polls).toBe(1);
  });

  it('Sync Now uploads the new file, shows the progress bar while it runs, then announces the result', async () => {
    const user = userEvent.setup();
    manageFetch(source({ id: 8, name: 'Store FAQ' }), ({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/8/sync') {
        return json(task({ id: 50, status: 'progress', progress: 40 }), 202);
      }
      if (url.pathname === '/ai/v1/tasks/50') return json(task({ id: 50, status: 'completed', progress: 100 }));
      return undefined;
    });
    renderAppRouter(['/agentic-ai/knowledge-base/8']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(screen.queryByText(/Smart Search for/)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('source-sync-now'));
    const dialog = await screen.findByTestId('source-sync-dialog');
    expect(
      within(dialog).getByText('Select a new file to replace the current source. The source will re-sync after replacing.')
    ).toBeInTheDocument();
    expect(within(dialog).queryByText('This is a Smart Search source. Select a file with the same columns.')).toBeNull();
    await user.upload(within(dialog).getByTestId('sync-file-input'), new File(['# new'], 'faq-2.md'));
    await user.click(screen.getByTestId('source-sync-dialog-confirm'));

    const bar = within(await screen.findByTestId('source-task-progress')).getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '40');
    expect(screen.getByTestId('source-sync-now')).toBeDisabled();
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('File replaced successfully');
    // The last good content stays searchable while it re-syncs: still "Synced".
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Synced')).toBeInTheDocument();

    await waitFor(
      () => expect(screen.getByTestId('source-announcer')).toHaveTextContent('Source is synced successfully.'),
      POLL
    );
    expect(screen.getByTestId('source-announcer')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByTestId('source-task-progress')).not.toBeInTheDocument();
  });

  it('shows a failed sync with its error, and deletes the source from Actions', async () => {
    const user = userEvent.setup();
    const calls = manageFetch(
      source({ id: 4, name: 'Old Offers', sync_status: 'failed', sync_error: 'Bad file' }),
      ({ url, method }) =>
        method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/4/sync'
          ? json(task({ id: 51, status: 'failed', error: 'Still bad' }), 202)
          : undefined
    );
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/4']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Sync Failed')).toBeInTheDocument();
    expect(screen.getByTestId('source-sync-error')).toHaveTextContent('Bad file');

    await user.click(screen.getByTestId('source-sync-now'));
    await user.upload(within(await screen.findByTestId('source-sync-dialog')).getByTestId('sync-file-input'), new File(['x'], 'offers.pdf'));
    await user.click(screen.getByTestId('source-sync-dialog-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('source-announcer')).toHaveTextContent(
        'Something went wrong while syncing. Please try again.'
      )
    );

    await user.click(screen.getByTestId('source-actions'));
    await user.click(screen.getByTestId('source-actions-delete'));
    await user.click(await screen.findByTestId('source-delete-dialog-confirm'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/knowledge-base'));
    expect(aiCalls(calls, 'DELETE', '/ai/v1/knowledge-bases/4')).toHaveLength(1);
  });

  it('shows not-found for an unknown or invalid id', async () => {
    mockFetch(({ url }) =>
      url.pathname === '/ai/v1/knowledge-bases/77' ? json({ detail: 'Source not found' }, 404) : undefined
    );
    const { router } = renderAppRouter(['/agentic-ai/knowledge-base/77']);
    const card = await screen.findByTestId('source-not-found', {}, LAZY);
    expect(card).toHaveTextContent("We‘re sorry, The page you're looking for couldn't be found.");
    expect(within(card).getByRole('link', { name: 'Go back to Home' })).toHaveAttribute('href', '/home');
    await act(async () => {
      await router.navigate('/agentic-ai/knowledge-base/abc');
    });
    expect(await screen.findByTestId('source-not-found', {}, LAZY)).toBeInTheDocument();
  });
});

describe('Phase 7 S3 — Manage store sources', () => {
  const SHOP = source({
    id: 20,
    name: 'Demo Shop',
    kind: 'shopify',
    structured: true,
    file_name: null,
    columns: ['title'],
    column_config: { embedding_columns: ['title'], enum_columns: [], range_columns: [], skip_columns: [] },
    periodic_sync: true,
    options: {
      url: 'https://shop.example.com/products.json',
      exclude_out_of_stock: true,
      append_utm: false,
      product_type_filter: true,
      variant_price_filter: true,
    },
  });

  it('Shopify: kind badge, Sync Now without a file or dialog, Source settings saved with Update', async () => {
    const user = userEvent.setup();
    let saved = SHOP;
    const calls = mockFetch(({ url, method, body }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/knowledge-bases/20/sync') {
        return json(task({ id: 80, status: 'completed', progress: 100 }), 202);
      }
      if (url.pathname === '/ai/v1/knowledge-bases/20') {
        if (method === 'PUT') saved = { ...saved, ...(body as object) };
        return json(saved);
      }
      return undefined;
    });
    renderAppRouter(['/agentic-ai/knowledge-base/20']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    const header = screen.getByTestId('omni-breadcrumb-card');
    expect(within(header).getByText('Shopify')).toBeInTheDocument();
    expect(within(header).queryByText('File')).not.toBeInTheDocument();

    const columns = screen.getByTestId('source-columns');
    expect(within(columns).getByRole('heading', { name: 'Smart Search' })).toBeInTheDocument();
    expect(within(columns).getByText('Column roles configured for this source.')).toBeInTheDocument();
    expect(within(columns).getByTestId('column-roles-legend')).toBeInTheDocument();
    expect(within(columns).getByTestId('column-cell-title')).toHaveTextContent('Search');
    expect(within(columns).queryByRole('note')).toBeNull();
    expect(within(columns).queryByText(/replace the file/)).toBeNull();

    const settings = screen.getByTestId('store-settings');
    expect(within(settings).getByText('Source settings')).toBeInTheDocument();
    expect(
      within(settings).getByText('Configure how your catalog is indexed and how product links are tagged.')
    ).toBeInTheDocument();
    expect(screen.getByTestId('store-url')).toHaveValue('https://shop.example.com/products.json');
    expect(screen.getByTestId('store-exclude-out-of-stock')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('store-periodic-sync')).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByTestId('store-exclude-out-of-stock'));
    await user.click(screen.getByTestId('store-append-utm'));
    await user.click(screen.getByTestId('source-update'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/20')).toHaveLength(1));
    expect(aiCalls(calls, 'PUT', '/ai/v1/knowledge-bases/20')[0].body).toEqual({
      name: 'Demo Shop',
      description: '',
      agent_desktop: false,
      top_k: 5,
      periodic_sync: true,
      url: 'https://shop.example.com/products.json',
      exclude_out_of_stock: false,
      append_utm: true,
      product_type_filter: true,
      variant_price_filter: true,
    });

    await user.click(screen.getByTestId('source-sync-now'));
    expect(screen.queryByTestId('source-sync-dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/20/sync')).toHaveLength(1));
    const sync = aiCalls(calls, 'POST', '/ai/v1/knowledge-bases/20/sync')[0];
    expect(sync.form).toBeNull();
    expect(sync.body).toBeUndefined();
    await waitFor(() =>
      expect(screen.getByTestId('source-announcer')).toHaveTextContent('Source is synced successfully.')
    );
  });

  it('Magento: the saved token is never shown; a blank token is not sent', async () => {
    const user = userEvent.setup();
    const shop = source({
      id: 21,
      name: 'Demo Magento',
      kind: 'magento',
      structured: true,
      file_name: null,
      periodic_sync: true,
      access_token_set: true,
      options: { base_url: 'https://shop.example.com', sync_interval_minutes: 60, exclude_out_of_stock: true },
    });
    const calls = mockFetch(({ url }) => (url.pathname === '/ai/v1/knowledge-bases/21' ? json(shop) : undefined));
    renderAppRouter(['/agentic-ai/knowledge-base/21']);
    await screen.findByTestId('source-manage-view', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Magento')).toBeInTheDocument();
    expect(screen.getByTestId('store-token')).toHaveValue('');
    expect(screen.getByTestId('store-token')).toHaveAttribute('placeholder', 'Saved — leave blank to keep');
    await user.selectOptions(screen.getByTestId('store-interval'), '30');
    await user.click(screen.getByTestId('source-update'));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      name: 'Demo Magento',
      description: '',
      agent_desktop: false,
      top_k: 5,
      periodic_sync: true,
      base_url: 'https://shop.example.com',
      sync_interval_minutes: 30,
      exclude_out_of_stock: true,
    });
  });
});

describe('Phase 7 S3 — Agent form Sources', () => {
  it('adds a source to the agent and sends source_ids', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [PRODUCTS] });
      if (method === 'GET' && url.pathname === '/ai/v1/agents') return json({ items: [] });
      if (method === 'POST' && url.pathname === '/ai/v1/agents') {
        return json(agent({ id: 5, name: 'Billing Agent', source_ids: [3] }), 201);
      }
      if (url.pathname === '/ai/v1/agents/5') return json(agent({ id: 5, name: 'Billing Agent', source_ids: [3] }));
      if (url.pathname === '/ai/v1/agents/5/team') return json({ nodes: [], edges: [] });
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/agents/new']);
    await screen.findByTestId('agent-form', {}, LAZY);
    const section = screen.getByTestId('agent-sources');
    expect(within(section).getByText('Sources')).toBeInTheDocument();
    expect(within(section).getByText('No sources. The agent answers from its soul only.')).toBeInTheDocument();

    await user.type(screen.getByTestId('agent-name'), 'Billing Agent');
    await user.type(screen.getByTestId('agent-soul'), 'You answer billing questions.');
    await user.click(screen.getByTestId('agent-sources-add'));
    await user.click(screen.getByTestId('agent-sources-add-option-3'));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Remove Demo Products' })).toBeInTheDocument();

    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/agents/5'));
    expect(aiCalls(calls, 'POST', '/ai/v1/agents')[0].body).toMatchObject({ source_ids: [3] });
  });

  it('says a refused source next to the Sources field', async () => {
    const user = userEvent.setup();
    const saved = agent({ id: 1, name: 'Support Agent', source_ids: [3] });
    mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [PRODUCTS] });
      if (url.pathname === '/ai/v1/agents') return json({ items: [saved] });
      if (url.pathname === '/ai/v1/agents/1/team') return json({ nodes: [], edges: [] });
      if (method === 'PUT' && url.pathname === '/ai/v1/agents/1') return json({ detail: 'Unknown source ids: [3]' }, 422);
      if (url.pathname === '/ai/v1/agents/1') return json(saved);
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    expect(within(screen.getByTestId('agent-sources')).getByText('Demo Products')).toBeInTheDocument();
    await user.type(screen.getByTestId('agent-name'), ' 2');
    await user.click(screen.getByTestId('agent-save'));
    expect(await screen.findByTestId('agent-sources-error')).toHaveTextContent(
      'Some selected sources no longer exist. Remove them and try again.'
    );
  });
});
