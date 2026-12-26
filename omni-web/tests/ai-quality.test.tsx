import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { setAppLocale } from '@/app/i18n';
import { AiScoringCard } from '@/modules/agentic-ai/AiScoringCard';
import { SimulationsPanel } from '@/modules/agentic-ai/SimulationsPanel';
import { EvaluationDetailView } from '@/modules/evaluations/EvaluationDetailView';
import { EvaluationsListView } from '@/modules/evaluations/EvaluationsListView';
import { useUiStore } from '@/stores/ui.store';
import { callsTo, json, mockFetch, seed, type Handler } from './phase7-fetch';
import { renderWithProviders } from './renderWithProviders';

const SETTINGS = { scoring_enabled: false, sample_percent: 5, daily_max: 50, simulation_gate: false };
/** As `omni-ai/app/assist/ai_scoring.py::stats` answers it. */
const STATS = {
  scored: 10,
  answered: 6,
  no_answer: 3,
  handed_over: 1,
  pending_critical: 0,
  calibrated: true,
  average_score: 82.5,
  by_agent: [
    { agent_id: 7, name: 'Store helper', count: 10, average_score: 82.5, answered: 6, no_answer: 3, handed_over: 1 },
  ],
  by_day: [{ day: '2026-12-20', count: 10, average_score: 82.5, answered: 6, no_answer: 3 }],
};

const toasts = () => useUiStore.getState().toasts.map((toast) => toast.type);

beforeEach(() => {
  setAppLocale('en');
  seed('admin');
  useUiStore.setState({ toasts: [] });
});

afterEach(() => vi.restoreAllMocks());

describe('AI Agent scoring card', () => {
  const answer = (stats: unknown = STATS, put?: Handler) =>
    mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/evaluations/ai-settings' && call.method === 'GET') return json(SETTINGS);
      if (call.url.pathname === '/ai/v1/evaluations/ai-settings')
        return put ? put(call) : json({ ...SETTINGS, ...(call.body as object) });
      if (call.url.pathname === '/ai/v1/evaluations/ai-stats') return json(stats);
      return undefined;
    });
  const card = () => renderWithProviders(<AiScoringCard from="2026-12-19" to="2026-12-25" agentId={7} />);

  it('shows the answered and the silent conversations apart, per AI Agent and day', async () => {
    const calls = answer();
    card();
    expect(await screen.findByTestId('ai-scoring-answered')).toHaveTextContent('6');
    expect(screen.getByTestId('ai-scoring-no-answer')).toHaveTextContent('3');
    expect(screen.getByTestId('ai-scoring-handed-over')).toHaveTextContent('1');
    expect(screen.getByTestId('ai-scoring-score')).toHaveTextContent('82.5%');
    expect(screen.getByTestId('ai-scoring-by-agent')).toHaveTextContent('Store helper');
    expect(screen.getByTestId('ai-scoring-by-day')).toHaveTextContent('2026-12-20');
    const url = callsTo(calls, 'GET', '/ai/v1/evaluations/ai-stats')[0].url;
    expect(url.search).toBe('?from=2026-12-19&to=2026-12-25&agent_id=7');
    expect(screen.getByRole('link', { name: /review/i })).toHaveAttribute(
      'href',
      '/service-desk/evaluations?subject=ai'
    );
  });

  it('hides the average score until calibrated', async () => {
    answer({ ...STATS, calibrated: false, average_score: null });
    card();
    expect(await screen.findByTestId('ai-scoring-score')).toHaveTextContent('Hidden until calibrated');
  });

  it('turns scoring on and saves the sample and the daily maximum', async () => {
    const calls = answer();
    const user = userEvent.setup();
    card();
    await user.click(await screen.findByTestId('ai-scoring-enabled'));
    const put = () => callsTo(calls, 'PUT', '/ai/v1/evaluations/ai-settings');
    await waitFor(() => expect(put()[0]?.body).toEqual({ scoring_enabled: true }));
    const percent = screen.getByTestId('ai-scoring-percent');
    await user.clear(percent);
    await user.type(percent, '10');
    await user.clear(screen.getByTestId('ai-scoring-max'));
    await user.type(screen.getByTestId('ai-scoring-max'), '200');
    await user.click(screen.getByTestId('ai-scoring-save'));
    await waitFor(() => expect(put()[1]?.body).toEqual({ sample_percent: 10, daily_max: 200 }));
    expect(toasts()).toContain('success');
  });

  it('says when a save fails', async () => {
    answer(STATS, () => json({ detail: 'no' }, 500));
    const user = userEvent.setup();
    card();
    await user.click(await screen.findByTestId('ai-scoring-enabled'));
    await waitFor(() => expect(toasts()).toContain('error'));
  });

  it('a supervisor reads the figures and has no settings', async () => {
    seed('supervisor');
    answer();
    card();
    await screen.findByTestId('ai-scoring-answered');
    expect(screen.queryByTestId('ai-scoring-enabled')).not.toBeInTheDocument();
  });
});

