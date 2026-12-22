import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { AiAnalyticsView } from '@/modules/agentic-ai/AiAnalyticsView';
import { AI_HANDOVER_REASON_CODES } from '@/app/aiApi';
import { workspaceDateRange } from '@/modules/agentic-ai/analyticsRange';
import { callsTo, json, mockFetch, seed } from './phase7-fetch';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

const AGENTS = { items: [{ id: 7, name: 'Sales Agent' }] };

/**
 * The real answer of `GET /v1/analytics/ai`, field for field as
 * `omni-ai/app/analytics.py::report` and `_cost` build it.
 */
function analytics(overrides: Record<string, unknown> = {}) {
  return {
    from: '2026-12-12',
    to: '2026-12-18',
    timezone: 'Africa/Cairo',
    conversations: { handled: 1234, contained: 1000, handed_over: 234 },
    handover_reasons: [
      { code: 'agent_handover', count: 90 },
      { code: 'human_holds', count: 30 },
      { code: 'tool_failures', count: 20 },
      { code: 'iteration_cap', count: 15 },
      { code: 'model_call_cap', count: 14 },
      { code: 'time', count: 13 },
      { code: 'cost_cap', count: 12 },
      { code: 'empty_answer', count: 11 },
      { code: 'provider_error', count: 10 },
      { code: 'internal_error', count: 9 },
      { code: 'approval_conflict', count: 8 },
      { code: 'unknown', count: 2 },
    ],
    unanswered: {
      total: 3,
      by_kind: { model_unsure: 1, no_kb_hit: 2 },
      items: [
        {
          run_id: 31,
          conversation_id: 501,
          agent_id: 7,
          inbox_id: 9,
          kind: 'no_kb_hit',
          question: 'Do you ship to Aswan?',
          at: '2026-12-18T23:30:00+00:00',
        },
        // A Test Chat run (no conversation), its question purged by retention, its agent deleted.
        {
          run_id: 30,
          conversation_id: null,
          agent_id: null,
          inbox_id: null,
          kind: 'model_unsure',
          question: null,
          at: '2026-12-18T10:00:00+00:00',
        },
      ],
    },
    cost: {
      total_microcents: 123_456_700_000,
      total_cents: 123_457,
      by_agent: [
        { agent_id: 7, agent_name: 'Sales Agent', runs: 50, cost_microcents: 100_000_000_000, cost_cents: 100_000 },
        // A deleted agent keeps its id on its runs and loses only its name.
        { agent_id: 12, agent_name: null, runs: 4, cost_microcents: 23_456_700_000, cost_cents: 23_457 },
        // Agent Assist and Sales extraction runs belong to no agent.
        { agent_id: null, agent_name: null, runs: 2, cost_microcents: 1_000_000, cost_cents: 1 },
      ],
      by_channel: [{ inbox_id: 9, runs: 50, cost_microcents: 100_000_000_000, cost_cents: 100_000 }],
      by_trigger: [{ trigger: 'channel', runs: 54, cost_microcents: 123_456_700_000, cost_cents: 123_457 }],
      by_tool: [{ tool: 'lookup_order', calls: 1700, failures: 3 }],
    },
    ...overrides,
  };
}

function answerAnalytics(body: (call: URL) => unknown = () => analytics()) {
  return mockFetch((call) => {
    if (call.url.pathname === '/ai/v1/analytics/ai') return json(body(call.url));
    if (call.url.pathname === '/ai/v1/agents') return json(AGENTS);
    return undefined;
  });
}

beforeAll(async () => {
  // The route test renders the lazy chunk: load it once here instead of racing it with a timeout.
  await import('@/modules/agentic-ai/AiAnalyticsView');
});

beforeEach(() => {
  setAppLocale('en');
  seed('supervisor', 'Africa/Cairo');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AI analytics — handover reasons', () => {
  it('names every reason code the runtime writes, and unknown', async () => {
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    const reasons = await screen.findByTestId('ai-analytics-handover-reasons');
    await waitFor(() => expect(reasons).toHaveTextContent('The AI Agent handed over'));
    for (const label of [
      'A person took over during the run',
      'Tools kept failing',
      'Too many steps',
      'Too many model calls',
      'Took too long',
      'Cost limit reached',
      'Empty answer',
      'AI provider error',
      'Internal error',
      'Approval conflict',
      'Unknown reason',
    ]) {
      expect(reasons).toHaveTextContent(label);
    }
    expect(reasons).not.toHaveTextContent('agent_handover');
  });

  it('says them in Arabic', async () => {
    setAppLocale('ar');
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    const reasons = await screen.findByTestId('ai-analytics-handover-reasons');
    await waitFor(() => expect(reasons).toHaveTextContent('سلّم وكيل الذكاء الاصطناعي المحادثة'));
    expect(reasons).toHaveTextContent('سبب غير معروف');
  });
});

