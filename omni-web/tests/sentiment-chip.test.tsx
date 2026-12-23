import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { SentimentChip } from '@/modules/inbox/SentimentChip';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { WebSearchCard } from '@/modules/inbox/WebSearchCard';
import { useInboxStore } from '@/stores/inbox.store';
import { useAuthStore } from '@/stores/auth.store';
import type { ConversationSentiment, InboxConversationDetail, InboxMessageItem } from '@/app/api';

const NEGATIVE: ConversationSentiment = {
  value: 'negative',
  source: 'ai',
  ai_sentiment: 'negative',
  human_sentiment: null,
  message_id: 101,
  evidence_message_ids: [101],
  evidence: [{ id: 101, content: 'My order still has not arrived after five days!' }],
};

function renderWithI18n(ui: React.ReactElement, lng = 'en') {
  void i18n.changeLanguage(lng);
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

afterEach(() => {
  cleanup();
  void i18n.changeLanguage('en');
  useInboxStore.getState().reset();
});

describe('SentimentChip', () => {
  it('renders nothing for null or unknown sentiment', () => {
    const { container, rerender } = renderWithI18n(<SentimentChip sentiment={null} />);
    expect(container).toBeEmptyDOMElement();

    rerender(
      <I18nextProvider i18n={i18n}>
        <SentimentChip
          sentiment={{
            value: 'unknown',
            source: 'ai',
            ai_sentiment: 'unknown',
            human_sentiment: null,
            message_id: 102,
            evidence_message_ids: [],
            evidence: [],
          }}
        />
      </I18nextProvider>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows icon and word, opens evidence popover, and lets agents correct sentiment', async () => {
    const onCorrect = vi.fn().mockResolvedValue(undefined);
    renderWithI18n(
      <SentimentChip sentiment={NEGATIVE} interactive canEdit onCorrect={onCorrect} />
    );

    const chip = screen.getByTestId('sentiment-chip');
    expect(chip).toHaveTextContent('Negative');
    expect(chip.querySelector('svg')).toBeTruthy();

    fireEvent.click(chip);
    const popover = screen.getByTestId('sentiment-popover');
    expect(popover).toHaveTextContent('Customer sentiment');
    expect(popover).toHaveTextContent('Evidence');
    expect(popover).toHaveTextContent('My order still has not arrived after five days!');

    fireEvent.click(screen.getByTestId('sentiment-override-positive'));
    await waitFor(() => {
      expect(onCorrect).toHaveBeenCalledWith('positive');
    });
  });

  it('keeps collaborators read-only without correction controls', () => {
    renderWithI18n(<SentimentChip sentiment={NEGATIVE} interactive canEdit={false} />);
    fireEvent.click(screen.getByTestId('sentiment-chip'));
    expect(screen.getByTestId('sentiment-popover')).toHaveTextContent(
      'My order still has not arrived after five days!'
    );
    expect(screen.queryByTestId('sentiment-override-positive')).not.toBeInTheDocument();
  });

  it('renders non-interactive span in list cards and Arabic labels in RTL', () => {
    const { container } = renderWithI18n(
      <SentimentChip sentiment={{ ...NEGATIVE, value: 'neutral' }} interactive={false} />,
      'ar'
    );
    expect(container.querySelector('button')).toBeNull();
    expect(screen.getByTestId('sentiment-chip')).toHaveTextContent('محايد');
  });

  it('updates active conversation and list card live on ActionCable event without polling', async () => {
    const baseConv = {
      id: 55,
      display_id: 550,
      status: 'open' as const,
      snoozed_until: null,
      priority: null,
      last_activity_at: '2026-12-23T12:00:00Z',
      created_at: '2026-12-23T11:00:00Z',
      unread_count: 0,
      can_reply: true,
      is_bot_handled: false,
      channel: { id: 1, inbox_id: 2, name: 'Support', kind: 'webchat' },
      workgroup: null,
      assignee: null,
      contact: null,
      labels: [],
      last_message: null,
      sentiment: NEGATIVE,
    };
    const updateSentiment = vi.fn().mockResolvedValue({
      sentiment: { ...NEGATIVE, value: 'positive', source: 'human', human_sentiment: 'positive' },
    });
    useAuthStore.setState({
      api: { ...useAuthStore.getState().api, updateConversationSentiment: updateSentiment } as never,
    });
    useInboxStore.setState({
      conversations: [baseConv],
      activeConversation: {
        ...baseConv,
        read_only: false,
        is_assignee: true,
        requires_join: false,
        can_join: false,
        can_whisper: true,
        can_write: true,
        queue_entry: null,
        social_comments: [],
      } as InboxConversationDetail,
    });

    const updated: ConversationSentiment = {
      value: 'positive',
      source: 'ai',
      ai_sentiment: 'positive',
      human_sentiment: null,
      message_id: 105,
      evidence_message_ids: [105],
      evidence: [{ id: 105, content: 'Thank you so much, solved!' }],
    };

    useInboxStore.getState().handleCableEvent('omni.conversation.sentiment_updated', {
      conversation_id: 550,
      id: 55,
      sentiment: updated,
    });

    expect(useInboxStore.getState().activeConversation?.sentiment?.value).toBe('positive');
    expect(useInboxStore.getState().conversations[0].sentiment?.value).toBe('positive');

    await useInboxStore.getState().updateActiveSentiment('positive');
    expect(updateSentiment).toHaveBeenCalledWith(55, 'positive');
    expect(useInboxStore.getState().activeConversation?.sentiment?.source).toBe('human');
  });

  it('does not reload the open chat or reset scroll position on sentiment event or web search card', () => {
    const getInboxConversation = vi.fn();
    useAuthStore.setState({
      api: { ...useAuthStore.getState().api, getInboxConversation } as never,
    });
    const baseConv = {
      id: 55,
      display_id: 550,
      status: 'open' as const,
      snoozed_until: null,
      priority: null,
      last_activity_at: '2026-12-23T12:00:00Z',
      created_at: '2026-12-23T11:00:00Z',
      unread_count: 0,
      can_reply: true,
      is_bot_handled: false,
      channel: { id: 1, inbox_id: 2, name: 'Support', kind: 'webchat' },
      workgroup: null,
      assignee: null,
      contact: null,
      labels: [],
      last_message: null,
      sentiment: NEGATIVE,
      read_only: false,
      is_assignee: true,
      requires_join: false,
      can_join: false,
      can_whisper: true,
      can_write: true,
      queue_entry: null,
      social_comments: [],
    } as InboxConversationDetail;
    const msg = {
      id: 101,
      conversation_id: 55,
      content: 'Old customer message',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      external_error: null,
      sender_type: 'Contact',
      sender_id: 1,
      sender_name: 'Demo',
      sender_initials: 'D',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-23T11:00:00Z',
    } as InboxMessageItem;

    useInboxStore.setState({
      selectedId: 55,
      detailLoading: false,
      conversations: [baseConv],
      activeConversation: baseConv,
      messages: [msg],
      events: [],
    });

    const { rerender } = renderWithI18n(
      <>
        <InboxMessageTimeline />
        <WebSearchCard
          open={false}
          query=""
          preparing={false}
          searching={false}
          result={null}
          notice={null}
          onQueryChange={vi.fn()}
          onSubmit={vi.fn()}
          onDismiss={vi.fn()}
        />
      </>
    );

    const timeline = screen.getByTestId('inbox-message-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { value: 1000, configurable: true });
    timeline.scrollTop = 120;

    // Live sentiment event arrives while scrolled up.
    act(() => {
      useInboxStore.getState().handleCableEvent('omni.conversation.sentiment_updated', {
        conversation_id: 550,
        id: 55,
        sentiment: { ...NEGATIVE, value: 'positive', ai_sentiment: 'positive' },
      });
    });

    // Web search result card opens below the timeline.
    rerender(
      <I18nextProvider i18n={i18n}>
        <InboxMessageTimeline />
        <WebSearchCard
          open
          query="USB-C PD wattage"
          preparing={false}
          searching={false}
          result={{
            id: 1,
            query: 'USB-C PD wattage',
            answer: 'Supports up to 240W.',
            sources: [{ url: 'https://docs.example.com/pd', title: 'Spec', domain: 'docs.example.com' }],
            contains_price: false,
            created_at: '2026-12-23T12:01:00Z',
          }}
          notice={null}
          onQueryChange={vi.fn()}
          onSubmit={vi.fn()}
          onDismiss={vi.fn()}
        />
      </I18nextProvider>
    );

    expect(getInboxConversation).not.toHaveBeenCalled();
    expect(timeline.scrollTop).toBe(120);
    expect(screen.getByTestId('web-search-answer')).toHaveTextContent('Supports up to 240W.');
  });
});
