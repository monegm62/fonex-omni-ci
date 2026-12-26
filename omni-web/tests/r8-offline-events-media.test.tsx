/**
 * Work order R8 extras:
 *  X1 — confirm before going Offline with open conversations (409 flow);
 *  X2 — the `released` conversation event is worded from i18n;
 *  X3 — a text-less photo / video comment renders its media.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from './renderWithProviders';
import { i18n } from '@/app/i18n';
import {
  ApiError,
  openConversationsConflict,
  type AgentStateRecord,
  type InboxConversationDetail,
  type InboxConversationEventItem,
  type InboxMessageItem,
} from '@/app/api';
import { OmniUserMenu } from '@/components/shell/OmniUserMenu';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { conversationEventText } from '@/modules/inbox/conversationEvents';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useUiStore } from '@/stores/ui.store';

function agentState(state: AgentStateRecord['state']): AgentStateRecord {
  return {
    user_id: 1,
    state,
    not_ready_reason_id: null,
    not_ready_reason_name: null,
    since: '2026-12-18T08:00:00Z',
    duration_sec: 60,
    last_heartbeat_at: '2026-12-18T08:01:00Z',
    disconnected_at: null,
  };
}

function conflictError(count: number, listed: number): ApiError {
  return new ApiError(409, 'You still have open conversations', {
    error: 'open_conversations',
    message: 'You still have open conversations',
    open_conversations_count: count,
    conversations: Array.from({ length: listed }, (_, index) => ({
      id: 900 + index,
      display_id: 500 + index,
      contact_name: index === 1 ? null : `Visitor ${index + 1}`,
    })),
  });
}

function event(overrides: Partial<InboxConversationEventItem>): InboxConversationEventItem {
  return {
    id: 1,
    event_type: 'routing.assigned',
    summary: 'Routed to Billing Desk',
    actor_user_id: null,
    actor_name: null,
    metadata: {},
    occurred_at: '2026-12-18T09:00:00Z',
    ...overrides,
  };
}

function message(overrides: Partial<InboxMessageItem>): InboxMessageItem {
  return {
    id: 1,
    conversation_id: 77,
    content: '',
    message_type: 'incoming',
    mode: 'message',
    private: false,
    status: 'sent',
    external_error: null,
    sender_type: 'Contact',
    sender_id: 5,
    sender_name: 'Tariq Visitor',
    sender_initials: 'TV',
    content_attributes: {},
    template_params: null,
    attachments: [],
    created_at: '2026-12-18T09:05:00Z',
    ...overrides,
  };
}

function attachment(id: number, fileType: string, dataUrl: string | null, filename = '') {
  return {
    id,
    message_id: id,
    file_type: fileType,
    filename,
    content_type: fileType === 'image' ? 'image/jpeg' : 'video/mp4',
    byte_size: 1024,
    data_url: dataUrl,
    created_at: '2026-12-18T09:05:00Z',
  };
}

function showTimeline(options: {
  kind?: string;
  messages?: InboxMessageItem[];
  events?: InboxConversationEventItem[];
  socialComments?: InboxConversationDetail['social_comments'];
}) {
  useInboxStore.setState({
    selectedId: 77,
    detailLoading: false,
    activeConversation: {
      id: 77,
      channel: { id: 3, inbox_id: 3, name: 'Page comments', kind: options.kind ?? 'webchat' },
      social_comments: options.socialComments ?? [],
    } as unknown as InboxConversationDetail,
    messages: options.messages ?? [],
    events: options.events ?? [],
  });
  return renderWithProviders(<InboxMessageTimeline />);
}

describe('Work order R8 extras — offline confirmation, released event, comment media', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    if (i18n.language !== 'en') {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  // -------------------------------------------------------------------
  // X1
  // -------------------------------------------------------------------
  describe('X1 — confirm before going Offline', () => {
    function setupMenu() {
      useAuthStore.setState({
        initialized: true,
        isAuthenticated: true,
        role: 'agent',
        user: {
          id: 1,
          chatwoot_user_id: 1,
          name: 'Nadia Agent',
          email: 'nadia@demo.local',
          initials: 'NA',
          role: 'agent',
          preferred_locale: 'en',
        },
      });
      const api = useAuthStore.getState().api;
      vi.spyOn(api, 'getMyAgentState').mockResolvedValue({
        agent_state: agentState('ready'),
        not_ready_reasons: [],
        workgroups: [],
      });
      vi.spyOn(api, 'sendAgentHeartbeat').mockResolvedValue({
        agent_state: agentState('ready'),
        server_time: '2026-12-18T08:01:00Z',
      });
      const update = vi.spyOn(api, 'updateMyAgentState');
      return { api, update };
    }

    async function askToGoOffline(user: ReturnType<typeof userEvent.setup>) {
      renderWithProviders(<OmniUserMenu />);
      await waitFor(() =>
        expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'ready')
      );
      await user.click(screen.getByTestId('user-menu-trigger'));
      await user.click(screen.getByTestId('status-btn-offline'));
      return screen.findByRole('dialog');
    }

    it('lists the open conversations and, on Cancel, keeps the current state', async () => {
      const { update } = setupMenu();
      update.mockRejectedValueOnce(conflictError(23, 20));
      const user = userEvent.setup();
      const dialog = await askToGoOffline(user);

      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({ state: 'offline', not_ready_reason_id: null });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(dialog).toHaveAccessibleName('You have 23 open conversations');
      expect(dialog).toHaveTextContent(
        'If you go offline, they go back to the queue to be assigned to another agent.'
      );
      const items = within(screen.getByTestId('offline-confirm-list')).getAllByRole('listitem');
      expect(items).toHaveLength(20);
      expect(items[0]).toHaveTextContent('#500');
      expect(items[0]).toHaveTextContent('Visitor 1');
      expect(items[1]).toHaveTextContent('#501');
      expect(items[1]).toHaveTextContent('Unknown contact');
      expect(screen.getByTestId('offline-confirm-more')).toHaveTextContent('and 3 more');
      // No error toast: this is a question, not a failure.
      expect(useUiStore.getState().toasts.some((toast) => toast.type === 'error')).toBe(false);

      // Proper modal: focus starts inside on Cancel and cannot leave by Tab.
      expect(screen.getByTestId('offline-confirm-cancel')).toHaveFocus();
      await user.tab();
      await user.tab();
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);

      await user.click(screen.getByTestId('offline-confirm-cancel'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(update).toHaveBeenCalledTimes(1);
      expect(usePresenceStore.getState().state).toBe('ready');
      expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'ready');
      expect(screen.getByTestId('user-menu-trigger')).toHaveFocus();
    });

    it('Escape cancels and returns focus to the trigger', async () => {
      const { update } = setupMenu();
      update.mockRejectedValueOnce(conflictError(1, 1));
      const user = userEvent.setup();
      const dialog = await askToGoOffline(user);
      expect(dialog).toHaveAccessibleName('You have 1 open conversation');
      expect(screen.queryByTestId('offline-confirm-more')).not.toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(update).toHaveBeenCalledTimes(1);
      expect(usePresenceStore.getState().state).toBe('ready');
      expect(screen.getByTestId('user-menu-trigger')).toHaveFocus();
    });

    it('"Go offline" re-sends the same change with confirm_release', async () => {
      const { update } = setupMenu();
      update.mockRejectedValueOnce(conflictError(2, 2));
      update.mockResolvedValueOnce({ agent_state: agentState('offline'), workgroups: [] });
      const user = userEvent.setup();
      await askToGoOffline(user);

      await user.click(screen.getByRole('button', { name: 'Go offline' }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      expect(update).toHaveBeenLastCalledWith({
        state: 'offline',
        not_ready_reason_id: null,
        confirm_release: true,
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(usePresenceStore.getState().state).toBe('offline');
      expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'offline');
      expect(
        useUiStore.getState().toasts.some((toast) => toast.title === 'Status updated to Offline.')
      ).toBe(true);
      expect(screen.getByTestId('user-menu-trigger')).toHaveFocus();
    });

    it('keeps the state and reports it when the confirmed change fails; other errors never open the dialog', async () => {
      const { update } = setupMenu();
      update.mockRejectedValueOnce(conflictError(2, 2));
      update.mockRejectedValueOnce(new ApiError(500, 'boom'));
      const user = userEvent.setup();
      await askToGoOffline(user);
      await user.click(screen.getByTestId('offline-confirm-submit'));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(usePresenceStore.getState().state).toBe('ready');
      expect(
        useUiStore
          .getState()
          .toasts.some((toast) => toast.title === 'Could not update agent status.')
      ).toBe(true);

      // A 409 of another kind is a plain failure, not a confirmation.
      update.mockRejectedValueOnce(new ApiError(409, 'conflict', { error: 'stale_state' }));
      await user.click(screen.getByTestId('user-menu-trigger'));
      await user.click(screen.getByTestId('status-btn-offline'));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(3));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('shows the dialog in Arabic', async () => {
      const { update } = setupMenu();
      update.mockRejectedValueOnce(conflictError(23, 20));
      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      const dialog = await askToGoOffline(userEvent.setup());
      expect(dialog).toHaveAccessibleName('عدد محادثاتك المفتوحة: 23');
      expect(screen.getByTestId('offline-confirm-more')).toHaveTextContent('و3 أخرى');
      expect(screen.getByTestId('offline-confirm-submit')).toHaveTextContent(
        'الانتقال إلى غير متصل'
      );
    });

    it('reads the 409 body from the API and sends confirm_release in the PATCH', async () => {
      const body = {
        error: 'open_conversations',
        message: 'You still have open conversations',
        open_conversations_count: 2,
        conversations: [{ id: 9, display_id: 41, contact_name: 'Visitor' }],
      };
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => body,
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => ({ agent_state: agentState('offline'), workgroups: [] }),
        });
      vi.stubGlobal('fetch', fetchMock);
      try {
        const api = useAuthStore.getState().api;
        const failure = await api.updateMyAgentState({ state: 'offline' }).catch((err) => err);
        expect(failure).toBeInstanceOf(ApiError);
        expect(openConversationsConflict(failure)).toEqual(body);
        expect(openConversationsConflict(new ApiError(409, 'x'))).toBeNull();
        expect(openConversationsConflict(new ApiError(422, 'x', body))).toBeNull();
        expect(openConversationsConflict(new Error('x'))).toBeNull();
        // A body without the list still yields a usable conflict.
        expect(
          openConversationsConflict(new ApiError(409, 'fallback', { error: 'open_conversations' }))
        ).toEqual({
          error: 'open_conversations',
          message: 'fallback',
          open_conversations_count: 0,
          conversations: [],
        });

        await api.updateMyAgentState({ state: 'offline', confirm_release: true });
        const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
        expect(url.endsWith('/agent-state')).toBe(true);
        expect(init.method).toBe('PATCH');
        expect(JSON.parse(String(init.body))).toEqual({ state: 'offline', confirm_release: true });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // -------------------------------------------------------------------
  // X2
  // -------------------------------------------------------------------
  describe('X2 — "released" conversation event', () => {
    const t = (key: string, params?: Record<string, string | number>) =>
      i18n.t(key, params) as string;

    it('words the event from the actor name and the reason, in en and ar', async () => {
      const offline = event({
        id: 11,
        event_type: 'released',
        summary: 'Released to the queue: Nadia Agent went offline',
        actor_user_id: 2,
        actor_name: 'Nadia Agent',
        metadata: { user_id: 2, reason: 'offline' },
      });
      const disconnected = event({
        id: 12,
        event_type: 'released',
        summary: 'Released to the queue: Nadia Agent was disconnected',
        actor_name: 'Nadia Agent',
        metadata: { user_id: 2, reason: 'disconnected' },
        occurred_at: '2026-12-18T09:10:00Z',
      });
      const view = showTimeline({ events: [offline, disconnected] });
      const rows = screen.getAllByTestId('timeline-event-released');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent(
        'Nadia Agent went offline, the conversation went back to the queue'
      );
      expect(rows[1]).toHaveTextContent(
        'Nadia Agent was disconnected, the conversation went back to the queue'
      );
      // The untranslated server summary is not what is shown.
      expect(rows[0]).not.toHaveTextContent('Released to the queue');
      view.unmount();

      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      showTimeline({ events: [offline, disconnected] });
      const arabic = screen.getAllByTestId('timeline-event-released');
      expect(arabic[0]).toHaveTextContent('أصبح Nadia Agent غير متصل، وعادت المحادثة إلى الطابور');
      expect(arabic[1]).toHaveTextContent('انقطع اتصال Nadia Agent، وعادت المحادثة إلى الطابور');
    });

    it('never renders a raw key: missing actor, unknown reason and unknown event types', () => {
      expect(
        conversationEventText(
          event({ event_type: 'released', actor_name: null, metadata: { reason: 'offline' } }),
          t
        )
      ).toBe('The agent went offline, the conversation went back to the queue');
      expect(
        conversationEventText(
          event({ event_type: 'released', actor_name: 'Nadia Agent', metadata: { reason: 'new' } }),
          t
        )
      ).toBe('The conversation went back to the queue');
      expect(
        conversationEventText(event({ event_type: 'released', metadata: {} }), t)
      ).toBe('The conversation went back to the queue');
      // Known-to-the-server types keep the server summary.
      expect(conversationEventText(event({}), t)).toBe('Routed to Billing Desk');
      // A type we do not know, with no summary, gets a neutral sentence.
      const unknown = event({ id: 30, event_type: 'brand_new_type', summary: '' });
      expect(conversationEventText(unknown, t)).toBe('Conversation updated');

      showTimeline({ events: [unknown] });
      const row = screen.getByTestId('timeline-event-brand_new_type');
      expect(row).toHaveTextContent('Conversation updated');
      expect(row).not.toHaveTextContent('brand_new_type');
      expect(row).not.toHaveTextContent('inbox.events');
    });
  });

  // -------------------------------------------------------------------
  // X3
  // -------------------------------------------------------------------
  describe('X3 — photo / video comments without text', () => {
    it('renders a text-less image comment as the image, not an empty bubble', () => {
      showTimeline({
        kind: 'facebook_comments',
        messages: [
          message({
            id: 41,
            attachments: [attachment(1, 'image', 'https://cdn.example.test/photo-1.jpg')],
          }),
        ],
      });
      const bubble = screen.getByTestId('message-bubble-message');
      const image = within(bubble).getByRole('img', { name: 'Photo comment' });
      expect(image).toHaveAttribute('src', 'https://cdn.example.test/photo-1.jpg');
      expect(within(bubble).getByTestId('message-attachment-image')).toHaveAttribute(
        'href',
        'https://cdn.example.test/photo-1.jpg'
      );
      // No empty paragraph and no "no text" placeholder next to the photo.
      expect(bubble.querySelectorAll('p')).toHaveLength(0);
      expect(within(bubble).queryByTestId('message-no-content')).not.toBeInTheDocument();
    });

    it('renders a text-less video comment as a player plus a link', async () => {
      const view = showTimeline({
        kind: 'instagram_comments',
        messages: [
          message({
            id: 42,
            attachments: [attachment(2, 'video', 'https://cdn.example.test/clip.mp4')],
          }),
        ],
      });
      const bubble = screen.getByTestId('message-bubble-message');
      const video = within(bubble).getByLabelText('Video comment');
      expect(video.tagName).toBe('VIDEO');
      expect(video).toHaveAttribute('src', 'https://cdn.example.test/clip.mp4');
      expect(video).toHaveAttribute('controls');
      expect(within(bubble).getByRole('link', { name: 'Open video' })).toHaveAttribute(
        'href',
        'https://cdn.example.test/clip.mp4'
      );
      view.unmount();

      await act(async () => {
        await i18n.changeLanguage('ar');
      });
      showTimeline({
        kind: 'instagram_comments',
        messages: [
          message({
            id: 43,
            attachments: [attachment(3, 'image', 'https://cdn.example.test/photo-2.jpg')],
          }),
        ],
      });
      expect(screen.getByRole('img', { name: 'تعليق بصورة' })).toBeInTheDocument();
    });

    it('keeps text with media, labels non-comment photos, and never loads an unsafe URL', () => {
      showTimeline({
        kind: 'webchat',
        messages: [
          message({
            id: 44,
            content: 'Here is the receipt',
            attachments: [attachment(4, 'image', 'https://cdn.example.test/receipt.jpg', 'receipt.jpg')],
          }),
          message({
            id: 45,
            created_at: '2026-12-18T09:06:00Z',
            attachments: [
              attachment(5, 'image', 'javascript:alert(1)'),
              attachment(6, 'video', 'http://insecure.example.test/clip.mp4'),
              attachment(7, 'file', 'https://cdn.example.test/terms.pdf', 'terms.pdf'),
            ],
          }),
          message({ id: 46, created_at: '2026-12-18T09:07:00Z' }),
        ],
      });
      const bubbles = screen.getAllByTestId('message-bubble-message');
      expect(bubbles[0]).toHaveTextContent('Here is the receipt');
      expect(within(bubbles[0]).getByRole('img', { name: 'Photo' })).toBeInTheDocument();

      // Unsafe URLs are neither loaded nor linked: a labelled chip instead.
      expect(within(bubbles[1]).queryByRole('img')).not.toBeInTheDocument();
      expect(bubbles[1].querySelector('video')).toBeNull();
      expect(bubbles[1]).toHaveTextContent('Photo');
      expect(bubbles[1]).toHaveTextContent('Video');
      expect(within(bubbles[1]).getAllByRole('link')).toHaveLength(1);
      expect(within(bubbles[1]).getByRole('link', { name: 'terms.pdf' })).toHaveAttribute(
        'href',
        'https://cdn.example.test/terms.pdf'
      );

      // No text and no attachment at all: a placeholder, not an empty bubble.
      expect(within(bubbles[2]).getByTestId('message-no-content')).toHaveTextContent(
        'Message without text'
      );
    });

    it('shows a label instead of an empty line for a text-less comment in the context card', () => {
      showTimeline({
        kind: 'facebook_comments',
        socialComments: [
          {
            id: 1,
            platform: 'facebook',
            author_name: 'Tariq Visitor',
            body: '',
            is_hidden: false,
            is_deleted: false,
            replied_at: null,
            replied_dm_at: null,
          },
          {
            id: 2,
            platform: 'facebook',
            author_name: 'Mona Visitor',
            body: 'Is this available?',
            is_hidden: false,
            is_deleted: false,
            replied_at: null,
            replied_dm_at: null,
          },
        ],
      });
      const card = screen.getByTestId('social-comments-context');
      expect(card).toHaveTextContent('Photo or video comment');
      expect(card).toHaveTextContent('Is this available?');
    });
  });
});
