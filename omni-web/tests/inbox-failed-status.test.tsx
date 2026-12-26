/**
 * A reply the provider refused must not look sent: warning label with the
 * provider's reason in an (i), updated live from `message.updated`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';

const REASON = '(#131030) Recipient phone number not in allowed list';

const conversation = {
  id: 77,
  // The cable names a conversation by its display id, not the database id.
  display_id: 3,
  channel: { id: 3, inbox_id: 3, name: 'WhatsApp', kind: 'whatsapp' },
  social_comments: [],
} as unknown as InboxConversationDetail;

function message(overrides: Partial<InboxMessageItem>): InboxMessageItem {
  return {
    id: 1,
    conversation_id: 77,
    content: 'Hello',
    message_type: 'outgoing',
    mode: 'message',
    private: false,
    status: 'sent',
    external_error: null,
    sender_type: 'User',
    sender_id: 5,
    sender_name: 'Demo Agent',
    sender_initials: 'DA',
    content_attributes: {},
    template_params: null,
    attachments: [],
    created_at: '2026-12-18T09:05:00Z',
    ...overrides,
  };
}

function show(messages: InboxMessageItem[]) {
  useInboxStore.setState({
    selectedId: 77,
    detailLoading: false,
    activeConversation: conversation,
    messages,
    events: [],
  });
  return renderWithProviders(<InboxMessageTimeline />);
}

function cableUpdate(status: string, contentAttributes: Record<string, unknown> = {}, id = 1) {
  act(() => {
    useInboxStore.getState().handleCableEvent('message.updated', {
      id,
      conversation_id: 3,
      message_type: 1,
      content: 'Hello',
      status,
      content_attributes: contentAttributes,
    });
  });
}

describe('Delivery status of an outgoing message', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    useInboxStore.getState().reset();
    if (i18n.language !== 'en') {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('shows a private message of an unknown mode as a note, never as sent (review 2026-12-26, B2)', () => {
    const mode = 'handover_summary' as unknown as InboxMessageItem['mode'];
    show([message({ private: true, mode, content: 'Wants a refund' })]);

    const bubble = screen.getByTestId('message-bubble-note');
    expect(within(bubble).getByText(i18n.t('inbox.composerTabs.note'))).toBeInTheDocument();
    expect(within(bubble).queryByTestId('message-tick')).not.toBeInTheDocument();
  });

  it('shows "Failed to send" and no tick, with the provider reason behind (i)', async () => {
    show([message({ status: 'failed', external_error: REASON })]);

    expect(screen.getByTestId('message-failed')).toHaveTextContent('Failed to send');
    expect(screen.queryByTestId('message-tick')).not.toBeInTheDocument();
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();

    await userEvent.hover(screen.getByRole('button', { name: REASON }));
    expect(screen.getByRole('tooltip')).toHaveTextContent(REASON);
  });

  it('has no (i) when the provider gave no reason', () => {
    show([message({ status: 'failed' })]);
    expect(screen.getByTestId('message-failed')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('marks a failed template message too', () => {
    show([message({ status: 'failed', mode: 'template', message_type: 'template' })]);
    expect(screen.getByTestId('message-failed')).toBeInTheDocument();
  });

  it('says it in Arabic', async () => {
    await act(async () => {
      await i18n.changeLanguage('ar');
    });
    show([message({ status: 'failed' })]);
    expect(screen.getByTestId('message-failed')).toHaveTextContent('تعذّر الإرسال');
  });

  it.each([
    ['sent', 'single'],
    ['delivered', 'double'],
    ['read', 'double'],
  ])('shows a %s message with a %s tick and no warning', (status, tick) => {
    show([message({ status })]);
    expect(screen.getByTestId('message-tick')).toHaveAttribute('data-tick', tick);
    expect(screen.queryByTestId('message-failed')).not.toBeInTheDocument();
  });

  it.each(['delivered', 'read'])('turns into two ticks live when %s', (status) => {
    show([message({})]);
    cableUpdate(status);
    expect(screen.getByTestId('message-tick')).toHaveAttribute('data-tick', 'double');
  });

  it('turns into a failure live, with the reason', () => {
    show([message({})]);
    cableUpdate('failed', { external_error: REASON });

    expect(screen.getByTestId('message-failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: REASON })).toBeInTheDocument();
  });

  it('refetches when the failure arrives before the sent message is listed', async () => {
    const get = vi.spyOn(useAuthStore.getState().api, 'getInboxConversation').mockResolvedValue({
      conversation,
      messages: [message({ id: 2, status: 'failed', external_error: REASON })],
      events: [],
    });
    show([message({})]);
    cableUpdate('failed', { external_error: REASON }, 2);

    await waitFor(() => expect(screen.getByTestId('message-failed')).toBeInTheDocument());
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not refetch for a receipt of an older message that is not loaded', () => {
    const get = vi.spyOn(useAuthStore.getState().api, 'getInboxConversation');
    show([message({ id: 9 })]);
    cableUpdate('failed', {}, 2);
    cableUpdate('read', {}, 12);
    expect(get).not.toHaveBeenCalled();
  });

  it('shows a code of the server, on a message or as a note, in the language of the reader', async () => {
    await i18n.changeLanguage('ar');
    show([
      message({ status: 'failed', external_error: 'meta_no_answer' }),
      message({
        id: 2, mode: 'note', private: true, content: 'Meta refused an automatic message. The conversation was handed over.',
        content_attributes: { omni_notice: 'meta_refused' },
      }),
    ]);
    expect(screen.getByText('رفضت Meta رسالة تلقائية. تم تحويل المحادثة.')).toBeInTheDocument();
    await userEvent.setup().hover(within(screen.getByTestId('message-failed')).getByRole('button'));
    expect(await screen.findByText(/قد تكون الرسالة وصلت/)).toBeInTheDocument();
    await i18n.changeLanguage('en');
  });
});
