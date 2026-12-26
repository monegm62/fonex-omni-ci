import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { AgentAssistCard } from '@/modules/inbox/AgentAssistCard';
import { WebSearchCard } from '@/modules/inbox/WebSearchCard';
import { LivechatSettingsView } from '@/modules/livechat/LivechatSettingsView';
import { useAuthStore } from '@/stores/auth.store';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

describe('Q2 — Web search cards and Livechat settings', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it('shows Search the web button only on no_source when enabled and supported', async () => {
    const user = userEvent.setup();
    const onWebSearch = vi.fn();
    renderWithI18n(
      <AgentAssistCard
        suggestion={null}
        loading={false}
        notice="no_source"
        feedback={null}
        onInsert={vi.fn()}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
        onFeedback={vi.fn()}
        canWebSearch={true}
        onWebSearch={onWebSearch}
      />
    );
    await user.click(screen.getByTestId('assist-web-search-btn'));
    expect(onWebSearch).toHaveBeenCalledTimes(1);
  });

  it('hides Search the web button when disabled or not no_source', () => {
    const { rerender } = renderWithI18n(
      <AgentAssistCard
        suggestion={null}
        loading={false}
        notice="no_source"
        feedback={null}
        onInsert={vi.fn()}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
        onFeedback={vi.fn()}
        canWebSearch={false}
        onWebSearch={vi.fn()}
      />
    );
    expect(screen.queryByTestId('assist-web-search-btn')).not.toBeInTheDocument();

    rerender(
      <I18nextProvider i18n={i18n}>
        <AgentAssistCard
          suggestion={null}
          loading={false}
          notice="error"
          feedback={null}
          onInsert={vi.fn()}
          onRetry={vi.fn()}
          onDismiss={vi.fn()}
          onFeedback={vi.fn()}
          canWebSearch={true}
          onWebSearch={vi.fn()}
        />
      </I18nextProvider>
    );
    expect(screen.queryByTestId('assist-web-search-btn')).not.toBeInTheDocument();
  });

  it('renders separate web result card with plain text, no Insert, external rel, and price warning', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    renderWithI18n(
      <WebSearchCard
        open={false}
        query="HDMI cable specs"
        preparing={false}
        searching={false}
        result={{
          id: 9,
          query: 'HDMI cable specs',
          answer: 'Typical price 250 EGP for certified cables.',
          sources: [{ url: 'https://docs.example.org/hdmi', title: 'HDMI', domain: 'docs.example.org', page_age: 'May 2026' }],
          contains_price: true,
          created_at: '2026-12-23T12:00:00Z',
        }}
        notice={null}
        onQueryChange={vi.fn()}
        onSubmit={vi.fn()}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByTestId('web-search-card')).toHaveTextContent('From the web, not from your Knowledge Base');
    expect(screen.getByTestId('web-search-price-warning')).toHaveTextContent("Not our company's price");
    const link = screen.getByTestId('web-search-source-link');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('docs.example.org');
    expect(screen.queryByTestId('assist-insert')).not.toBeInTheDocument();
    expect(screen.queryByText('Insert')).not.toBeInTheDocument();

    const copyBtn = screen.getByTestId('web-search-copy-btn');
    expect(copyBtn).toHaveTextContent('Copy');
    await user.click(copyBtn);
    expect(writeText).toHaveBeenCalledWith('Typical price 250 EGP for certified cables.');
    expect(copyBtn).toHaveTextContent('Copied');
  });

  it('disables Search the web switch on Livechat settings when provider is unsupported', async () => {
    const getLivechatSettings = vi.fn().mockResolvedValue({
      livechat_settings: {
        agent_disconnect_timeout_sec: 0,
        livechat_history_duration_min: 1440,
        show_metadata: false,
        show_aggregated_sessions: false,
        show_all_filters: true,
        filter_by_assigned_workgroup: false,
        default_handover_timeout_sec: 60,
        agent_assist_enabled: true,
        voice_note_transcription_enabled: false,
        mask_personal_data_enabled: true,
        mask_card_numbers_enabled: true,
        web_search_enabled: false,
        web_search_allowed_domains: [],
        customer_sentiment_enabled: false,
      },
      not_ready_reasons: [],
      labels: [],
    });
    const updateLivechatSettings = vi.fn();
    useAuthStore.setState({
      role: 'admin',
      api: { ...useAuthStore.getState().api, getLivechatSettings, updateLivechatSettings } as never,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ enabled: false, supported: false, allowed_domains_count: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    renderWithI18n(<LivechatSettingsView />);
    await waitFor(() => expect(getLivechatSettings).toHaveBeenCalled());
    expect(screen.getByTestId('toggle-web-search')).toBeDisabled();
    expect(screen.getByTestId('toggle-customer-sentiment')).not.toBeDisabled();
  });
});
