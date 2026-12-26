import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { i18n, setAppLocale } from '@/app/i18n';
import { conversationEventText } from '@/modules/inbox/conversationEvents';
import { CsatRating } from '@/modules/inbox/CsatRating';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

const SETTINGS = {
  agent_disconnect_timeout_sec: 60,
  livechat_history_duration_min: 1440,
  show_metadata: false,
  show_aggregated_sessions: false,
  show_all_filters: true,
  filter_by_assigned_workgroup: false,
  default_handover_timeout_sec: 60,
  csat_survey_enabled: false,
  csat_agent_request_enabled: false,
};

function seed(role: 'admin' | 'supervisor') {
  useAuthStore.setState({
    accessToken: 'jwt-csat',
    initialized: true,
    isAuthenticated: true,
    role,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Survey Demo',
      email: 'survey@demo.local',
      initials: 'SD',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

function mockApi() {
  const patches: Array<Record<string, unknown>> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    if ((init?.method ?? 'GET') === 'PATCH') {
      patches.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    }
    return new Response(
      JSON.stringify({ livechat_settings: SETTINGS, not_ready_reasons: [], labels: [] }),
      { status: 200 },
    );
  });
  return patches;
}

describe('customer satisfaction survey', () => {
  beforeEach(() => {
    setAppLocale('en');
    vi.restoreAllMocks();
  });

  it('is an Admin switch, Off by default, sent only when changed', async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const toggle = await screen.findByTestId('toggle-csat-survey');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAccessibleName('Let customers rate agents');
    await user.click(toggle);
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ csat_survey_enabled: true });
  });

  it('has a switch for asking for an agent, which needs the survey', async () => {
    const user = userEvent.setup();
    seed('admin');
    const patches = mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    const toggle = await screen.findByTestId('toggle-csat-agent-request');
    expect(toggle).toHaveAccessibleName('Let unsatisfied customers talk to an agent');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeDisabled();
    await user.click(screen.getByTestId('toggle-csat-survey'));
    await user.click(toggle);
    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({ csat_survey_enabled: true, csat_agent_request_enabled: true });
  });

  it('says on the timeline that the customer asked for a person', () => {
    const event = {
      id: 2,
      event_type: 'reopened',
      summary: 'The customer asked for a person',
      actor_user_id: null,
      actor_name: null,
      metadata: { reason: 'asked_for_person' },
      occurred_at: '2026-01-01T00:00:00Z',
    };
    setAppLocale('ar');
    expect(conversationEventText(event, i18n.t)).toBe('طلب العميل التحدث إلى وكيل');
    expect(conversationEventText({ ...event, summary: 'Sara reopened', metadata: {} }, i18n.t)).toBe('Sara reopened');
  });

  it('is read-only for a Supervisor', async () => {
    seed('supervisor');
    mockApi();
    renderAppRouter(['/setup/livechat-settings']);

    expect(await screen.findByTestId('toggle-csat-survey')).toBeDisabled();
  });

  it('words the rating on the timeline and in Customer 360, in English and Arabic', () => {
    const event = {
      id: 1,
      event_type: 'csat_rated',
      summary: 'Customer rating: 😡 Not satisfied',
      actor_user_id: null,
      actor_name: null,
      metadata: { rating: 'not_satisfied' },
      occurred_at: '2026-01-01T00:00:00Z',
    };
    expect(conversationEventText(event, i18n.t)).toBe('Rating: 😡 Not satisfied');

    setAppLocale('ar');
    expect(conversationEventText(event, i18n.t)).toBe('التقييم: 😡 غير راضي');
    render(<CsatRating csat={{ rating: 'satisfied', comment: null }} />);
    expect(screen.getByTestId('profile-csat-rating')).toHaveTextContent('😍 راضي');
  });
});
