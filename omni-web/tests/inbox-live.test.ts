/** Speed review 2026-12-26: when the inbox asks the server after a live event, and when it does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxConversationDetail, InboxConversationsResponse, InboxMessageItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { LIST_RELOAD_MIN_MS, LIST_RELOAD_SPREAD_MS, useInboxStore } from '@/stores/inbox.store';
import type { ListRow } from '@/stores/liveList';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const counts = { all: 2, my_assigned: 2, all_assigned: 2, my_snoozed: 0, all_snoozed: 0, unassigned: 0, my_resolved: 0, all_resolved: 0, with_bot: 0 };

function row(id: number, extra: Partial<ListRow> = {}): ListRow {
  return {
    id, display_id: id + 40, status: 'open', snoozed_until: null, priority: null, created_at: '2026-12-26T10:00:00Z',
    last_activity_at: '2026-12-26T11:00:00Z', activity_us: (NOW - 1000 * id) * 1000, unread_count: 0, can_reply: true, is_bot_handled: false,
    channel: { id: 3, inbox_id: 30, name: 'Web', kind: 'webchat' } as ListRow['channel'], workgroup: null,
    assignee: { id: 7, name: 'Me', initials: 'M' }, labels: [], last_message: null, read_us: NOW * 1000,
    contact: { id: id + 500, name: 'Demo Customer', email: null, phone_number: null, initials: 'DC' }, ...extra,
  };
}

const message = (id: number, extra: Partial<InboxMessageItem> = {}) =>
  ({
    id, conversation_id: 1, content: `text ${id}`, message_type: 'incoming', mode: 'message', private: false, status: 'sent', external_error: null,
    sender_type: 'Contact', sender_id: 5, sender_name: 'Demo', sender_initials: 'D', content_attributes: {}, template_params: null, attachments: [],
    created_at: `2026-12-26T12:00:${String(id).padStart(2, '0')}Z`, ...extra,
  }) as InboxMessageItem;

const detail = (extra: Partial<InboxConversationDetail> = {}) =>
  ({ ...row(1), last_event_id: 4, read_only: false, is_assignee: true, social_comments: [], ...extra }) as unknown as InboxConversationDetail;

describe('the inbox after a live event', () => {
  const list = vi.fn();
  const chat = vi.fn();
  const markRead = vi.fn();
  const send = (name: string, data: Record<string, unknown>) => useInboxStore.getState().handleCableEvent(name, data);
  const ids = () => useInboxStore.getState().conversations.map((item) => item.id);
  const incoming = (id: number, extra: Record<string, unknown> = {}) => ({
    id, conversation_id: 41, message_type: 0, content: 'text', message: message(id), last_event_id: 4, row: row(1, { activity_us: NOW * 1000 + id, unread_count: 1 }), ...extra,
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW });
    const api = useAuthStore.getState().api;
    [list, chat, markRead].forEach((mock) => mock.mockReset());
    list.mockResolvedValue({
      conversations: [row(1), row(2)],
      meta: { total: 2, page: 1, per_page: 50, scope: 'my_assigned', scope_counts: counts, history_cutoff_at: null, show_all_filters: true,
        show_metadata: true, show_aggregated_sessions: true, filtered_by_assigned: false, listed_us: NOW * 1000, counted_us: NOW * 1000 },
    } as InboxConversationsResponse);
    chat.mockResolvedValue({ conversation: detail(), messages: [message(1)], events: [] });
    markRead.mockResolvedValue({});
    vi.spyOn(api, 'listInboxConversations').mockImplementation(list);
    vi.spyOn(api, 'getInboxConversation').mockImplementation(chat);
    vi.spyOn(api, 'markConversationRead').mockImplementation(markRead);
    useAuthStore.setState({ user: { id: 1, chatwoot_user_id: 7, role: 'agent' } as never });
    await useInboxStore.getState().fetchConversations(true);
    await useInboxStore.getState().selectConversation(1);
    list.mockClear();
    chat.mockClear();
  });

  afterEach(() => {
    useInboxStore.getState().reset();
    useAuthStore.setState({ user: null });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('asks nothing in a busy minute: 1,200 events, of which some are about this list', async () => {
    for (let n = 1; n <= 1200; n += 1) {
      const mine = n % 100 === 0;
      send('message.created', {
        id: 1000 + n, conversation_id: mine ? 42 : 9000 + n, message_type: 1, content: 'x', message: message(1000 + n),
        row: mine ? row(2, { activity_us: NOW * 1000 + n }) : row(9000 + n, { assignee: { id: 8, name: 'Other', initials: 'O' } }),
      });
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(ids()).toEqual([2, 1]);
    expect(list).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('puts a new message into the open chat without reading the chat again, once', () => {
    send('message.created', incoming(2));
    send('message.created', incoming(2));
    const { messages, activeConversation } = useInboxStore.getState();
    expect(messages.map((item) => item.id)).toEqual([1, 2]);
    expect(activeConversation?.can_reply).toBe(true);
    expect(chat).not.toHaveBeenCalled();
  });

  it("puts a campaign's message before the answer it belongs to", () => {
    send('message.created', incoming(9, { message: message(9, { created_at: '2026-12-26T11:59:00Z' }) }));
    expect(useInboxStore.getState().messages.map((item) => item.id)).toEqual([9, 1]);
  });

  it.each([
    ['an assignment line', { message: message(3, { message_type: 'activity' }) }],
    ['a new line of the history', { last_event_id: 5 }],
    ['another assignee', { row: row(1, { assignee: { id: 8, name: 'Other', initials: 'O' } }) }],
    ['another status', { row: row(1, { status: 'resolved' }) }],
    ['a public comment', { row: row(1, { channel: { id: 3, inbox_id: 30, name: 'Page', kind: 'facebook_comments' } as ListRow['channel'] }) }],
    ['a server that sends no row', { row: undefined }],
  ])('reads the open chat again for %s', (_name, extra) => {
    send('message.created', incoming(3, extra));
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('keeps a message that came while the chat was being read', async () => {
    let answer: (value: unknown) => void = () => undefined;
    chat.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const reading = useInboxStore.getState().selectConversation(1);
    send('message.created', incoming(2));
    answer({ conversation: detail(), messages: [message(1)], events: [] });
    await reading;
    expect(useInboxStore.getState().messages.map((item) => item.id)).toEqual([1, 2]);
  });

  it('marks the open chat read as before: when unread messages were there already', () => {
    send('message.created', incoming(2));
    expect(markRead).not.toHaveBeenCalled();
    expect(useInboxStore.getState().conversations[0].unread_count).toBe(1);
    send('message.created', incoming(3));
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(useInboxStore.getState().conversations[0].unread_count).toBe(0);
  });

  it('asks once, after a random delay, for events that carry nothing', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await vi.advanceTimersByTimeAsync(20_000);
    for (let n = 0; n < 10; n += 1) send('conversation.updated', { id: 42 });
    await vi.advanceTimersByTimeAsync(LIST_RELOAD_MIN_MS + LIST_RELOAD_SPREAD_MS / 2 - 100);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(list).toHaveBeenCalledTimes(1);
    // The next one waits for its turn.
    send('conversation.updated', { id: 42 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(list).toHaveBeenCalledTimes(2);
    random.mockRestore();
  });

  it('steady events that carry nothing cannot push the reload away', async () => {
    for (let second = 0; second < 40; second += 1) {
      send('conversation.updated', { id: 42 });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(list.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('takes nothing from another company of the same person (M2)', async () => {
    useAuthStore.setState({ activeWorkspace: { id: 100 } as never });
    const before = useInboxStore.getState().scopeCounts;
    const now = { status: 'open', assignee_id: 7, bot: false, labels: [], activity_us: NOW * 1000 };
    send('conversation.updated', { account_id: 200, id: 99, row: row(99), change: { was: null, now, at: NOW * 1000 + 5 } });
    send('message.created', { ...incoming(2), account_id: 200 });
    expect(ids()).toEqual([1, 2]);
    expect(useInboxStore.getState().scopeCounts).toEqual(before);
    expect(useInboxStore.getState().messages.map((item) => item.id)).toEqual([1]);
    send('message.created', { ...incoming(2), account_id: 100 });
    expect(useInboxStore.getState().messages.map((item) => item.id)).toEqual([1, 2]);
    useAuthStore.setState({ activeWorkspace: null });
  });

  it('reads the list and the open chat again, each browser at its own moment, when the rights changed (S1)', async () => {
    const random = vi.spyOn(Math, 'random');
    for (const at of [0, 0.5, 0.99]) {
      random.mockReturnValue(at);
      send('omni.conversation.changed', { account_id: 1 });
      send('omni.conversation.changed', { account_id: 1 });
      expect(chat).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(LIST_RELOAD_MIN_MS + LIST_RELOAD_SPREAD_MS * at - 10);
      expect(list).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(20);
      expect(list).toHaveBeenCalledTimes(1);
      expect(chat).toHaveBeenCalledTimes(1);
      list.mockClear();
      chat.mockClear();
    }
  });

  it('keeps a message of a chat that is still loading while another one is shown (S3)', async () => {
    let answer: (value: unknown) => void = () => undefined;
    chat.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const reading = useInboxStore.getState().selectConversation(2);
    send('message.created', { id: 9, conversation_id: 42, message_type: 0, content: 'x', message: message(9, { conversation_id: 2 }), last_event_id: 4, row: row(2) });
    answer({ conversation: { ...detail(), ...row(2) }, messages: [message(1, { conversation_id: 2 })], events: [] });
    await reading;
    expect(useInboxStore.getState().messages.map((item) => item.id)).toEqual([1, 9]);
  });

  it('asks for the list when a message of a listed chat comes without its row (N3)', async () => {
    send('message.created', { id: 9, conversation_id: 42, message_type: 1, content: 'x' });
    send('message.created', { id: 9, conversation_id: 4242, message_type: 1, content: 'x' });
    await vi.advanceTimersByTimeAsync(LIST_RELOAD_MIN_MS + LIST_RELOAD_SPREAD_MS);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('does not touch the list for a rating', async () => {
    send('omni.conversation.changed', { conversation_id: 41, open_only: true });
    expect(chat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(list).not.toHaveBeenCalled();
    expect(ids()).toEqual([1, 2]);
  });

  it('takes away a chat this person may no longer open', () => {
    send('omni.conversation.changed', { conversation_id: 42 });
    expect(ids()).toEqual([1]);
  });

  it('shows a corrected name of the customer in the list and in the open chat', () => {
    send('contact.updated', { id: 501, name: 'layla demo', email: null, phone_number: '+15550100001' });
    expect(useInboxStore.getState().conversations[0].contact).toMatchObject({ name: 'layla demo', initials: 'LD', phone_number: '+15550100001' });
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('drops the answer to a filter that is no longer chosen', async () => {
    const answers: Array<(value: unknown) => void> = [];
    const full = (await list.getMockImplementation()?.()) as InboxConversationsResponse;
    list.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    const first = useInboxStore.getState().fetchConversations(true);
    const second = useInboxStore.getState().fetchConversations(true);
    answers[1]({ ...full, conversations: [row(2)] });
    await second;
    answers[0](full);
    await first;
    expect(ids()).toEqual([2]);
    expect(useInboxStore.getState().listLoading).toBe(false);
  });
});
