import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { EvaluationsListView } from '@/modules/evaluations/EvaluationsListView';
import { EvaluationDetailView } from '@/modules/evaluations/EvaluationDetailView';
import { useAuthStore } from '@/stores/auth.store';
import type { EvaluationDetail, EvaluationSummary } from '@/app/aiApi';

const SAMPLE_DETAIL: EvaluationDetail = {
  id: 41,
  conversation_id: 501,
  display_id: 10501,
  agent_user_id: 201,
  is_own: true,
  blind_review: false,
  rubric_version: 'v1',
  status: 'released',
  effective_score: 88.5,
  released_at: '2026-12-23T08:00:00Z',
  dispute_status: null,
  created_at: '2026-12-23T02:00:00Z',
  active_criteria: [
    { id: 'greeting', result: 'met', reason: 'Warm greeting', evidence_message_ids: [11] },
  ],
  critical_flags: [],
  went_well: [{ text: 'Polite opening', evidence_message_ids: [11] }],
  to_improve: [
    { text: 'Confirm next step', suggestion: 'State timeframe', evidence_message_ids: [11] },
  ],
  evidence_quotes: {
    '11': { id: 11, role: 'scored_agent', content: 'Welcome! How can I help you today?' },
  },
  dispute_comment: null,
  disputed_at: null,
  dispute_resolution_note: null,
};

const UNCALIBRATED_SUMMARY: EvaluationSummary = {
  rubric_version: 'v1',
  calibrated: false,
  scores_hidden: true,
  human_reviewed_count: 12,
  required_reviewed_count: 20,
  agreement_pct: 91.2,
  required_agreement_pct: 80,
  pending_review_count: 3,
  released_count: 12,
  open_disputes_count: 0,
  average_score: null,
  by_criterion: [],
  by_agent: [],
};

