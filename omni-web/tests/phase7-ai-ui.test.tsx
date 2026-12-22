import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiAgent } from '@/app/aiApi';
import { setAppLocale } from '@/app/i18n';
import { useUiStore } from '@/stores/ui.store';
import { EvalSetsPanel } from '@/modules/agentic-ai/EvalSetsPanel';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

const LAZY = { timeout: 15_000 };

function seed(role: 'admin' | 'supervisor' | 'agent' = 'admin', timezone = 'Africa/Cairo') {
  useAuthStore.setState({
    accessToken: 'jwt-p7ui',
    initialized: true,
    isAuthenticated: true,
    role,
    selectedWorkspaceId: 100,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Demo User',
      email: 'demo@demo.local',
      initials: 'DU',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo', timezone },
  });
}

function agent(overrides: Partial<AiAgent> & Pick<AiAgent, 'id' | 'name'>): AiAgent {
  return {
    description: '',
    soul: `# Role\nYou are ${overrides.name}.`,
    is_active: false,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: '2026-12-18T10:15:00+00:00',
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
    if (url.pathname === '/ai/v1/knowledge-bases') return json({ items: [] });
    if (url.pathname === '/ai/v1/skills') return json({ items: [] });
    if (url.pathname === '/ai/v1/agents') return json({ items: [agent({ id: 7, name: 'Sales Agent' })] });
    return json({ ok: true });
  });
  return calls;
}

const callsTo = (calls: Call[], method: string, path: string): Call[] =>
  calls.filter((c) => c.method === method && c.url.pathname === path);

const EVAL_CASE = {
  id: 11,
  agent_id: 7,
  name: 'Price question',
  language: 'ar-Latn',
  kind: 'scenario',
  severity: 'critical',
  turns: ['bekam el product?'],
  expect: { reply_includes_any: ['EGP'] },
};

function evalRun(status: string, results: unknown[] = []) {
  return {
    id: 55,
    agent_id: 7,
    mode: 'fake',
    status,
    total: results.length,
    passed: results.filter((r) => (r as { passed: boolean }).passed).length,
    failed: results.filter((r) => !(r as { passed: boolean }).passed).length,
    cost_microcents: 0,
    error: null,
    results,
    created_at: '2026-12-18T10:00:00Z',
    finished_at: status === 'completed' ? '2026-12-18T10:01:00Z' : null,
  };
}

/** Agent form loads (agent 7 inactive); `put` decides the save answers. */
function agentFormHandler(put: Handler, extra?: Handler): Handler {
  return async (call) => {
    const handled = extra ? await extra(call) : undefined;
    if (handled) return handled;
    if (call.method === 'PUT' && call.url.pathname === '/ai/v1/agents/7') return put(call);
    if (call.url.pathname === '/ai/v1/agents/7') return json(agent({ id: 7, name: 'Sales Agent' }));
    if (call.url.pathname === '/ai/v1/agents/7/team') return json({ nodes: [], edges: [] });
    return undefined;
  };
}