describe('AI analytics — magnitude bars', () => {
  it('draws each reason and cost row against the largest one, hidden from screen readers', async () => {
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    const reasons = await screen.findByTestId('ai-analytics-handover-reasons');
    const bars = () => [...reasons.querySelectorAll<HTMLElement>('[data-bar]')];
    await waitFor(() => expect(bars()).toHaveLength(12));
    expect(bars()[0]).toHaveStyle({ width: '100%' });
    expect(bars()[9]).toHaveStyle({ width: '10%' }); // internal_error: 9 of 90
    expect(bars()[0].closest('[aria-hidden="true"]')).not.toBeNull();
    const agentBars = screen.getByTestId('ai-analytics-cost-by-agent').querySelectorAll<HTMLElement>('[data-bar]');
    expect(agentBars[1]).toHaveStyle({ width: '23.457%' });
  });
});

describe('AI analytics — days and times follow the workspace time zone', () => {
  it("asks again for the backend zone's days when it differs from the one assumed", async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-18T23:30:00Z'));
    // The signed-in workspace still says UTC; the backend counts in Tokyo.
    seed('supervisor', 'UTC');
    const calls = answerAnalytics((url) => analytics({ timezone: 'Asia/Tokyo', from: url.searchParams.get('from'), to: url.searchParams.get('to') }));
    renderWithProviders(<AiAnalyticsView />);

    await waitFor(() => expect(callsTo(calls, 'GET', '/ai/v1/analytics/ai').length).toBeGreaterThanOrEqual(2));
    const requests = callsTo(calls, 'GET', '/ai/v1/analytics/ai');
    // First guess: UTC -> the 18th; Tokyo is already on the 19th.
    expect(requests[0].url.searchParams.get('to')).toBe('2026-12-18');
    const last = requests[requests.length - 1].url.searchParams;
    expect(last.get('from')).toBe('2026-12-13');
    expect(last.get('to')).toBe('2026-12-19');
  });

  it('shows an unanswered question at its time in the workspace zone', async () => {
    answerAnalytics(() => analytics({ timezone: 'Asia/Tokyo' }));
    seed('supervisor', 'Asia/Tokyo');
    renderWithProviders(<AiAnalyticsView />);
    const list = await screen.findByTestId('ai-analytics-unanswered');
    // 23:30 UTC on the 18th is 08:30 on the 19th in Tokyo.
    await waitFor(() => expect(list).toHaveTextContent('2026-12-19 08:30'));
  });
});

describe('AI analytics — rows the backend leaves empty', () => {
  it('words a purged question and a deleted agent, keys rows without collisions', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    const list = await screen.findByTestId('ai-analytics-unanswered');
    await waitFor(() => expect(list).toHaveTextContent('Do you ship to Aswan?'));
    expect(list).toHaveTextContent('Question no longer kept');
    expect(list).toHaveTextContent('Conversation #501');
    const rows = within(screen.getByTestId('ai-analytics-cost-by-agent')).getAllByRole('listitem');
    expect(rows[1]).toHaveTextContent('Deleted AI Agent');
    expect(rows[2]).toHaveTextContent('No AI Agent');
    expect(rows[2]).not.toHaveTextContent('Deleted');
    const keyWarnings = errors.mock.calls.filter((args) => String(args[0]).includes('same key'));
    expect(keyWarnings).toHaveLength(0);
  });
});

describe('AI analytics — numbers and money in the UI language', () => {
  it('formats counts and dollars in English', async () => {
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    await waitFor(() => expect(screen.getByTestId('ai-analytics-handled')).toHaveTextContent('1,234'));
    expect(screen.getByTestId('ai-analytics-total-cost')).toHaveTextContent('$1,234.57');
    expect(screen.getByTestId('ai-analytics-tools')).toHaveTextContent('1,700');
  });

  it('formats dollars the Arabic way', async () => {
    setAppLocale('ar');
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    await waitFor(() => expect(screen.getByTestId('ai-analytics-total-cost')).toHaveTextContent('1,234.57 US$'));
  });
});