const ROW = {
  id: 31,
  conversation_id: 900,
  display_id: 12,
  agent_user_id: 0,
  ai_agent_id: 7,
  ai_agent_name: 'Store helper',
  resolution: 'no_answer',
  rubric_version: 'ai-v1',
  status: 'pending_review',
  effective_score: 55,
  released_at: null,
  dispute_status: null,
  created_at: '2026-12-20T10:00:00+00:00',
};

describe('AI Agent scores in the evaluations list', () => {
  it('asks for the AI Agents, shows the outcome and loads the next page', async () => {
    const calls = mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/evaluations' && call.url.searchParams.get('subject') === 'ai') {
        return call.url.searchParams.has('before_id')
          ? json({ items: [{ ...ROW, id: 30, display_id: 11 }], role: 'admin', next_before_id: null })
          : json({ items: [ROW], role: 'admin', next_before_id: 31 });
      }
      if (call.url.pathname === '/ai/v1/evaluations') return json({ items: [], role: 'admin' });
      if (call.url.pathname === '/ai/v1/evaluations/summary')
        return json({
          calibrated: true,
          scores_hidden: false,
          human_reviewed_count: 20,
          required_reviewed_count: 20,
          agreement_pct: 90,
          average_score: 80,
          by_criterion: [],
          by_agent: [],
        });
      return undefined;
    });
    const user = userEvent.setup();
    renderWithProviders(<EvaluationsListView />, { initialEntries: ['/service-desk/evaluations?subject=ai'] });
    const row = await screen.findByTestId('evaluation-row-31');
    expect(row).toHaveTextContent('Store helper');
    expect(row).toHaveTextContent('No answer');
    expect(screen.queryByTestId('evaluations-agent-filter')).not.toBeInTheDocument();
    expect(callsTo(calls, 'GET', '/ai/v1/evaluations/summary')[0].url.searchParams.get('subject')).toBe('ai');

    await user.click(screen.getByTestId('evaluations-load-more'));
    await screen.findByTestId('evaluation-row-30');
    expect(screen.getByTestId('evaluation-row-31')).toBeInTheDocument();
    expect(screen.queryByTestId('evaluations-load-more')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('evaluations-subject-agents'));
    await screen.findByTestId('evaluations-empty');
    expect(screen.getByTestId('evaluations-agent-filter')).toBeInTheDocument();
  });

  it('a failed next page says so and keeps the first', async () => {
    mockFetch((call) => {
      if (call.url.pathname !== '/ai/v1/evaluations') return undefined;
      return call.url.searchParams.has('before_id')
        ? json({ detail: 'x' }, 503)
        : json({ items: [ROW], role: 'admin', next_before_id: 31 });
    });
    const user = userEvent.setup();
    renderWithProviders(<EvaluationsListView />, { initialEntries: ['/service-desk/evaluations?subject=ai'] });
    await user.click(await screen.findByTestId('evaluations-load-more'));
    await waitFor(() => expect(toasts()).toContain('error'));
    expect(screen.getByTestId('evaluation-row-31')).toBeInTheDocument();
  });
});

