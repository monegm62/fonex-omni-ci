import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { setAppLocale } from '@/app/i18n';
import type { InboxConversationDetail, InboxMessageItem, MentionableMember } from '@/app/api';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { InboxComposer } from '@/modules/inbox/InboxComposer';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { mentionQuery, splitMentions, withMentions } from '@/modules/inbox/mentions';
import { TYPING_REPEAT_MS } from '@/modules/inbox/useTypingSignal';
import { useAuthStore } from '@/stores/auth.store';
import { TYPING_EXPIRES_MS, useInboxStore } from '@/stores/inbox.store';
import { useMentionsStore } from '@/stores/mentions.store';
import { renderWithProviders } from './renderWithProviders';

const MONA: MentionableMember = { id: 7, name: 'Mona', initials: 'M' };
const MONA_ADEL: MentionableMember = { id: 8, name: 'Mona Adel (Sales)', initials: 'MA' };
const OMAR: MentionableMember = { id: 9, name: 'عمر علي', initials: 'ع' };

const api = {
  listMentionable: vi.fn(),
  signalTyping: vi.fn(),
  listMentions: vi.fn(),
  markMentionRead: vi.fn(),
  listAdminAlerts: vi.fn(),
};

function openConversation(overrides: Partial<InboxConversationDetail> = {}, messages: InboxMessageItem[] = []) {
  useInboxStore.setState({
    activeConversation: {
      id: 501, display_id: 42, status: 'open', can_reply: true, is_bot_handled: false,
      channel: { id: 10, inbox_id: 101, name: 'Acme Web', kind: 'webchat' },
      labels: [], read_only: false, investigate_mode: false, is_assignee: true, requires_join: false,
      can_join: false, can_whisper: true, can_note: true, can_write: true, social_comments: [],
      ...overrides,
    } as unknown as InboxConversationDetail,
    messages, events: [], labels: [], cannedResponses: [], typing: [],
  });
}

const NOOP = {
  onJoin: () => undefined,
  onUpdateLabels: () => undefined,
  onOpenTemplate: () => undefined,
  onOpenCannedManager: () => undefined,
};

beforeEach(() => {
  setAppLocale('en');
  vi.clearAllMocks();
  api.listMentionable.mockResolvedValue({ members: [MONA, MONA_ADEL, OMAR] });
  api.signalTyping.mockResolvedValue(undefined);
  api.listMentions.mockResolvedValue({ mentions: [], unread_count: 0 });
  api.markMentionRead.mockResolvedValue({ unread_count: 0 });
  api.listAdminAlerts.mockResolvedValue({ audit_logs: [] });
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, api);
  useAuthStore.setState({ role: 'agent', activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
  useMentionsStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('mention text', () => {
  it('stores the chosen people and shows their names', () => {
    const typed = '@Mona Adel (Sales) and @Mona, not @Monalisa. @عمر علي';
    const stored = withMentions(typed, [MONA, MONA_ADEL, OMAR]);
    expect(stored).toContain('[@Mona Adel (Sales)](mention://user/8/Mona%20Adel%20%28Sales%29)');
    expect(stored).toContain('[@Mona](mention://user/7/Mona), not @Monalisa.');
    expect(splitMentions(stored).map((p) => p.text).join('')).toBe(typed);
    expect(splitMentions(stored).filter((p) => p.mention).map((p) => p.text)).toEqual([
      '@Mona Adel (Sales)', '@Mona', '@عمر علي',
    ]);
  });

  it('leaves a name nobody chose as plain text', () => {
    expect(withMentions('@Mona hello', [])).toBe('@Mona hello');
  });

  it('reads what is typed after the last "@", but not an e-mail address', () => {
    expect(mentionQuery('ask @Mo')).toBe('mo');
    expect(mentionQuery('@')).toBe('');
    expect(mentionQuery('write to sales@acme')).toBeNull();
    expect(mentionQuery('@Mona done')).toBeNull();
  });
});

describe('mentioning in the composer', () => {
  it('offers people in a Note and sends the stored form', async () => {
    openConversation();
    const onSend = vi.fn();
    renderWithProviders(<InboxComposer {...NOOP} onSend={onSend} />);
    await userEvent.click(screen.getByTestId('composer-tab-note'));
    await userEvent.type(screen.getByTestId('composer-textarea'), 'please check @ade');
    await userEvent.click(await screen.findByRole('button', { name: /Mona Adel/ }));
    expect(screen.getByTestId('composer-textarea')).toHaveValue('please check @Mona Adel (Sales) ');
    expect(screen.queryByTestId('mention-popup')).not.toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'note',
        content: 'please check [@Mona Adel (Sales)](mention://user/8/Mona%20Adel%20%28Sales%29)',
      })
    );
    expect(api.listMentionable).toHaveBeenCalledTimes(1);
  });

  it('takes the first name with Enter instead of sending', async () => {
    openConversation();
    const onSend = vi.fn();
    renderWithProviders(<InboxComposer {...NOOP} onSend={onSend} />);
    await userEvent.click(screen.getByTestId('composer-tab-whisper'));
    await userEvent.type(screen.getByTestId('composer-textarea'), '@mona');
    await screen.findByTestId('mention-popup');
    await userEvent.keyboard('{Enter}');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer-textarea')).toHaveValue('@Mona ');
  });

  it('never offers colleagues in a reply to the customer', async () => {
    openConversation();
    renderWithProviders(<InboxComposer {...NOOP} onSend={() => undefined} />);
    await userEvent.type(screen.getByTestId('composer-textarea'), 'hi @mo');
    expect(screen.queryByTestId('mention-popup')).not.toBeInTheDocument();
    expect(api.listMentionable).not.toHaveBeenCalled();
  });
});

