/** Screen review 2026-12-26, part 1: days, direction of text, menus, place in the chat, screen readers, narrow screens. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from './renderWithProviders';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { InboxComposer } from '@/modules/inbox/InboxComposer';
import { InboxConversationHeader } from '@/modules/inbox/InboxConversationHeader';
import { InboxConversationList } from '@/modules/inbox/InboxConversationList';
import { InboxLabelsBar } from '@/modules/inbox/InboxLabelsBar';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { useUiStore } from '@/stores/ui.store';

const ARABIC = 'ممكن تأكيد موعد وصول المندوب للطلب #AC-4012؟';
const label = (id: number) => ({ id, slug: `l${id}`, title: `Label ${id}`, color: '#123456' });

const conversation = (id = 1, extra: object = {}) =>
  ({
    id, display_id: id, status: 'open', can_write: true, can_reply: true, can_whisper: true, can_note: true, is_assignee: true, read_only: false,
    is_bot_handled: false, unread_count: 0, priority: null, snoozed_until: null, created_at: '2026-12-15T09:00:00Z', last_activity_at: '2026-12-18T09:00:00Z',
    channel: { id: 3, inbox_id: 3, name: 'Web', kind: 'webchat' }, workgroup: null, assignee: null, labels: [], social_comments: [], last_message: null,
    contact: { id: 9, name: 'ليلى حسن', email: null, phone_number: null, initials: 'ل', tags: [], custom_attributes: {} }, ...extra,
  }) as unknown as InboxConversationDetail;

const message = (id: number, created_at: string, extra: Partial<InboxMessageItem> = {}) =>
  ({
    id, conversation_id: 1, content: `text ${id}`, message_type: 'incoming', mode: 'message', private: false, status: 'sent',
    external_error: null, sender_type: 'Contact', sender_id: 5, sender_name: 'Demo', sender_initials: 'D',
    content_attributes: {}, template_params: null, attachments: [], created_at, ...extra,
  }) as InboxMessageItem;

function open(messages: InboxMessageItem[] = [], extra: object = {}) {
  useInboxStore.setState({ selectedId: 1, detailLoading: false, activeConversation: conversation(1, extra), messages, events: [] });
}

const nothing = vi.fn();
const composer = (onSend = nothing) => (
  <InboxComposer onSend={onSend} onJoin={nothing} onUpdateLabels={nothing} onOpenTemplate={nothing} onOpenCannedManager={nothing} />
);
const header = () => (
  <InboxConversationHeader
    onJoin={nothing} onOpenTransfer={nothing} onSnooze={nothing} onUnsnooze={nothing} onResolve={nothing} onResolveWithTicket={nothing}
    onReopen={nothing} onExport={nothing} onOpenTroubleshoot={nothing} onOpenFlowsAudit={nothing} onOpenCreateTicket={nothing}
  />
);
const list = () => (
  <InboxConversationList onSelect={nothing} onFiltersChanged={nothing} onResetFilters={nothing} onOpenOutboundEmail={nothing} onOpenOutboundTemplate={nothing} />
);

beforeEach(() => useAuthStore.setState({ user: { id: 1, chatwoot_user_id: 7 } as never, activeWorkspace: { id: 1, name: 'Acme', timezone: 'Africa/Cairo', role: 'agent' } as never }));

afterEach(() => {
  vi.restoreAllMocks();
  useInboxStore.getState().reset();
  useUiStore.getState().reset();
  useAuthStore.setState({ user: null, activeWorkspace: null });
});

describe('M3: the day of a message', () => {
  it('stands before the first message and where the day of the company changes', () => {
    // In Cairo 22:30 UTC is already the next day.
    open([message(1, '2026-12-15T12:00:00Z'), message(2, '2026-12-15T21:00:00Z'), message(3, '2026-12-15T22:30:00Z'), message(4, '2026-12-18T12:00:00Z')]);
    renderWithProviders(<InboxMessageTimeline />);
    expect(screen.getAllByTestId('timeline-day').map((day) => day.textContent)).toEqual(['15/12/2026', '16/12/2026', '18/12/2026']);
    expect(screen.getAllByTestId('timeline-day')[1].nextElementSibling).toHaveTextContent('text 3');
    expect(screen.getByText('11:00 PM')).toBeInTheDocument();
  });
});

describe('M4: a text is drawn in its own direction', () => {
  it('in the chat, in a comment, in the list and in the names', () => {
    open([message(1, '2026-12-15T12:00:00Z', { content: ARABIC })], {
      channel: { id: 3, inbox_id: 3, name: 'Page', kind: 'facebook_comments' },
      social_comments: [{ id: 8, author_name: 'Omar', platform: 'facebook', body: 'Is it open?' }],
    });
    useInboxStore.setState({ conversations: [conversation(1, { last_message: { id: 1, content: 'Thank you.', has_attachment: false, message_type: 'incoming', created_at: '' } })] });
    renderWithProviders(<>{header()}{list()}<InboxMessageTimeline /></>);
    expect(screen.getByText(ARABIC)).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('Is it open?')).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('Thank you.')).toHaveAttribute('dir', 'auto');
    const names = screen.getAllByText('ليلى حسن');
    expect(names).toHaveLength(2);
    names.forEach((name) => expect(name).toHaveAttribute('dir', 'auto'));
  });

  it('in the reply box as soon as something is written; the empty box follows the screen', () => {
    open();
    renderWithProviders(composer());
    const box = screen.getByTestId('composer-textarea');
    expect(box).not.toHaveAttribute('dir');
    fireEvent.change(box, { target: { value: ARABIC } });
    expect(box).toHaveAttribute('dir', 'auto');
  });
});

describe('S1: menus close', () => {
  it.each([
    ['btn-conv-more', 'conv-more-menu', header],
    ['btn-snooze-menu', 'snooze-dropdown', header],
    ['btn-resolve-dropdown', 'resolve-dropdown-menu', header],
    ['label-filter-others', 'label-others-popover', () => <InboxLabelsBar onSelectLabel={nothing} />],
    ['conv-add-label-btn', 'conv-labels-popover', composer],
    ['composer-emoji-btn', 'composer-emoji-menu', composer],
  ])('%s: with Escape and with a click elsewhere', async (button, menu, ui) => {
    open();
    useInboxStore.setState({ labels: Array.from({ length: 10 }, (_, i) => label(i + 1)) as never });
    renderWithProviders(<>{(ui as () => React.ReactElement)()}<p>elsewhere</p></>);
    const trigger = screen.getByTestId(button);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(trigger);
    expect(screen.getByTestId(menu)).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId(menu)).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await userEvent.click(trigger);
    await userEvent.click(screen.getByText('elsewhere'));
    expect(screen.queryByTestId(menu)).not.toBeInTheDocument();
    await userEvent.click(trigger);
    await userEvent.click(trigger);
    expect(screen.queryByTestId(menu)).not.toBeInTheDocument();
  });
});

describe('S2: the place of the reader', () => {
  function box() {
    const element = screen.getByTestId('inbox-message-timeline');
    Object.defineProperties(element, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
    return element;
  }
  const scrollTo = (element: HTMLElement, top: number) => {
    element.scrollTop = top;
    fireEvent.scroll(element);
  };
  const add = (extra: Partial<InboxMessageItem> = {}) =>
    act(() => useInboxStore.setState((s) => ({ messages: [...s.messages, message(s.messages.length + 1, '2026-12-15T13:00:00Z', extra)] })));

  it('stays while older messages are read, and follows at the end', () => {
    open([message(1, '2026-12-15T12:00:00Z')]);
    renderWithProviders(<InboxMessageTimeline />);
    const chat = box();
    scrollTo(chat, 300);
    add();
    expect(chat.scrollTop).toBe(300);
    scrollTo(chat, 1480);
    add();
    expect(chat.scrollTop).toBe(2000);
  });

  it("goes to the end for the agent's own message and for another conversation", () => {
    open([message(1, '2026-12-15T12:00:00Z')]);
    renderWithProviders(<InboxMessageTimeline />);
    const chat = box();
    scrollTo(chat, 300);
    add({ message_type: 'outgoing', sender_type: 'User', sender_id: 7 });
    expect(chat.scrollTop).toBe(2000);
    scrollTo(chat, 300);
    act(() => useInboxStore.setState({ selectedId: 2, activeConversation: conversation(2), messages: [message(9, '2026-12-15T12:00:00Z')] }));
    expect(chat.scrollTop).toBe(2000);
  });
});

describe('S4: what a screen reader hears', () => {
  it('new messages, and if a message was sent, delivered or read', () => {
    const mine = { message_type: 'outgoing' } as const;
    open([message(1, '2026-12-15T12:00:00Z', mine), message(2, '2026-12-15T12:01:00Z', { ...mine, status: 'delivered' }), message(3, '2026-12-15T12:02:00Z', { ...mine, status: 'read' })]);
    renderWithProviders(<InboxMessageTimeline />);
    const log = screen.getByRole('log');
    expect(within(log).getAllByRole('img').map((tick) => tick.getAttribute('aria-label'))).toEqual(['Sent', 'Delivered', 'Read']);
  });
});

describe('S5: messages of the app', () => {
  it('an error stays until it is closed, once; the others go after 4 seconds', () => {
    vi.useFakeTimers();
    const { pushToast, dismissToast } = useUiStore.getState();
    const titles = () => useUiStore.getState().toasts.map((toast) => toast.title);
    pushToast({ type: 'success', title: 'Saved' });
    const id = pushToast({ type: 'error', title: 'Not sent' });
    expect(pushToast({ type: 'error', title: 'Not sent' })).toBe(id);
    expect(titles()).toEqual(['Saved', 'Not sent']);
    vi.advanceTimersByTime(60_000);
    expect(titles()).toEqual(['Not sent']);
    dismissToast(id);
    expect(titles()).toEqual([]);
    vi.useRealTimers();
  });
});

describe('M2: a narrow screen starts with less open', () => {
  const wide = (width: number) =>
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1]) }) as MediaQueryList);

  it.each([
    [1536, false, false],
    [1440, true, false],
    [1280, true, false],
    [1024, true, true],
  ])('%i px: customer panel closed %s, menu closed %s', (width, panel, menu) => {
    wide(width);
    useInboxStore.getState().reset();
    useUiStore.getState().reset();
    expect(useInboxStore.getState().panelCollapsed).toBe(panel);
    expect(useUiStore.getState().sidebarCollapsed).toBe(menu);
  });
});

it('12: the list shows the icon of the channel', () => {
  useInboxStore.setState({
    conversations: ['instagram_dm', 'facebook_comments', 'webchat'].map((kind, i) => conversation(i + 1, { channel: { id: i, inbox_id: i, name: kind, kind } })),
  });
  renderWithProviders(list());
  expect(screen.getByText('instagram_dm').parentElement?.querySelector('.lucide-instagram')).not.toBeNull();
  expect(screen.getByText('facebook_comments').parentElement?.querySelector('.lucide-globe')).toBeNull();
  expect(screen.getByText('webchat').parentElement?.querySelector('.lucide-globe')).not.toBeNull();
});