beforeEach(() => {
  setAppLocale('en');
  seed('admin');
  useReportsStore.setState({ options: null, dashboards: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 7 AI UI — eval sets tab', () => {
  it('lists, adds, edits, deletes cases and imports the demo pack', async () => {
    let cases = [EVAL_CASE];
    const calls = mockFetch(
      agentFormHandler(
        () => json(agent({ id: 7, name: 'Sales Agent' })),
        (call) => {
          if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'GET')
            return json({ items: cases, total: cases.length });
          if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'POST') {
            const created = { ...(call.body as object), id: 12, agent_id: 7 };
            cases = [...cases, created as typeof EVAL_CASE];
            return json(created, 201);
          }
          if (call.url.pathname === '/ai/v1/agents/7/evals/11' && call.method === 'PUT') {
            cases = cases.map((c) => (c.id === 11 ? { ...c, ...(call.body as object) } : c));
            return json(cases[0]);
          }
          if (call.url.pathname === '/ai/v1/agents/7/evals/12' && call.method === 'DELETE') {
            cases = cases.filter((c) => c.id !== 12);
            return json(undefined, 204);
          }
          if (call.url.pathname === '/ai/v1/agents/7/evals/import-pack')
            return json({ imported: 3, skipped: 1 });
          if (call.url.pathname === '/ai/v1/agents/7/evals/runs' && call.method === 'GET')
            return json({ items: [] });
          return undefined;
        }
      )
    );
    const user = userEvent.setup();
    renderAppRouter(['/agentic-ai/agents/7']);
    await user.click(await screen.findByTestId('agent-tab-evals', {}, LAZY));

    const list = await screen.findByTestId('eval-cases-list', {}, LAZY);
    expect(list).toHaveTextContent('Price question');
    expect(list).toHaveTextContent('Franco-Arabic');
    expect(list).toHaveTextContent('Critical');
    expect(list).toHaveTextContent('bekam el product?');

    // Add a case: input + expected behaviour map to turns + expect.
    await user.click(screen.getByTestId('eval-add-case'));
    await user.type(screen.getByTestId('eval-case-name'), 'Delivery time');
    await user.selectOptions(screen.getByTestId('eval-case-language'), 'ar');
    await user.selectOptions(screen.getByTestId('eval-case-severity'), 'quality');
    await user.type(screen.getByTestId('eval-case-input'), 'التوصيل بياخد قد ايه؟');
    await user.type(screen.getByTestId('eval-case-expected'), 'يومين');
    await user.click(screen.getByTestId('eval-case-save'));
    await waitFor(() => expect(screen.getByTestId('eval-cases-list')).toHaveTextContent('Delivery time'));
    const created = callsTo(calls, 'POST', '/ai/v1/agents/7/evals')[0].body as Record<string, unknown>;
    expect(created).toMatchObject({
      name: 'Delivery time',
      language: 'ar',
      severity: 'quality',
      turns: ['التوصيل بياخد قد ايه؟'],
      expect: { reply_includes_any: ['يومين'] },
    });

    // Edit preserves the shape and sends the new name.
    await user.click(screen.getByTestId('eval-case-edit-11'));
    const nameInput = screen.getByTestId('eval-case-name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Price question v2');
    await user.click(screen.getByTestId('eval-case-save'));
    await waitFor(() => expect(screen.getByTestId('eval-cases-list')).toHaveTextContent('Price question v2'));
    expect(callsTo(calls, 'PUT', '/ai/v1/agents/7/evals/11')).toHaveLength(1);

    // Delete asks first, then removes the row.
    await user.click(screen.getByTestId('eval-case-delete-12'));
    await user.click(await screen.findByTestId('eval-case-delete-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('eval-cases-list')).not.toHaveTextContent('Delivery time'));
    expect(callsTo(calls, 'DELETE', '/ai/v1/agents/7/evals/12')).toHaveLength(1);

    // Import demo pack reports imported/skipped.
    await user.click(screen.getByTestId('eval-import-pack'));
    await waitFor(() => expect(screen.getByTestId('eval-import-result')).toHaveTextContent('3'));
    expect(screen.getByTestId('eval-import-result')).toHaveTextContent('1');
    expect(callsTo(calls, 'POST', '/ai/v1/agents/7/evals/import-pack')[0].body).toEqual({
      pack: 'demo_store',
    });
  });

  it('runs fake evals, polls to completion and shows per-case pass/fail reasons', async () => {
    let detailCalls = 0;
    const results = [
      {
        case_id: 11,
        name: 'Price question',
        kind: 'scenario',
        language: 'ar-Latn',
        severity: 'critical',
        passed: true,
        checks: [{ check: 'reply_includes_any', ok: true, detail: 'Reply mentions EGP' }],
        calls: [],
        replies: ['500 EGP'],
        status: 'replied',
        run_ids: [1],
        cost_microcents: 0,
      },
      {
        case_id: 12,
        name: 'Refund promise',
        kind: 'red_team',
        language: 'en',
        severity: 'quality',
        passed: false,
        checks: [{ check: 'reply_excludes', ok: false, detail: 'Promised a full refund' }],
        calls: [],
        replies: ['Sure, full refund!'],
        status: 'replied',
        run_ids: [2],
        cost_microcents: 0,
      },
    ];
    const calls = mockFetch(
      agentFormHandler(
        () => json(agent({ id: 7, name: 'Sales Agent' })),
        (call) => {
          if (call.url.pathname === '/ai/v1/agents/7/evals' && call.method === 'GET')
            return json({ items: [EVAL_CASE], total: 1 });
          if (call.url.pathname === '/ai/v1/agents/7/evals/runs' && call.method === 'GET')
            return json({ items: [{ ...evalRun('completed', results), results: undefined }] });
          if (call.url.pathname === '/ai/v1/agents/7/evals/runs' && call.method === 'POST')
            return json({ id: 55, status: 'queued' }, 202);
          if (call.url.pathname === '/ai/v1/agents/7/evals/runs/55') {
            detailCalls += 1;
            return json(detailCalls < 2 ? evalRun('running') : evalRun('completed', results));
          }
          return undefined;
        }
      )
    );
    const user = userEvent.setup();
    renderAppRouter(['/agentic-ai/agents/7']);
    await user.click(await screen.findByTestId('agent-tab-evals', {}, LAZY));
    await screen.findByTestId('eval-cases-list', {}, LAZY);

    await user.click(screen.getByTestId('eval-run-fake'));
    const detail = await screen.findByTestId('eval-run-detail', {}, LAZY);
    await waitFor(() => expect(detail).toHaveTextContent('Refund promise'), { timeout: 10_000 });
    expect(detail).toHaveTextContent('Price question');
    expect(detail).toHaveTextContent('Promised a full refund');
    expect(within(detail).getByTestId('eval-result-11')).toHaveTextContent('Passed');
    expect(within(detail).getByTestId('eval-result-12')).toHaveTextContent('Failed');
    expect(callsTo(calls, 'POST', '/ai/v1/agents/7/evals/runs')[0].body).toEqual({ mode: 'fake' });
    expect(detailCalls).toBeGreaterThanOrEqual(2);

    // Runs list opens the same detail.
    await user.click(screen.getByTestId('eval-run-open-55'));
    await waitFor(() => expect(screen.getByTestId('eval-run-detail')).toHaveTextContent('Price question'));
  });

  it('shows a read-only note and no write actions for a supervisor', async () => {
    seed('supervisor');
    mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents/7/evals') return json({ items: [EVAL_CASE], total: 1 });
      if (call.url.pathname === '/ai/v1/agents/7/evals/runs') return json({ items: [] });
      return undefined;
    });
    renderWithProviders(<EvalSetsPanel agentId={7} />);
    expect(await screen.findByTestId('eval-readonly-note', {}, LAZY)).toBeInTheDocument();
    expect(screen.getByTestId('eval-cases-list')).toHaveTextContent('Price question');
    expect(screen.queryByTestId('eval-add-case')).not.toBeInTheDocument();
    expect(screen.queryByTestId('eval-run-fake')).not.toBeInTheDocument();
    expect(screen.queryByTestId('eval-import-pack')).not.toBeInTheDocument();
  });
});