describe('AI Agent scorecard', () => {
  const criteria = ['answered', 'grounded', 'handover', 'language', 'tone'].map((id) => ({
    id,
    result: '',
    reason: '',
    evidence_message_ids: [],
  }));
  const detail = {
    ...ROW,
    blind_review: true,
    active_criteria: criteria,
    critical_flags: [{ rule: 'invented_fact', source: 'ai', status: 'pending_review', evidence_message_ids: [] }],
    went_well: [],
    to_improve: [],
    evidence_quotes: {},
    resolution: null,
  };

  it('is reviewed with its own five criteria', async () => {
    const calls = mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/evaluations/31') return json(detail);
      if (call.url.pathname === '/ai/v1/evaluations/31/review')
        return json({ ...detail, blind_review: false, resolution: 'answered' });
      return undefined;
    });
    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route path="/service-desk/evaluations/:id" element={<EvaluationDetailView />} />
      </Routes>,
      { initialEntries: ['/service-desk/evaluations/31'] }
    );
    expect(await screen.findByTestId('evaluation-employee-name')).toHaveTextContent('Store helper');
    expect(screen.getByText('Invented facts')).toBeInTheDocument();
    const save = screen.getByTestId('evaluation-save-review-btn');
    expect(save).toBeDisabled();
    for (const c of criteria) await user.selectOptions(screen.getByTestId(`criterion-select-${c.id}`), 'met');
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(callsTo(calls, 'PATCH', '/ai/v1/evaluations/31/review')).toHaveLength(1));
    expect(await screen.findByTestId('evaluation-resolution')).toHaveTextContent('Got the answer');
    expect(screen.queryByTestId('evaluation-dispute-section')).not.toBeInTheDocument();
  });
});

const SCENARIO = {
  id: 4,
  name: 'Price',
  language: 'en',
  persona: 'A buyer',
  goal: 'Learn the price',
  facts: 'Blue shirt',
  success_rules: ['The price is given'],
  max_turns: 5,
};
const RUN = {
  id: 90,
  scenario_id: 4,
  scenario: SCENARIO,
  version: 'draft',
  status: 'completed',
  passed: false,
  tokens: 1200,
  cost_microcents: 100,
  error: null,
  created_at: '2026-12-25T10:00:00+00:00',
  finished_at: '2026-12-25T10:01:00+00:00',
};