describe('Q4 AI Evaluations UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
  });

  it('hides aggregate scores until calibrated and displays employee names in the list (E7)', async () => {
    useAuthStore.setState({ role: 'supervisor', selectedWorkspaceId: 1 });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/workspace-members')) {
        return new Response(
          JSON.stringify({ members: [{ user_id: 201, name: 'Nadia Fouad', email: 'nadia@demo.test' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/evaluations/summary')) {
        return new Response(JSON.stringify(UNCALIBRATED_SUMMARY), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          items: [{ ...SAMPLE_DETAIL, is_own: false, blind_review: true, effective_score: null }],
          role: 'supervisor',
          calibrated: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/service-desk/evaluations']}>
          <EvaluationsListView />
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('calibration-reviewed-count')).toHaveTextContent('12 / 20');
    expect(screen.getByTestId('calibration-average-score')).toHaveTextContent(
      'Hidden until calibrated'
    );
    expect(screen.getByTestId('evaluation-open-41')).toHaveTextContent('Nadia Fouad');
    expect(screen.getByTestId('evaluation-conv-link-41')).toHaveAttribute(
      'href',
      '/service-desk/inbox?conversation=501'
    );
  });

  it('E2: saves unsaved select changes before releasing when supervisor clicks Release', async () => {
    useAuthStore.setState({ role: 'supervisor', selectedWorkspaceId: 1 });
    const user = userEvent.setup();
    const calls: string[] = [];
    const postCalDetail: EvaluationDetail = {
      ...SAMPLE_DETAIL,
      is_own: false,
      blind_review: false,
      status: 'pending_review',
      ai_criteria: [
        { id: 'greeting', result: 'met', reason: 'Warm greeting', evidence_message_ids: [11] },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/workspace-members')) {
        return new Response(
          JSON.stringify({ members: [{ user_id: 201, name: 'Nadia Fouad', email: 'nadia@demo.test' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/review') && init?.method === 'PATCH') {
        calls.push('PATCH /review');
        return new Response(
          JSON.stringify({
            ...postCalDetail,
            active_criteria: [{ id: 'greeting', result: 'not_met', reason: '', evidence_message_ids: [11] }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/release') && init?.method === 'POST') {
        calls.push('POST /release');
        return new Response(
          JSON.stringify({
            ...postCalDetail,
            status: 'released',
            active_criteria: [{ id: 'greeting', result: 'not_met', reason: '', evidence_message_ids: [11] }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(postCalDetail), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/service-desk/evaluations/41']}>
          <Routes>
            <Route path="/service-desk/evaluations/:id" element={<EvaluationDetailView />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    );

    const select = await screen.findByTestId('criterion-select-greeting');
    await user.selectOptions(select, 'not_met');
    await user.click(screen.getByTestId('evaluation-release-btn'));

    await waitFor(() => expect(calls).toEqual(['PATCH /review', 'POST /release']));
  });

  it('blocks an agent from opening another employee evaluation by direct URL', async () => {
    useAuthStore.setState({
      role: 'agent',
      selectedWorkspaceId: 1,
      user: {
        id: 201,
        chatwoot_user_id: 201,
        name: 'Nadia Fouad',
        email: 'nadia@demo.test',
        initials: 'NF',
        role: 'agent',
        preferred_locale: 'en',
      },
    });
    let membersCalled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('/workspace-members')) {
        membersCalled = true;
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ detail: 'Evaluation not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/service-desk/evaluations/999']}>
          <Routes>
            <Route path="/service-desk/evaluations/:id" element={<EvaluationDetailView />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('evaluation-not-found')).toBeInTheDocument();
    expect(screen.queryByTestId('evaluation-detail-view')).not.toBeInTheDocument();
    expect(membersCalled).toBe(false);
  });

  it('B0: agent sees own name from profile without calling /workspace-members (which returns 403) and can submit a dispute', async () => {
    useAuthStore.setState({
      role: 'agent',
      selectedWorkspaceId: 1,
      user: {
        id: 201,
        chatwoot_user_id: 201,
        name: 'Nadia Fouad',
        email: 'nadia@demo.test',
        initials: 'NF',
        role: 'agent',
        preferred_locale: 'en',
      },
    });
    const user = userEvent.setup();
    let disputed = false;
    let membersCalled = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/workspace-members')) {
        membersCalled = true;
        return new Response(JSON.stringify({ error: 'Forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/dispute') && init?.method === 'POST') {
        disputed = true;
        return new Response(
          JSON.stringify({
            ...SAMPLE_DETAIL,
            dispute_status: 'open',
            dispute_comment: 'I already sent the tracking link earlier',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(SAMPLE_DETAIL), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/service-desk/evaluations/41']}>
          <Routes>
            <Route path="/service-desk/evaluations/:id" element={<EvaluationDetailView />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('evaluation-effective-score')).toHaveTextContent('88.5%');
    expect(screen.getByTestId('evaluation-employee-name')).toHaveTextContent('Nadia Fouad');
    expect(membersCalled).toBe(false);
    expect(screen.queryByTestId('evaluation-release-btn')).not.toBeInTheDocument();

    await user.type(
      screen.getByTestId('evaluation-dispute-input'),
      'I already sent the tracking link earlier'
    );
    await user.click(screen.getByTestId('evaluation-dispute-submit'));

    await waitFor(() => expect(disputed).toBe(true));
    expect(await screen.findByText('Dispute open')).toBeInTheDocument();
  });

  it('B0: shows Calibration badge and InfoTip instead of yellow banner during blind review', async () => {
    useAuthStore.setState({ role: 'supervisor', selectedWorkspaceId: 1 });
    const blindDetail: EvaluationDetail = {
      ...SAMPLE_DETAIL,
      is_own: false,
      blind_review: true,
      status: 'pending_review',
      effective_score: null,
      active_criteria: [
        { id: 'greeting', result: '', reason: '', evidence_message_ids: [] },
      ],
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/workspace-members')) {
        return new Response(
          JSON.stringify({ members: [{ user_id: 201, name: 'Nadia Fouad', email: 'nadia@demo.test' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(blindDetail), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/service-desk/evaluations/41']}>
          <Routes>
            <Route path="/service-desk/evaluations/:id" element={<EvaluationDetailView />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('blind-review-badge')).toHaveTextContent('Calibration');
    expect(screen.getByTestId('blind-review-info')).toBeInTheDocument();
    expect(screen.queryByTestId('blind-review-banner')).not.toBeInTheDocument();
  });
});