describe('AI analytics — refetching', () => {
  it('aborts the earlier request when the filter changes, and keeps the newer answer', async () => {
    let releaseFirst: ((res: Response) => void) | null = null;
    let count = 0;
    const calls = mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents') return json(AGENTS);
      if (call.url.pathname !== '/ai/v1/analytics/ai') return undefined;
      count += 1;
      if (count === 1) return new Promise<Response>((resolve) => (releaseFirst = resolve));
      return json(analytics({ conversations: { handled: 99, contained: 90, handed_over: 9 } }));
    });
    const user = userEvent.setup();
    renderWithProviders(<AiAnalyticsView />);
    const select = await screen.findByTestId('ai-analytics-agent');
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Sales Agent' })).toBeInTheDocument());
    await user.selectOptions(select, '7');
    await waitFor(() => expect(screen.getByTestId('ai-analytics-handled')).toHaveTextContent('99'));

    const requests = callsTo(calls, 'GET', '/ai/v1/analytics/ai');
    expect(requests[0].signal?.aborted).toBe(true);
    expect(requests[requests.length - 1].url.searchParams.get('agent_id')).toBe('7');
    await act(async () => {
      releaseFirst?.(json(analytics()));
    });
    expect(screen.getByTestId('ai-analytics-handled')).toHaveTextContent('99');
  });
});

describe('AI analytics — route and default days', () => {
  it('the default range is the last 7 days of the given zone', () => {
    expect(workspaceDateRange('Asia/Tokyo', new Date('2026-12-18T23:30:00Z'))).toEqual({
      from: '2026-12-13',
      to: '2026-12-19',
    });
    expect(workspaceDateRange('Not/AZone', new Date('2026-12-18T23:30:00Z'))).toEqual({
      from: '2026-12-12',
      to: '2026-12-18',
    });
  });

  it('a supervisor reaches it, in Arabic right to left', async () => {
    setAppLocale('ar');
    answerAnalytics();
    renderAppRouter(['/agentic-ai/analytics']);
    expect(await screen.findByTestId('ai-analytics-view')).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByTestId('ai-analytics-view')).toHaveTextContent('تحليلات الذكاء الاصطناعي');
  });
});

describe('AI analytics — unanswered questions and newer reasons', () => {
  it('links a question to its conversation in the inbox', async () => {
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    const link = await screen.findByRole('link', { name: 'Conversation #501' });
    expect(link).toHaveAttribute('href', '/service-desk/inbox?conversation=501');
  });

  it.each([
    ['en', 'Unknown placeholder in reply'],
    ['ar', 'عنصر نائب غير معروف في الرد'],
  ] as const)('names an unknown placeholder handover (%s)', async (locale, label) => {
    setAppLocale(locale);
    answerAnalytics(() => analytics({ handover_reasons: [{ code: 'unknown_placeholder', count: 1 }] }));
    renderWithProviders(<AiAnalyticsView />);
    await waitFor(() => expect(screen.getByTestId('ai-analytics-handover-reasons')).toHaveTextContent(label));
    expect(AI_HANDOVER_REASON_CODES).toContain('unknown_placeholder');
  });
});

describe('AI analytics — no old numbers under a new filter', () => {
  it('clears them while the new ones load', async () => {
    let count = 0;
    mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents') return json(AGENTS);
      if (call.url.pathname !== '/ai/v1/analytics/ai') return undefined;
      count += 1;
      return count === 1 ? json(analytics()) : new Promise<Response>(() => undefined);
    });
    renderWithProviders(<AiAnalyticsView />);
    await screen.findByTestId('ai-analytics-handled');
    fireEvent.change(screen.getByTestId('ai-analytics-from'), { target: { value: '2000-01-01' } });
    fireEvent.change(screen.getByTestId('ai-analytics-to'), { target: { value: '2000-01-07' } });
    expect(screen.queryByTestId('ai-analytics-handled')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('shows neither numbers nor loading for an invalid range', async () => {
    answerAnalytics();
    renderWithProviders(<AiAnalyticsView />);
    await screen.findByTestId('ai-analytics-handled');
    fireEvent.change(screen.getByTestId('ai-analytics-to'), { target: { value: '2000-01-01' } });
    expect(screen.getByTestId('ai-analytics-invalid-range')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-analytics-handled')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