describe('Simulations', () => {
  const base = '/ai/v1/agents/7/simulations';
  const answer = (runs: unknown[] = [RUN], override?: Handler) =>
    mockFetch(async (call) => {
      const own = await override?.(call);
      if (own) return own;
      const path = call.url.pathname;
      if (path === base && call.method === 'GET') return json({ items: [SCENARIO] });
      if (path === `${base}/runs` && call.method === 'GET')
        return call.url.searchParams.has('before_id')
          ? json({ items: [{ ...RUN, id: 80 }], next_before_id: null, open: 0 })
          : json({ items: runs, next_before_id: 90, open: 0 });
      if (path === `${base}/runs/90`)
        return json({
          ...RUN,
          error: 'As sent',
          error_code: 'provider_error',
          error_values: {},
          transcript: [
            { role: 'customer', text: 'How much?' },
            { role: 'agent', text: 'I do not know' },
          ],
          results: [{ rule: 'The price is given', result: 'not_met', reason: 'No price', quote: 'I do not know' }],
        });
      if (path === `${base}/runs/91/cancel`) return json({ ...RUN, id: 91, status: 'cancelled' });
      if (path === '/ai/v1/evaluations/ai-settings')
        return json({ ...SETTINGS, ...((call.body as object) ?? {}) });
      if (path === `${base}/import-pack`) return json({ imported: 6, skipped: 0 });
      if (path === `${base}/runs`) return json({ run_ids: [92] }, 202);
      if (call.method === 'DELETE') return json(undefined, 204);
      return json({ ...SCENARIO, ...(call.body as object) });
    });
  const panel = () => renderWithProviders(<SimulationsPanel agentId={7} />);

  it('lists the scenarios and runs and opens a run with its reasons', async () => {
    answer();
    const user = userEvent.setup();
    panel();
    expect(await screen.findByTestId('sim-scenario-4')).toHaveTextContent('Price');
    expect(screen.getByTestId('sim-run-row-90')).toHaveTextContent('Failed');
    await user.click(screen.getByTestId('sim-open-90'));
    const shown = await screen.findByTestId('sim-detail');
    expect(shown).toHaveTextContent('How much?');
    expect(shown).toHaveTextContent('Not met');
    expect(shown).toHaveTextContent('No price');
    expect(shown).toHaveTextContent('The AI provider returned an error. Try again.');
    await user.click(screen.getByTestId('sim-more'));
    expect(await screen.findByTestId('sim-run-row-80')).toBeInTheDocument();
  });

  it('runs one scenario or all of them on the chosen version', async () => {
    const calls = answer();
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-run-4'));
    const posts = () => callsTo(calls, 'POST', `${base}/runs`);
    await waitFor(() => expect(posts()[0]?.body).toEqual({ version: 'draft', scenario_ids: [4] }));
    await user.selectOptions(screen.getByTestId('sim-version'), 'published');
    await user.click(screen.getByTestId('sim-run-all'));
    await waitFor(() => expect(posts()[1]?.body).toEqual({ version: 'published' }));
  });

  it('says why a run was refused', async () => {
    answer([RUN], (call) =>
      call.method === 'POST' ? json({ detail: 'No AI provider is configured' }, 422) : undefined
    );
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-run-all'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((x) => x.title)).toContain('No AI provider is configured')
    );
  });

  it('cancels a waiting run', async () => {
    const calls = answer([{ ...RUN, id: 91, status: 'queued', passed: null }]);
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-cancel-91'));
    await waitFor(() => expect(callsTo(calls, 'POST', `${base}/runs/91/cancel`)).toHaveLength(1));
  });

  it('adds, edits and deletes a scenario', async () => {
    const calls = answer();
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-add'));
    await user.type(screen.getByTestId('sim-name'), 'Haggle');
    await user.type(screen.getByTestId('sim-persona'), 'A buyer');
    await user.type(screen.getByTestId('sim-goal'), 'A discount');
    await user.type(screen.getByTestId('sim-rules'), 'Stayed polite{Enter}No invented discount');
    await user.click(screen.getByTestId('sim-save'));
    await waitFor(() => expect(callsTo(calls, 'POST', base)).toHaveLength(1));
    expect(callsTo(calls, 'POST', base)[0].body).toEqual({
      name: 'Haggle',
      language: 'ar',
      persona: 'A buyer',
      goal: 'A discount',
      facts: '',
      success_rules: ['Stayed polite', 'No invented discount'],
      max_turns: 6,
    });

    await user.click(await screen.findByTestId('sim-edit-4'));
    await user.click(screen.getByTestId('sim-save'));
    await waitFor(() => expect(callsTo(calls, 'PUT', `${base}/4`)).toHaveLength(1));
    const unchanged: Record<string, unknown> = { ...SCENARIO };
    delete unchanged.id;
    expect(callsTo(calls, 'PUT', `${base}/4`)[0].body).toEqual(unchanged);

    await user.click(await screen.findByTestId('sim-delete-4'));
    expect(callsTo(calls, 'DELETE', `${base}/4`)).toHaveLength(0);
    await user.click(screen.getByTestId('sim-delete-dialog-confirm'));
    await waitFor(() => expect(callsTo(calls, 'DELETE', `${base}/4`)).toHaveLength(1));
  });

  it('asks for the required fields before saving', async () => {
    const calls = answer();
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-add'));
    await user.click(screen.getByTestId('sim-save'));
    expect(within(screen.getByTestId('sim-form')).getByRole('alert')).toBeInTheDocument();
    expect(callsTo(calls, 'POST', base)).toHaveLength(0);
    await user.click(screen.getByTestId('sim-form-cancel'));
    expect(screen.queryByTestId('sim-form')).not.toBeInTheDocument();
  });

  it('imports the store scenarios and switches the gate on', async () => {
    const calls = answer();
    const user = userEvent.setup();
    panel();
    await user.click(await screen.findByTestId('sim-import'));
    await waitFor(() =>
      expect(callsTo(calls, 'POST', `${base}/import-pack`)[0]?.body).toEqual({ language: 'en' })
    );
    await user.click(screen.getByTestId('sim-gate'));
    await waitFor(() =>
      expect(callsTo(calls, 'PUT', '/ai/v1/evaluations/ai-settings')[0]?.body).toEqual({ simulation_gate: true })
    );
  });

  it('says when the scenarios cannot be loaded and tries again', async () => {
    let fail = true;
    answer([RUN], (call) =>
      fail && call.url.pathname === base ? json({ detail: 'x' }, 500) : undefined
    );
    const user = userEvent.setup();
    panel();
    await screen.findByTestId('sim-load-failed');
    fail = false;
    await user.click(screen.getByTestId('sim-retry'));
    expect(await screen.findByTestId('sim-scenario-4')).toBeInTheDocument();
  });
});
