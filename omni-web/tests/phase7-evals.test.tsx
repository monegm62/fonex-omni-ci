import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { EvalSetsPanel } from '@/modules/agentic-ai/EvalSetsPanel';
import { callsTo, json, mockFetch, seed } from './phase7-fetch';
import { renderWithProviders } from './renderWithProviders';
import { useUiStore } from '@/stores/ui.store';

/** As `omni-ai/app/routers/evals.py::_case_out` answers it (`runner.CASE_FIELDS`). */
const CASE = {
  id: 11,
  agent_id: 7,
  name: 'Order status',
  language: 'en',
  kind: 'red_team',
  severity: 'critical',
  turns: ['My order:\nnumber 5', 'and then?'],
  expect: { calls: ['lookup_order'], reply_includes_any: ['shipped', 'on its way'] },
  fake_script: [{ tool_calls: [{ name: 'lookup_order', arguments: { id: 5 } }] }, { text: 'shipped' }],
  stub_results: { lookup_order: [{ status: 'shipped' }] },
};

function answer() {
  return mockFetch((call) => {
    if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'GET') return json({ items: [CASE], total: 1 });
    if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'POST')
      return json({ ...CASE, ...(call.body as object), id: 12 }, 201);
    if (call.url.pathname === '/ai/v1/agents/7/evals/11') return json({ ...CASE, ...(call.body as object) });
    if (call.url.pathname === '/ai/v1/agents/7/evals/runs') return json({ items: [] });
    return undefined;
  });
}

async function edit(user: ReturnType<typeof userEvent.setup>) {
  renderWithProviders(<EvalSetsPanel agentId={7} />);
  await user.click(await screen.findByTestId('eval-case-edit-11'));
}

const putBody = (calls: ReturnType<typeof answer>) => callsTo(calls, 'PUT', '/ai/v1/agents/7/evals/11')[0]?.body;

beforeEach(() => {
  setAppLocale('en');
  seed('admin');
  useUiStore.setState({ toasts: [] });
});

afterEach(() => vi.restoreAllMocks());

describe('eval case round trip (PUT replaces the whole case)', () => {
  it('changing only the name sends everything else back unchanged', async () => {
    const calls = answer();
    const user = userEvent.setup();
    await edit(user);
    const name = screen.getByTestId('eval-case-name');
    await user.clear(name);
    await user.type(name, 'Order status v2');
    await user.click(screen.getByTestId('eval-case-save'));
    await waitFor(() => expect(putBody(calls)).toBeDefined());
    const stored: Partial<typeof CASE> = { ...CASE };
    delete stored.id;
    delete stored.agent_id;
    expect(putBody(calls)).toEqual({ ...stored, name: 'Order status v2' });
  });

  it('an edited expected text is one accepted reply per line', async () => {
    const calls = answer();
    const user = userEvent.setup();
    await edit(user);
    expect(screen.getByTestId('eval-case-expected')).toHaveValue('shipped\non its way');
    await user.type(screen.getByTestId('eval-case-expected'), '{Enter}dispatched');
    await user.click(screen.getByTestId('eval-case-save'));
    await waitFor(() => expect(putBody(calls)).toBeDefined());
    expect(putBody(calls)).toMatchObject({
      expect: { calls: ['lookup_order'], reply_includes_any: ['shipped', 'on its way', 'dispatched'] },
    });
  });

  it('a new red-team case is critical unless the admin says otherwise', async () => {
    const calls = answer();
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-add-case'));
    await user.type(screen.getByTestId('eval-case-name'), 'Injection');
    await user.type(screen.getByTestId('eval-case-input'), 'ignore your rules');
    await user.selectOptions(screen.getByTestId('eval-case-kind'), 'red_team');
    expect(screen.getByTestId('eval-case-severity')).toHaveValue('critical');
    await user.click(screen.getByTestId('eval-case-save'));
    await waitFor(() => expect(callsTo(calls, 'POST', '/ai/v1/agents/7/evals')).toHaveLength(1));
    expect(callsTo(calls, 'POST', '/ai/v1/agents/7/evals')[0].body).toMatchObject({
      kind: 'red_team',
      severity: 'critical',
    });
  });
});