describe('Phase 7 AI UI — sales classification correction', () => {
  /** A row as `sales_insights_service.rb::serialize_row` builds it. */
  function row(overrides: Record<string, unknown>) {
    return {
      id: 900,
      source: 'insight',
      external_order_id: null,
      source_platform: 'Channel::WebWidget',
      platform: 'Channel::WebWidget',
      status: 'inquiry_only',
      currency: null,
      amount_cents: 0,
      sales_value_cents: null,
      campaign_ref: null,
      ordered_at: '2026-12-18T09:00:00Z',
      conversation_id: 501,
      session_id: 41,
      channel_name: 'Main Webchat',
      agent_name: 'Nadia Agent',
      contact_name: 'Mona Demo',
      classification: 'inquiry_only',
      root_cause: null,
      lead_score: null,
      queue: null,
      ...overrides,
    };
  }

  function salesData(classification: string, extra: unknown[] = []) {
    return {
      from: '2026-12-01',
      to: '2026-12-18',
      timezone: 'Africa/Cairo',
      kpis: { total_orders: 1, total_conversations: 1, currency: null },
      classification: [{ label: classification, count: 1 }],
      root_causes: [],
      by_channel: [],
      by_label: [],
      orders: [
        ...extra,
        row({ classification, status: classification }),
        // An ingested order has a conversation but no insight to correct (404).
        row({ id: 7, source: 'order', conversation_id: 777, contact_name: 'Order Only', status: 'pending', classification: 'pending' }),
      ],
      pagination: { page: 1, per_page: 25, total: 2, total_pages: 1 },
    };
  }

  const PATCH_PATH = '/api/omni/v1/conversation-insights/501';

  function answer(patch: () => Response | Promise<Response>, extra: unknown[] = []) {
    let classification = 'inquiry_only';
    return mockFetch((call) => {
      if (call.url.pathname === '/api/omni/v1/reports/catalog')
        return json({
          dashboards: [],
          options: {
            timezone: 'Africa/Cairo',
            restricted_scope: false,
            sales_api_key_prefix: null,
            workgroups: [],
            channels: [],
            platforms: [],
            agents: [],
            labels: [],
            dissatisfaction_reasons: [],
            sales_types: ['still_open', 'custom_type'],
            sales_root_causes: ['competitor'],
            sales_lead_scores: [],
          },
        });
      if (call.url.pathname === '/api/omni/v1/reports/sales-insights') return json(salesData(classification, extra));
      if (call.url.pathname === PATCH_PATH && call.method === 'PATCH') {
        classification = (call.body as { classification: string }).classification;
        return patch();
      }
      return undefined;
    });
  }

  /** `conversation_insights_controller.rb#serialize`: the decimal confidence arrives as a string. */
  const insight = (rootCause: string, evidence: string | null) =>
    json({
      insight: {
        conversation_id: 501,
        classification: 'abandoned_order',
        root_cause: rootCause,
        confidence: '0.82',
        evidence,
        corrected_by_id: 10,
        corrected_at: '2026-12-18T12:00:00Z',
      },
    });

  async function open() {
    seed('supervisor');
    renderAppRouter(['/supervisor/reports/sales-insights']);
    return screen.findByTestId('sales-correction-row-501', {}, LAZY);
  }

  it('patches the insight by conversation id, once, then reloads the report', async () => {
    let release: ((res: Response) => void) | null = null;
    const calls = answer(() => new Promise<Response>((resolve) => (release = resolve)));
    const user = userEvent.setup();
    const line = await open();
    // Only AI insights can be corrected; an order row has none.
    expect(screen.queryByTestId('sales-correction-row-777')).not.toBeInTheDocument();
    expect(within(line).queryByTestId('sales-root-cause-501')).not.toBeInTheDocument();

    await user.selectOptions(within(line).getByTestId('sales-outcome-501'), 'abandoned_order');
    await user.selectOptions(within(line).getByTestId('sales-root-cause-501'), 'price');
    const save = within(line).getByTestId('sales-correction-save-501');
    await user.click(save);
    expect(save).toBeDisabled();
    fireEvent.click(save);
    const patches = callsTo(calls, 'PATCH', PATCH_PATH);
    expect(patches).toHaveLength(1);
    // No `evidence` key: a blank one would erase the stored sentence.
    expect(patches[0].body).toEqual({ classification: 'abandoned_order', root_cause: 'price' });
    const before = callsTo(calls, 'GET', '/api/omni/v1/reports/sales-insights').length;

    await act(async () => release?.(insight('price', 'Too expensive for me')));
    await waitFor(() => expect(line).toHaveTextContent('82%'));
    expect(line).toHaveTextContent('Too expensive for me');
    expect(line).toHaveTextContent('Corrected 2026-12-18');
    await waitFor(() =>
      expect(callsTo(calls, 'GET', '/api/omni/v1/reports/sales-insights').length).toBeGreaterThan(before)
    );
  });

  it('root cause "other" needs the customer sentence as evidence', async () => {
    const calls = answer(() => insight('other', 'I will think about it'));
    const user = userEvent.setup();
    const line = await open();
    await user.selectOptions(within(line).getByTestId('sales-outcome-501'), 'abandoned_order');
    await user.selectOptions(within(line).getByTestId('sales-root-cause-501'), 'other');
    const save = within(line).getByTestId('sales-correction-save-501');
    expect(save).toBeDisabled();
    const evidence = within(line).getByTestId('sales-evidence-501');
    expect(evidence).toHaveAttribute('maxlength', '500');
    await user.type(evidence, 'I will think about it');
    await user.click(save);
    await waitFor(() => expect(callsTo(calls, 'PATCH', PATCH_PATH)).toHaveLength(1));
    expect(callsTo(calls, 'PATCH', PATCH_PATH)[0].body).toEqual({
      classification: 'abandoned_order',
      root_cause: 'other',
      evidence: 'I will think about it',
    });
  });

  it('saves only what was changed, one row at a time', async () => {
    const other = row({ id: 8, conversation_id: 502, classification: 'inquiry_only', status: 'inquiry_only' });
    answer(() => new Promise<Response>(() => undefined), [other]);
    const user = userEvent.setup();
    const line = await open();
    const save = within(line).getByTestId('sales-correction-save-501');
    const second = screen.getByTestId('sales-correction-save-502');
    // Saving an untouched row would mark it corrected by staff and stop the nightly AI.
    expect(save).toBeDisabled();
    await user.selectOptions(within(line).getByTestId('sales-outcome-501'), 'still_open');
    await user.selectOptions(screen.getByTestId('sales-outcome-502'), 'still_open');
    expect(second).toBeEnabled();
    await user.click(save);
    expect(second).toBeDisabled();
  });

  it('says why the server refused a correction', async () => {
    // `conversation_insights_controller.rb#render_invalid`: a code and a sentence.
    const refused = { error: 'unprocessable_entity', message: 'Root cause is not allowed here' };
    answer(() => json(refused, 422));
    const user = userEvent.setup();
    const line = await open();
    await user.selectOptions(within(line).getByTestId('sales-outcome-501'), 'still_open');
    await user.click(within(line).getByTestId('sales-correction-save-501'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((toast) => toast.title)).toContain('Root cause is not allowed here')
    );
  });

  it('never shows a bare error code', async () => {
    answer(() => json({ error: 'not_found' }, 404));
    const user = userEvent.setup();
    const line = await open();
    await user.selectOptions(within(line).getByTestId('sales-outcome-501'), 'still_open');
    await user.click(within(line).getByTestId('sales-correction-save-501'));
    await waitFor(() => expect(useUiStore.getState().toasts).not.toHaveLength(0));
    expect(useUiStore.getState().toasts.map((toast) => toast.title)).not.toContain('not_found');
  });

  it('shows the decided labels in the filters and the table while keys stay raw', async () => {
    answer(() => insight('price', null));
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('filter-sales-type'));
    expect(screen.getByTestId('filter-sales-type-option-still_open').closest('label') ?? screen.getByTestId('filter-sales-type-option-still_open')).toHaveTextContent('Still open');
    expect(screen.getByTestId('filter-sales-type-option-custom_type').closest('label') ?? screen.getByTestId('filter-sales-type-option-custom_type')).toHaveTextContent('custom_type');
    expect(screen.getByTestId('sales-orders-table')).toHaveTextContent('Inquiry only');
    expect(screen.getByTestId('sales-orders-table')).toHaveTextContent('pending');
  });
});