describe('mentions in the timeline', () => {
  const message = (priv: boolean, content: string) =>
    ({
      id: priv ? 1 : 2, conversation_id: 501, content, private: priv, mode: priv ? 'note' : 'message',
      message_type: priv ? 'outgoing' : 'incoming', attachments: [], content_attributes: {},
      created_at: '2026-12-25T10:00:00Z', sender_name: 'Demo',
    }) as unknown as InboxMessageItem;

  it('shows the name in a note, and a customer text exactly as it came', () => {
    openConversation({}, [
      message(true, 'see [@Mona](mention://user/7/Mona)'),
      message(false, '[@Mona](mention://user/7/Mona)'),
    ]);
    renderWithProviders(<InboxMessageTimeline />);
    expect(screen.getAllByTestId('message-mention')).toHaveLength(1);
    expect(screen.getByTestId('message-mention')).toHaveTextContent('@Mona');
    expect(screen.getByText('[@Mona](mention://user/7/Mona)')).toBeInTheDocument();
  });
});

describe('who is typing', () => {
  const event = (typing: boolean, id = 501) =>
    act(() =>
      useInboxStore.getState().handleCableEvent('omni.conversation.typing', {
        id, conversation_id: 42, typing, user: { id: 7, name: 'Mona' },
      })
    );

  it('shows a colleague until they stop, or until the signal is too old', () => {
    vi.useFakeTimers();
    openConversation();
    renderWithProviders(<InboxComposer {...NOOP} onSend={() => undefined} />);
    event(true, 999);
    expect(screen.queryByTestId('typing-indicator')).not.toBeInTheDocument();
    event(true);
    expect(screen.getByTestId('typing-indicator')).toHaveTextContent('Mona is typing…');
    event(false);
    expect(screen.queryByTestId('typing-indicator')).not.toBeInTheDocument();
    event(true);
    act(() => vi.advanceTimersByTime(TYPING_EXPIRES_MS + 1));
    expect(screen.queryByTestId('typing-indicator')).not.toBeInTheDocument();
  });

  it('is told to colleagues at most once per interval, and ended by sending', async () => {
    openConversation();
    renderWithProviders(<InboxComposer {...NOOP} onSend={() => undefined} />);
    await userEvent.type(screen.getByTestId('composer-textarea'), 'hello');
    expect(api.signalTyping.mock.calls).toEqual([[501, { typing: true, mode: 'message' }]]);
    await userEvent.keyboard('{Enter}');
    expect(api.signalTyping.mock.calls).toEqual([
      [501, { typing: true, mode: 'message' }],
      [501, { typing: false, mode: 'message' }],
    ]);
    expect(TYPING_EXPIRES_MS).toBeGreaterThan(TYPING_REPEAT_MS);
  });
});

describe('mentions in the bell', () => {
  const ITEM = {
    id: 31, conversation_id: 501, display_id: 42, sender_name: 'Mona', read_at: null, created_at: '2026-12-25T10:00:00Z',
  };
  const open = () => {
    const router = createMemoryRouter([{ path: '*', element: <OmniTopbar /> }]);
    render(<RouterProvider router={router} />);
    return router;
  };

  it('counts them, names the sender, opens the conversation and marks it read', async () => {
    api.listMentions.mockResolvedValue({ mentions: [ITEM], unread_count: 1 });
    const router = open();
    expect(await screen.findByTestId('notifications-unread-badge')).toHaveTextContent('1');
    await userEvent.click(screen.getByTestId('topbar-notifications-btn'));
    const link = await screen.findByTestId('mention-31');
    expect(link).toHaveTextContent('You were mentioned');
    expect(link).toHaveTextContent('Mona mentioned you in a note');
    await userEvent.click(link);
    expect(api.markMentionRead).toHaveBeenCalledWith(31);
    expect(router.state.location.search).toBe('?display_id=42');
    await waitFor(() => expect(screen.queryByTestId('notifications-unread-badge')).not.toBeInTheDocument());
  });

  it('is updated by the live event, in Arabic too', async () => {
    setAppLocale('ar');
    open();
    await waitFor(() => expect(api.listMentions).toHaveBeenCalledTimes(1));
    api.listMentions.mockResolvedValue({ mentions: [ITEM], unread_count: 1 });
    act(() => useInboxStore.getState().handleCableEvent('omni.mention.created', { id: 501 }));
    expect(await screen.findByTestId('notifications-unread-badge')).toHaveTextContent('1');
    await userEvent.click(screen.getByTestId('topbar-notifications-btn'));
    expect(screen.getByText('إشارة إليك من Mona في ملاحظة')).toBeInTheDocument();
  });
});