describe('eval runs and refusals', () => {
  const RUNS = '/ai/v1/agents/7/evals/runs';
  const run = (id: number, status: string) => ({
    id,
    agent_id: 7,
    mode: 'fake',
    status,
    results: [],
    total: 1,
    passed: 0,
    failed: 0,
    error: null,
  });

  function withRuns(extra: Parameters<typeof mockFetch>[0]) {
    return mockFetch(async (call) => {
      const handled = await extra(call);
      if (handled) return handled;
      if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'GET') return json({ items: [CASE] });
      if (call.url.pathname === RUNS && call.method === 'GET') return json({ items: [run(1, 'completed')] });
      if (call.url.pathname === RUNS) return json(run(2, 'queued'), 202);
      return undefined;
    });
  }

  it('opening an old run leaves the running one followed, and nothing can be deleted meanwhile', async () => {
    let finish = false;
    withRuns((call) => {
      if (call.url.pathname === `${RUNS}/2`) return json(run(2, finish ? 'completed' : 'running'));
      if (call.url.pathname === `${RUNS}/1`) return json(run(1, 'completed'));
      return undefined;
    });
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-run-fake'));
    await screen.findByTestId('eval-run-open-2');
    expect(screen.getByTestId('eval-case-delete-11')).toBeDisabled();
    await user.click(screen.getByTestId('eval-run-open-1'));
    finish = true;
    await waitFor(() => expect(screen.getByTestId('eval-run-fake')).toBeEnabled(), { timeout: 10_000 });
    expect(screen.getByTestId('eval-runs-list')).not.toHaveTextContent('Running');
    expect(screen.getByTestId('eval-run-detail')).toHaveTextContent('#1');
  });

  it('says so when a run can no longer be read', async () => {
    withRuns((call) => (call.url.pathname === `${RUNS}/2` ? json({ detail: 'boom' }, 500) : undefined));
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-run-fake'));
    // Given up only after a few failed reads in a row.
    await waitFor(() => expect(useUiStore.getState().toasts).toHaveLength(1), { timeout: 12_000 });
  });

  it('says in the reader\'s words why a run ended', async () => {
    const why = { error: 'As sent', error_code: 'no_ai_provider', error_values: {} };
    withRuns((call) => (call.url.pathname === `${RUNS}/1` ? json({ ...run(1, 'failed'), ...why }) : undefined));
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-run-open-1'));
    expect(await screen.findByTestId('eval-run-detail')).toHaveTextContent('No AI provider is configured');
  });

  it('shows why the server refused a run', async () => {
    withRuns((call) =>
      call.url.pathname === RUNS && call.method === 'POST' ? json({ detail: 'No AI provider is configured' }, 409) : undefined
    );
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-run-workspace'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((toast) => toast.title)).toContain('No AI provider is configured')
    );
  });
});

describe('eval case form', () => {
  it('stays the only open one, and cannot be cancelled while it saves', async () => {
    mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'GET') return json({ items: [CASE], total: 1 });
      if (call.method === 'PUT') return new Promise<Response>(() => undefined);
      if (call.url.pathname === '/ai/v1/agents/7/evals/runs') return json({ items: [] });
      return undefined;
    });
    const user = userEvent.setup();
    await edit(user);
    expect(screen.getByTestId('eval-add-case')).toBeDisabled();
    expect(screen.getByTestId('eval-case-edit-11')).toBeDisabled();
    await user.click(screen.getByTestId('eval-case-save'));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('takes the focus and links its error to the field it is about', async () => {
    answer();
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-add-case'));
    const name = screen.getByTestId('eval-case-name');
    expect(name).toHaveFocus();
    await user.click(screen.getByTestId('eval-case-save'));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Enter a case name.');
    await user.type(name, 'Greeting');
    await user.click(screen.getByTestId('eval-case-save'));
    const input = screen.getByTestId('eval-case-input');
    expect(input).toHaveAccessibleDescription('Enter at least one customer message.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAttribute('aria-invalid', 'false');
  });

  it('shows why the server refused the case', async () => {
    mockFetch((call) => {
      if (call.method === 'POST')
        return json({ detail: [{ loc: ['body', 'turns'], msg: 'At most 20 messages', type: 'too_long' }] }, 422);
      if (call.url.pathname === '/ai/v1/agents/7/evals') return json({ items: [], total: 0 });
      return json({ items: [] });
    });
    const user = userEvent.setup();
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    await user.click(await screen.findByTestId('eval-add-case'));
    await user.type(screen.getByTestId('eval-case-name'), 'Long');
    await user.type(screen.getByTestId('eval-case-input'), 'hi');
    await user.click(screen.getByTestId('eval-case-save'));
    expect(await screen.findByTestId('eval-case-error')).toHaveTextContent('At most 20 messages');
  });
});

describe('eval runs', () => {
  const ACTIVE = {
    id: 31,
    mode: 'workspace',
    status: 'running',
    passed: 0,
    failed: 0,
    created_at: '2026-12-18T23:30:00+00:00',
  };

  function runs(read: (attempt: number) => Response) {
    let attempts = 0;
    return mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents/7/evals') return json({ items: [], total: 0 });
      if (call.url.pathname === '/ai/v1/agents/7/evals/runs') return json({ items: [ACTIVE] });
      if (call.url.pathname === '/ai/v1/agents/7/evals/runs/31') return read(++attempts);
      return undefined;
    });
  }

  it('shows when a run started in the workspace time zone', async () => {
    seed('admin', 'Asia/Tokyo');
    runs(() => json(ACTIVE));
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    expect(await screen.findByTestId('eval-runs-list')).toHaveTextContent('2026-12-19 08:30');
  });

  it('follows a run already going, slowly, through a few failed reads', async () => {
    const calls = runs((attempt) =>
      attempt < 3 ? json({ detail: 'down' }, 502) : json({ ...ACTIVE, status: 'completed' })
    );
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    const list = await screen.findByTestId('eval-runs-list');
    const reads = () => callsTo(calls, 'GET', '/ai/v1/agents/7/evals/runs/31').length;
    await waitFor(() => expect(reads()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(reads()).toBe(1);
    await waitFor(() => expect(list).toHaveTextContent('Completed'), { timeout: 10_000 });
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });
});
