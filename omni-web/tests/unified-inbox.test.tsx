import { OmniAiClient } from '@/app/aiApi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { resetAllFeatureStores } from '@/stores/resetAllStores';
import { useInboxStore } from '@/stores/inbox.store';
import { urlBase64ToUint8Array, usePushStore } from '@/stores/push.store';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

function seedUser(role: 'admin' | 'supervisor' | 'agent' = 'supervisor') {
  useAuthStore.setState({
    accessToken: 'jwt-p3',
    initialized: true,
    isAuthenticated: true,
    role,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Supervisor Demo',
      email: 'supervisor@demo.local',
      initials: 'SD',
      role,
      preferred_locale: 'en',
      pubsub_token: 'demo-pubsub-token-123',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

function buildConversation(overrides: Record<string, unknown> = {}) {
  return {
    id: 501,
    display_id: 42,
    status: 'open',
    snoozed_until: null,
    priority: 'high',
    last_activity_at: '2026-12-15T12:00:00Z',
    created_at: '2026-12-15T10:00:00Z',
    unread_count: 2,
    can_reply: true,
    is_bot_handled: false,
    channel: { id: 10, inbox_id: 101, name: 'Acme WhatsApp', kind: 'whatsapp_cloud' },
    workgroup: { id: 1, name: 'Acme VIP Support', priority: 1 },
    assignee: { id: 10, name: 'Supervisor Demo', initials: 'SD' },
    contact: {
      id: 77,
      name: 'Layla Hassan',
      email: 'layla@example.test',
      phone_number: '+15550101001',
      initials: 'LH',
      tags: ['vip'],
      gender: 'Female',
      age: 31,
      preferred_language: 'ar',
      country: 'Egypt',
      location: 'Cairo',
      custom_attributes: {},
      metadata: { browser: 'Chrome' },
    },
    labels: [{ id: 1, slug: 'vip-customer', title: 'VIP Customer', color: '#1AB296' }],
    last_message: {
      id: 9001,
      content: 'Could you confirm delivery for order #AC-4012?',
      has_attachment: false,
      message_type: 'incoming',
      created_at: '2026-12-15T12:00:00Z',
    },
    read_only: false,
    investigate_mode: false,
    is_assignee: true,
    requires_join: false,
    can_join: false,
    can_whisper: true,
    can_write: true,
    queue_entry: null,
    social_comments: [],
    ...overrides,
  };
}

function mockInboxFetch(
  options: {
    convOverride?: Record<string, unknown>;
    emptyList?: boolean;
    onCall?: (method: string, url: string, body?: string) => void;
  } = {}
) {
  const conv = buildConversation(options.convOverride);
  const messages = [
    {
      id: 9001,
      conversation_id: conv.id,
      content: 'Could you confirm delivery for order #AC-4012?',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      sender_type: 'Contact',
      sender_id: 77,
      sender_name: 'Layla Hassan',
      sender_initials: 'LH',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T11:55:00Z',
    },
    {
      id: 9002,
      conversation_id: conv.id,
      content: 'VIP customer — double-check courier ETA.',
      message_type: 'outgoing',
      mode: 'whisper',
      private: true,
      status: 'sent',
      sender_type: 'User',
      sender_id: 10,
      sender_name: 'Supervisor Demo',
      sender_initials: 'SD',
      content_attributes: { omni_kind: 'whisper' },
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T11:57:00Z',
    },
  ];

  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const bodyText = typeof init?.body === 'string' ? init.body : undefined;
    options.onCall?.(method, url, bodyText);

    if (url.includes('/custom-field-templates')) {
      return new Response(JSON.stringify({ templates: [] }), { status: 200 });
    }
    if (url.includes('/livechat-settings')) {
      return new Response(
        JSON.stringify({
          livechat_settings: {
            show_metadata: true,
            show_aggregated_sessions: true,
            show_all_filters: true,
          },
          not_ready_reasons: [],
          labels: [
            { id: 1, title: 'VIP Customer', slug: 'vip-customer', color: '#1AB296', position: 1 },
            { id: 2, title: 'Order Inquiry', slug: 'order-inquiry', color: '#0C646E', position: 2 },
            { id: 3, title: 'Billing', slug: 'billing', color: '#3B82F6', position: 3 },
            { id: 4, title: 'Shipping', slug: 'shipping', color: '#FE7312', position: 4 },
            { id: 5, title: 'Returns', slug: 'returns', color: '#8B5CF6', position: 5 },
            { id: 6, title: 'Technical', slug: 'technical', color: '#0EA5E9', position: 6 },
            { id: 7, title: 'Escalated', slug: 'escalated', color: '#DC3545', position: 7 },
            { id: 8, title: 'Feedback', slug: 'feedback', color: '#10B981', position: 8 },
            { id: 9, title: 'Enterprise', slug: 'enterprise', color: '#6366F1', position: 9 },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/channels/10/templates')) {
      return new Response(
        JSON.stringify({
          templates: [
            {
              name: 'order_shipped',
              language: 'en_US',
              category: 'UTILITY',
              status: 'APPROVED',
              body_text: 'Hi {{1}}, your order {{2}} is on the way!',
              variable_count: 2,
              components: [],
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/channels')) {
      return new Response(
        JSON.stringify({
          channels: [
            { id: 10, inbox_id: 101, name: 'Acme WhatsApp', channel_kind: 'whatsapp_cloud', enabled: true },
            { id: 11, inbox_id: 102, name: 'Acme Email', channel_kind: 'email', enabled: true },
          ],
          meta: { total: 2, page: 1, per_page: 100 },
          limits: {},
        }),
        { status: 200 }
      );
    }
    if (url.includes('/canned-responses') && method === 'POST') {
      const parsed = JSON.parse(bodyText || '{}');
      return new Response(
        JSON.stringify({ canned_response: { id: 99, short_code: parsed.short_code, content: parsed.content } }),
        { status: 201 }
      );
    }
    if (url.includes('/canned-responses')) {
      return new Response(
        JSON.stringify({
          canned_responses: [{ id: 1, short_code: 'greeting', content: 'Hello! How can I help you today?' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/workgroups')) {
      return new Response(
        JSON.stringify({
          workgroups: [{ id: 1, name: 'Acme VIP Support', priority: 1, members_count: 3, inbox_ids: [101] }],
          total: 1,
          filtered_by_assigned: false,
        }),
        { status: 200 }
      );
    }
    if (url.includes('/workspace-members')) {
      return new Response(
        JSON.stringify({
          members: [{ user_id: 20, name: 'Omar Agent', email: 'omar@demo.local', role: 'agent', initials: 'OA' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/sessions')) {
      return new Response(
        JSON.stringify({
          sessions: [
            { conversation_id: 501, display_id: 42, status: 'open', workgroup_name: 'Acme VIP Support', messages_count: 2, started_at: '2026-12-15T10:00:00Z' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/attachments')) {
      return new Response(
        JSON.stringify({
          attachments: [
            { id: 1, filename: 'receipt.pdf', file_type: 'file', byte_size: 2048, data_url: 'https://cdn.example.test/receipt.pdf' },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/troubleshoot')) {
      return new Response(
        JSON.stringify({ channel: { name: 'Acme WhatsApp', kind: 'whatsapp_cloud' }, can_reply: true, failed_messages: [] }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/flows-audit')) {
      return new Response(
        JSON.stringify({
          events: [{ id: 1, event_type: 'routing.assigned', summary: 'Routed to Acme VIP Support', occurred_at: '2026-12-15T10:01:00Z' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/messages') && method === 'POST') {
      return new Response(
        JSON.stringify({
          message: {
            id: 9010,
            conversation_id: 501,
            content: 'Reply sent',
            message_type: 'outgoing',
            mode: 'message',
            private: false,
            status: 'sent',
            sender_type: 'User',
            sender_id: 10,
            sender_name: 'Supervisor Demo',
            sender_initials: 'SD',
            content_attributes: {},
            template_params: null,
            attachments: [],
            created_at: '2026-12-15T12:05:00Z',
          },
        }),
        { status: 201 }
      );
    }
    if (url.includes('/inbox/conversations/501/templates') && method === 'POST') {
      return new Response(
        JSON.stringify({
          message: {
            id: 9011,
            conversation_id: 501,
            content: 'Template sent',
            message_type: 'outgoing',
            mode: 'template',
            private: false,
            status: 'sent',
            sender_type: 'User',
            sender_id: 10,
            sender_name: 'Supervisor Demo',
            sender_initials: 'SD',
            content_attributes: {},
            template_params: null,
            attachments: [],
            created_at: '2026-12-15T12:06:00Z',
          },
        }),
        { status: 201 }
      );
    }
    if (url.includes('/inbox/conversations/501/resolve') && method === 'POST') {
      return new Response(
        JSON.stringify({
          conversation: { ...conv, status: 'resolved' },
          ticket: { id: 88, display_number: 'TKT-1088', subject: 'Follow-up #42', priority: 'medium', status: 'open', category: 'General', created_at: '2026-12-15T12:07:00Z' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/join') && method === 'POST') {
      return new Response(
        JSON.stringify({
          conversation: { ...conv, is_assignee: true, requires_join: false, can_join: false, can_write: true, is_bot_handled: false },
          event: { id: 2, event_type: 'joined', summary: 'Supervisor Demo joined', occurred_at: '2026-12-15T12:08:00Z' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/transfer') && method === 'POST') {
      return new Response(
        JSON.stringify({
          conversation: conv,
          event: { id: 3, event_type: 'transferred', summary: 'Transferred', occurred_at: '2026-12-15T12:08:00Z' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/snooze') && method === 'POST') {
      return new Response(
        JSON.stringify({
          conversation: { ...conv, status: 'snoozed' },
          event: { id: 4, event_type: 'snoozed', summary: 'Snoozed', occurred_at: '2026-12-15T12:08:00Z' },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/inbox/conversations/501/unsnooze') || url.includes('/inbox/conversations/501/reopen')) {
      return new Response(JSON.stringify({ conversation: { ...conv, status: 'open' } }), { status: 200 });
    }
    if (url.includes('/inbox/conversations/501/labels')) {
      return new Response(JSON.stringify({ conversation: conv }), { status: 200 });
    }
    if (url.includes('/inbox/conversations/501/contact')) {
      return new Response(JSON.stringify({ contact: { ...conv.contact, name: 'Layla Updated' } }), { status: 200 });
    }
    if (url.includes('/inbox/conversations/501/export')) {
      return new Response('Transcript text', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    if (url.includes('/inbox/conversations/501')) {
      return new Response(JSON.stringify({ conversation: conv, messages, events: [] }), { status: 200 });
    }
    if (url.includes('/inbox/outbound/')) {
      return new Response(JSON.stringify({ conversation: conv }), { status: 201 });
    }
    if (url.includes('/inbox/conversations')) {
      const list = options.emptyList ? [] : [conv];
      return new Response(
        JSON.stringify({
          conversations: list,
          meta: {
            total: list.length,
            scope_counts: {
              all: list.length,
              my_assigned: list.length,
              all_assigned: list.length,
              my_snoozed: 0,
              all_snoozed: 0,
              unassigned: 0,
              my_resolved: 0,
              all_resolved: 0,
              with_bot: 0,
            },
            history_cutoff_at: null,
            show_all_filters: true,
            show_metadata: true,
            show_aggregated_sessions: true,
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/tickets')) {
      return new Response(
        JSON.stringify({
          tickets: [{ id: 88, display_number: 'TKT-1088', subject: 'Follow-up #42', priority: 'medium', status: 'open', category: 'General', created_at: '2026-12-15T12:07:00Z' }],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
}

describe('Phase 3 — Unified Inbox [04][52]-[58], Ticket [40], Investigate, AI Desktop & Web Push', () => {
  beforeEach(() => {
    setAppLocale('en');
    seedUser('supervisor');
    vi.restoreAllMocks();
  });

  it('loads inbox, marks assigned chat read, sends Message/Whisper/Note, resolves with ticket, and navigates Customer 360 tabs', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    mockInboxFetch({ onCall: (m, u) => calls.push(`${m} ${u}`) });

    renderAppRouter(['/service-desk/inbox']);
    await waitFor(() => expect(screen.getByTestId('conversation-item-501')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('inbox-conversation-header')).toBeInTheDocument());

    expect(calls.some((c) => c.includes('/mark-read'))).toBe(true);

    // Send a message
    await user.type(screen.getByTestId('composer-textarea'), 'We will check now');
    await user.click(screen.getByTestId('composer-send-btn'));
    await waitFor(() => expect(calls.some((c) => c.includes('/messages'))).toBe(true));

    // Switch to Whisper & Note tabs
    await user.click(screen.getByTestId('composer-tab-whisper'));
    await user.click(screen.getByTestId('composer-tab-note'));

    // Customer 360 tabs: Sessions, Attachments, Tickets, Collapse/Expand
    await user.click(screen.getByTestId('tab-360-sessions'));
    await waitFor(() => expect(screen.getByTestId('panel-360-sessions')).toHaveTextContent('#42'));
    await user.click(screen.getByTestId('tab-360-attachments'));
    await waitFor(() => expect(screen.getByTestId('panel-360-attachments')).toHaveTextContent('receipt.pdf'));
    await user.click(screen.getByTestId('tab-360-tickets'));
    await waitFor(() => expect(screen.getByTestId('panel-360-tickets')).toHaveTextContent('TKT-1088'));

    await user.click(screen.getByTestId('btn-collapse-360'));
    expect(screen.getByTestId('btn-expand-360')).toBeInTheDocument();
    await user.click(screen.getByTestId('btn-expand-360'));

    // Resolve & Create Ticket dropdown
    await user.click(screen.getByTestId('btn-resolve-dropdown'));
    await user.click(screen.getByTestId('btn-resolve-and-ticket'));
    expect(screen.getByTestId('create-ticket-modal')).toBeInTheDocument();
    await user.click(screen.getByTestId('btn-submit-ticket'));
    await waitFor(() => expect(calls.some((c) => c.includes('/resolve'))).toBe(true));
  });

  it('locks free-form replies when 24h WhatsApp window expired and sends approved template', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    mockInboxFetch({
      convOverride: { can_reply: false },
      onCall: (m, u) => calls.push(`${m} ${u}`),
    });

    renderAppRouter(['/service-desk/inbox']);
    await waitFor(() => expect(screen.getByTestId('composer-window-expired-banner')).toBeInTheDocument());
    expect(screen.getByTestId('composer-textarea')).toBeDisabled();

    await user.click(screen.getByTestId('btn-send-template-expired'));
    await waitFor(() => expect(screen.getByTestId('whatsapp-template-modal')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('template-var-1')).toBeInTheDocument());
    await user.type(screen.getByTestId('template-var-1'), 'Layla');
    await user.type(screen.getByTestId('template-var-2'), '#AC-4012');
    expect(screen.getByTestId('template-live-preview')).toHaveTextContent('Hi Layla, your order #AC-4012');
    await user.click(screen.getByTestId('btn-send-whatsapp-template'));
    await waitFor(() => expect(calls.some((c) => c.includes('/templates'))).toBe(true));
  });

  it('enforces Investigate read-only mode, non-assignee join state, and AI Agent Desktop Join', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    mockInboxFetch({
      convOverride: { read_only: true, investigate_mode: true, is_assignee: false, can_write: false, can_whisper: false },
      onCall: (m, u) => calls.push(`${m} ${u}`),
    });

    vi.spyOn(OmniAiClient.prototype, 'getConversationApproval').mockResolvedValue({
      id: 5, tool_name: 'create_ticket', agent_name: 'Sales', can_decide: true, arguments: [],
    });

    const inv = renderAppRouter(['/service-desk/inbox/investigate']);
    await waitFor(() => expect(screen.getByTestId('investigate-mode-banner')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('composer-investigate-lock')).toBeInTheDocument());
    const held = await screen.findByTestId('inbox-approval');
    expect(within(held).queryByRole('button')).not.toBeInTheDocument();
    expect(calls.some((c) => c.includes('/mark-read'))).toBe(false);
    inv.unmount();

    mockInboxFetch({
      convOverride: { is_assignee: false, requires_join: true, can_join: true, can_write: false, is_bot_handled: true },
      onCall: (m, u) => calls.push(`${m} ${u}`),
    });
    const ai = renderAppRouter(['/service-desk/inbox/ai-desktop']);
    await waitFor(() => expect(screen.getByTestId('ai-desktop-mode-banner')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('composer-join-btn')).toBeInTheDocument());
    await user.click(screen.getByTestId('composer-join-btn'));
    await waitFor(() => expect(calls.some((c) => c.includes('/join'))).toBe(true));
    ai.unmount();
  });

  it('restricts attachment hrefs to https:, same-origin blob:, and safe active_storage paths', () => {
    expect(safeAttachmentHref('https://cdn.example.test/file.pdf')).toBe('https://cdn.example.test/file.pdf');
    expect(safeAttachmentHref('/rails/active_storage/blobs/123')).toBe('/rails/active_storage/blobs/123');
    expect(safeAttachmentHref('javascript:alert(1)')).toBeNull();
    expect(safeAttachmentHref('data:text/html,<script>alert(1)</script>')).toBeNull();
  });

  it('manages Web Push helpers, sound toggle, Topbar notifications popover, and live RoomChannel events', async () => {
    const user = userEvent.setup();
    mockInboxFetch();
    const arr = urlBase64ToUint8Array('SGVsbG8');
    expect(arr).toBeInstanceOf(Uint8Array);
    expect(arr.length).toBeGreaterThan(0);

    const initialSound = usePushStore.getState().soundEnabled;
    usePushStore.getState().toggleSound();
    expect(usePushStore.getState().soundEnabled).toBe(!initialSound);

    renderWithProviders(<OmniTopbar />);
    act(() => {
      useInboxStore.getState().handleCableEvent('message.created', {
        conversation_id: 42,
        message_type: 'incoming',
        content: 'New live message',
        sender: { name: 'Layla' },
      });
    });

    expect(screen.getByTestId('notifications-unread-badge')).toHaveTextContent('1');
    expect(usePushStore.getState().notifications[0].displayId).toBe(42);
    await user.click(screen.getByTestId('topbar-notifications-btn'));
    expect(screen.getByTestId('notifications-popover')).toHaveTextContent('New live message');
  });

  it('matches message.created by display id, not by id, and reloads the open conversation by id', () => {
    const selectSpy = vi.fn().mockResolvedValue(undefined);
    const { selectConversation } = useInboxStore.getState();
    useInboxStore.setState({
      activeConversation: buildConversation() as unknown as ReturnType<typeof useInboxStore.getState>['activeConversation'],
      selectConversation: selectSpy,
    });
    const { handleCableEvent } = useInboxStore.getState();

    handleCableEvent('message.created', { conversation_id: 501, message_type: 'outgoing' });
    expect(selectSpy).not.toHaveBeenCalled();
    handleCableEvent('message.created', { conversation_id: 42, message_type: 'outgoing' });
    expect(selectSpy).toHaveBeenCalledWith(501);
    useInboxStore.setState({ selectConversation, activeConversation: null });
  });

  it('sends with Enter, adds a line with Shift+Enter, and picks the canned response while its list is open', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    mockInboxFetch({ onCall: (m, u) => m === 'POST' && u.endsWith('/messages') && sent.push(u) });
    renderAppRouter(['/service-desk/inbox']);
    await waitFor(() => expect(screen.getByTestId('inbox-conversation-header')).toBeInTheDocument());
    const box = screen.getByTestId('composer-textarea');

    await user.type(box, 'one{Shift>}{Enter}{/Shift}two');
    expect(box).toHaveValue('one\ntwo');
    expect(sent).toHaveLength(0);
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(sent).toHaveLength(0);
    await user.type(box, '{Enter}');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(box).toHaveValue('');

    await user.type(box, '/greet{Enter}');
    expect(box).toHaveValue('Hello! How can I help you today?');
    expect(sent).toHaveLength(1);
  });

  it('exercises filters, labels bar, canned responses, contact save, Diagnostics drawers, and outbound modals', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    mockInboxFetch({ onCall: (m, u) => calls.push(`${m} ${u}`) });

    renderAppRouter(['/service-desk/inbox']);
    await waitFor(() => expect(screen.getByTestId('inbox-labels-bar')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('label-filter-others')).toBeInTheDocument());

    await user.click(screen.getByTestId('label-filter-vip-customer'));
    await user.click(screen.getByTestId('label-filter-others'));
    expect(screen.getByTestId('label-others-popover')).toBeInTheDocument();

    // Edit & save contact
    await user.click(screen.getByTestId('btn-edit-contact'));
    await user.click(screen.getByTestId('btn-save-contact'));
    await waitFor(() => expect(calls.some((c) => c.includes('/contact'))).toBe(true));

    // Troubleshoot & Flows Audit drawers
    await user.click(screen.getByTestId('btn-conv-more'));
    await user.click(screen.getByTestId('btn-open-troubleshoot'));
    await waitFor(() => expect(screen.getByTestId('drawer-troubleshoot')).toBeInTheDocument());
    await user.keyboard('{Escape}');

    await user.click(screen.getByTestId('btn-conv-more'));
    await user.click(screen.getByTestId('btn-open-flows-audit'));
    await waitFor(() => expect(screen.getByTestId('drawer-flows-audit')).toBeInTheDocument());
    await user.keyboard('{Escape}');

    // Outbound email modal
    await user.click(screen.getByTestId('btn-outbound-email'));
    expect(screen.getByTestId('send-email-modal')).toBeInTheDocument();
    await user.type(screen.getByTestId('outbound-email-to'), 'buyer@example.test');
    await user.type(screen.getByTestId('outbound-email-body'), 'Hello from Acme');
    await user.click(screen.getByTestId('btn-send-outbound-email'));
    await waitFor(() => expect(calls.some((c) => c.includes('/inbox/outbound/email'))).toBe(true));
  });

  it('registers and unregisters Web Push subscriptions with VAPID key in push.store', async () => {
    const mockSub = {
      endpoint: 'https://push.example.test/sub-1',
      getKey: vi.fn(() => new Uint8Array([1, 2, 3]).buffer),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const mockReg = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(mockSub),
        subscribe: vi.fn().mockResolvedValue(mockSub),
      },
    };
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted', requestPermission: vi.fn().mockResolvedValue('granted') },
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: vi.fn().mockResolvedValue(mockReg),
        getRegistration: vi.fn().mockResolvedValue(mockReg),
      },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('vapid-key')) {
        return new Response(JSON.stringify({ public_key: 'SGVsbG8' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const ok = await usePushStore.getState().enablePush();
    expect(ok).toBe(true);
    expect(usePushStore.getState().subscribed).toBe(true);

    await usePushStore.getState().disablePush();
    expect(usePushStore.getState().subscribed).toBe(false);
  });

  it('renders empty list state and resets filters', async () => {
    const user = userEvent.setup();
    mockInboxFetch({ emptyList: true });
    renderAppRouter(['/service-desk/inbox']);
    await waitFor(() => expect(screen.getByTestId('inbox-list-empty')).toBeInTheDocument());
    expect(screen.getByTestId('inbox-center-empty')).toBeInTheDocument();
    await user.click(screen.getByTestId('inbox-reset-filters-btn'));
  });
});

describe('the inbox on a narrow screen: list, conversation and details one at a time', () => {
  const width = { narrow: false, listeners: new Set<() => void>() };
  const narrow = (matches: boolean) => {
    width.narrow = matches;
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return width.narrow && query.includes('max-width');
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => width.listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => width.listeners.delete(listener),
    }));
  };
  const pane = () => screen.getByTestId('inbox-panes').getAttribute('data-pane');

  beforeEach(() => {
    setAppLocale('en');
    seedUser('supervisor');
    vi.restoreAllMocks();
    useInboxStore.getState().reset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('starts with the list and opens, so also reads, nothing by itself', async () => {
    narrow(true);
    const calls: string[] = [];
    mockInboxFetch({ onCall: (m, u) => calls.push(`${m} ${u}`) });
    renderAppRouter(['/service-desk/inbox']);

    await screen.findByTestId('conversation-item-501');
    expect(pane()).toBe('list');
    expect(useInboxStore.getState().selectedId).toBeNull();
    expect(calls.some((c) => c.includes('/mark-read'))).toBe(false);
  });

  it('goes from the list to the conversation, to the details, and back', async () => {
    narrow(true);
    const user = userEvent.setup();
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);

    await user.click(await screen.findByTestId('conversation-item-501'));
    await waitFor(() => expect(pane()).toBe('conversation'));
    act(() => useInboxStore.setState({ panelCollapsed: true }));
    await user.click(screen.getByTestId('inbox-open-details'));
    await waitFor(() => expect(pane()).toBe('details'));
    expect(screen.getByTestId('panel-360-profile')).toBeInTheDocument();

    await user.click(screen.getByTestId('inbox-back-to-conversation'));
    await waitFor(() => expect(pane()).toBe('conversation'));
    await user.click(screen.getByTestId('inbox-back-to-list'));
    await waitFor(() => expect(pane()).toBe('list'));
    // Not open any more, so what arrives now is not read by itself.
    expect(useInboxStore.getState().activeConversation).toBeNull();
  });

  it("goes one step back with the phone's own Back key, and leaves the inbox only from the list", async () => {
    narrow(true);
    const user = userEvent.setup();
    mockInboxFetch();
    const { router } = renderAppRouter(['/service-desk/contacts', '/service-desk/inbox']);
    await user.click(await screen.findByTestId('conversation-item-501'));
    await user.click(await screen.findByTestId('inbox-open-details'));
    await waitFor(() => expect(pane()).toBe('details'));

    await act(() => router.navigate(-1));
    await waitFor(() => expect(pane()).toBe('conversation'));
    await user.click(screen.getByTestId('btn-open-transfer'));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(pane()).toBe('list'));
    expect(useInboxStore.getState().activeConversation).toBeNull();
    // The window that was open went with its conversation.
    await user.click(screen.getByTestId('conversation-item-501'));
    await waitFor(() => expect(pane()).toBe('conversation'));
    expect(screen.queryByTestId('transfer-modal')).toBeNull();

    await act(() => router.navigate(-1));
    await waitFor(() => expect(pane()).toBe('list'));
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/service-desk/contacts');
  });

  it.each(['conversation=501', 'display_id=42'])('opens the conversation of a link (%s), with the list behind it', async (query) => {
    narrow(true);
    mockInboxFetch();
    const { router } = renderAppRouter([`/service-desk/inbox?${query}`]);

    await screen.findByTestId('inbox-conversation-header');
    await waitFor(() => expect(pane()).toBe('conversation'));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(pane()).toBe('list'));
    expect(router.state.location.pathname).toBe('/service-desk/inbox');
  });

  it('opens a conversation at the next press after it failed to open (R4)', async () => {
    narrow(true);
    const user = userEvent.setup();
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);
    const item = await screen.findByTestId('conversation-item-501');
    const open = vi.spyOn(useAuthStore.getState().api, 'getInboxConversation').mockRejectedValueOnce(new Error('offline'));
    await user.click(item);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(pane()).toBe('list');
    await user.click(screen.getByTestId('conversation-item-501'));
    await waitFor(() => expect(pane()).toBe('conversation'));
    // One step back is the list, however often it was pressed.
    await user.click(screen.getByTestId('inbox-back-to-list'));
    await waitFor(() => expect(pane()).toBe('list'));
  });

  it('keeps the half-written answer, its files and its kind after Back, for this conversation and person only (R5)', async () => {
    narrow(true);
    const user = userEvent.setup();
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);
    await user.click(await screen.findByTestId('conversation-item-501'));
    await user.click(await screen.findByTestId('composer-tab-whisper'));
    await user.type(screen.getByTestId('composer-textarea'), 'half an answer');
    await user.upload(screen.getByTestId('composer-file-input'), new File(['x'], 'bill.pdf'));
    await user.click(screen.getByTestId('inbox-back-to-list'));
    await waitFor(() => expect(pane()).toBe('list'));
    await user.click(screen.getByTestId('conversation-item-501'));

    expect(await screen.findByTestId('composer-textarea')).toHaveValue('half an answer');
    expect(screen.getByText('bill.pdf')).toBeInTheDocument();
    expect(useInboxStore.getState().draftOf(501)?.tab).toBe('whisper');
    expect(useInboxStore.getState().draftOf(502)).toBeUndefined();

    await user.click(screen.getByTestId('composer-send-btn'));
    expect(useInboxStore.getState().draftOf(501)).toBeUndefined();
    await user.type(screen.getByTestId('composer-textarea'), 'for nobody else');
    expect(useInboxStore.getState().draftOf(501)).toBeDefined();
    // What signing out and choosing another company both do.
    act(() => resetAllFeatureStores());
    expect(useInboxStore.getState().draftOf(501)).toBeUndefined();
  });

  it('opens a second time from the same notification after Back', async () => {
    narrow(true);
    mockInboxFetch();
    const { router } = renderAppRouter(['/service-desk/inbox?display_id=42']);
    for (let press = 0; press < 2; press += 1) {
      await waitFor(() => expect(pane()).toBe('conversation'));
      await act(() => router.navigate(-1));
      await waitFor(() => expect(pane()).toBe('list'));
      expect(useInboxStore.getState().activeConversation).toBeNull();
      if (press === 0) await act(() => router.navigate('/service-desk/inbox?display_id=42'));
    }
  });

  it('shows the open conversation when a wide window becomes narrow, never a list over it', async () => {
    narrow(false);
    const user = userEvent.setup();
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);
    await user.type(await screen.findByTestId('composer-textarea'), 'half an answer');

    act(() => {
      width.narrow = true;
      width.listeners.forEach((listener) => listener());
    });
    expect(pane()).toBe('conversation');
    expect(screen.getByTestId('composer-textarea')).toHaveValue('half an answer');
    await user.click(screen.getByTestId('inbox-back-to-list'));
    expect(pane()).toBe('list');
    expect(useInboxStore.getState().activeConversation).toBeNull();
  });

  it('moves the focus with the pane, and back to the row that was open', async () => {
    narrow(true);
    const user = userEvent.setup();
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);

    await user.click(await screen.findByTestId('conversation-item-501'));
    await waitFor(() => expect(screen.getByTestId('inbox-back-to-list')).toHaveFocus());
    await user.click(screen.getByTestId('inbox-open-details'));
    await waitFor(() => expect(screen.getByTestId('inbox-back-to-conversation')).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('inbox-back-to-list')).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('conversation-item-501')).toHaveFocus());
  });

  it('opens the first conversation on a wide screen, as before', async () => {
    narrow(false);
    mockInboxFetch();
    renderAppRouter(['/service-desk/inbox']);

    await screen.findByTestId('inbox-conversation-header');
    expect(useInboxStore.getState().selectedId).toBe(501);
  });
});
