/** Screen review 2026-12-26, M1: the list goes on after the first rows. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from './renderWithProviders';
import type { InboxConversationsResponse } from '@/app/api';
import { InboxConversationList } from '@/modules/inbox/InboxConversationList';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { HELD_ROWS, LIST_ROWS, type ListRow } from '@/stores/liveList';

const US = Date.parse('2026-12-26T12:00:00Z') * 1000;
const counts = { all: 0, my_assigned: 0, all_assigned: 0, my_snoozed: 0, all_snoozed: 0, unassigned: 0, my_resolved: 0, all_resolved: 0, with_bot: 0 };

/** Row 1 is the newest. */
function row(id: number, extra: Partial<ListRow> = {}): ListRow {
  return {
    id, display_id: id, status: 'open', snoozed_until: null, priority: null, created_at: '2026-12-26T10:00:00Z',
    last_activity_at: '2026-12-26T11:00:00Z', activity_us: US - id * 1000, unread_count: 0, can_reply: true, is_bot_handled: false,
    channel: { id: 3, inbox_id: 30, name: 'Web', kind: 'webchat' } as ListRow['channel'], workgroup: null,
    assignee: { id: 7, name: 'Me', initials: 'M' }, labels: [], last_message: null, read_us: US, cursor: `place-${id}`,
    contact: { id: id + 500, name: `Customer ${id}`, email: null, phone_number: null, initials: 'C' }, ...extra,
  };
}

const from = (first: number, count: number) => Array.from({ length: count }, (_, i) => row(first + i));

describe('a list longer than one page', () => {
  const list = vi.fn();
  /** What the server has, in its order. */
  let server: ListRow[] = [];
  const answer = (after?: string): InboxConversationsResponse => {
    const start = after ? server.findIndex((item) => item.id > Number(after.slice(6))) : 0;
    const conversations = start === -1 ? [] : server.slice(start, start + HELD_ROWS);
    const meta = after ? { per_page: 50, scope: 'my_assigned', listed_us: US } : {
      total: server.length, page: 1, per_page: 50, scope: 'my_assigned', scope_counts: { ...counts, my_assigned: server.length }, history_cutoff_at: null,
      show_all_filters: true, show_metadata: true, show_aggregated_sessions: true, filtered_by_assigned: false, listed_us: US, counted_us: US,
    };
    return { conversations, meta } as InboxConversationsResponse;
  };
  const store = () => useInboxStore.getState();
  const ids = () => store().conversations.map((item) => item.id);
  const send = (item: ListRow) => store().handleCableEvent('conversation.updated', { id: item.id, row: item });

  beforeEach(async () => {
    server = from(1, 120);
    list.mockReset();
    list.mockImplementation(async (params: { after?: string }) => answer(params.after));
    vi.spyOn(useAuthStore.getState().api, 'listInboxConversations').mockImplementation(list);
    useAuthStore.setState({ user: { id: 1, chatwoot_user_id: 7, role: 'agent' } as never });
    await store().fetchConversations(true);
  });

  afterEach(() => {
    useInboxStore.getState().reset();
    useAuthStore.setState({ user: null });
    vi.restoreAllMocks();
  });

  async function readOn(times: number) {
    for (let n = 0; n < times; n += 1) {
      await act(async () => store().showMoreRows());
    }
  }

  it('reaches the last conversation, each one once, with the filters of the list', async () => {
    await readOn(6);
    expect(ids()).toEqual(server.map((item) => item.id));
    expect(store().shownRows).toBeGreaterThanOrEqual(120);
    expect(list.mock.calls.map(([params]) => params.after)).toEqual([undefined, 'place-50', 'place-100']);
    expect(list.mock.calls[1][0]).toMatchObject({ scope: 'my_assigned', sort: 'latest_message', per_page: HELD_ROWS });
    await readOn(3);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('asks for one page at a time', async () => {
    let done: (value: unknown) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    store().showMoreRows();
    store().showMoreRows();
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => done(answer('place-50')));
    expect(ids()).toHaveLength(100);
  });

  it('keeps rows right that move while the page is on its way', async () => {
    let done: (value: unknown) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    store().showMoreRows();
    // 70 writes and goes to the top; 60 is given away; 50, the last one held, is resolved; 200 is new.
    send(row(70, { activity_us: US + 1, read_us: US + 1 }));
    send(row(60, { assignee: { id: 8, name: 'Other', initials: 'O' }, read_us: US + 2 }));
    send(row(50, { status: 'resolved', read_us: US + 3 }));
    send(row(200, { activity_us: US + 4, read_us: US + 4 }));
    await act(async () => done(answer('place-50')));
    const expected = [200, 70, ...from(1, 100).map((item) => item.id).filter((id) => ![50, 60, 70].includes(id))];
    expect(ids()).toEqual(expected);
  });

  it('a reload keeps the rows the reader has scrolled to; another filter starts at the top again', async () => {
    await readOn(3);
    const shown = store().shownRows;
    expect(shown).toBe(100);
    list.mockClear();
    await act(async () => store().fetchConversations(true));
    expect(list.mock.calls.map(([params]) => params.after)).toEqual([undefined, 'place-50']);
    expect(ids()).toHaveLength(100);
    expect(store().shownRows).toBe(shown);

    list.mockClear();
    useInboxStore.setState({ scope: 'all_assigned' });
    await act(async () => store().fetchConversations(true));
    expect(list).toHaveBeenCalledTimes(1);
    expect(store().shownRows).toBe(LIST_ROWS);
  });

  it('drops a page of a filter that is no longer chosen', async () => {
    let done: (value: unknown) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    store().showMoreRows();
    server = from(1, 3);
    useInboxStore.setState({ searchQuery: 'Customer' });
    await act(async () => store().fetchConversations(true));
    await act(async () => done({ conversations: from(51, 50), meta: {} }));
    expect(ids()).toEqual([1, 2, 3]);
    expect(store().moreLoading).toBe(false);
  });

  it('back at the top it holds only the first rows, and can go on again', async () => {
    await readOn(3);
    store().showFirstRows();
    expect(store().shownRows).toBe(LIST_ROWS);
    expect(ids()).toHaveLength(HELD_ROWS);
    await readOn(3);
    expect(ids()).toHaveLength(120);
  });

  it('shows more rows near the end, and a button after a page that did not come', async () => {
    renderWithProviders(<InboxConversationList onSelect={vi.fn()} onFiltersChanged={vi.fn()} onResetFilters={vi.fn()} onOpenOutboundEmail={vi.fn()} onOpenOutboundTemplate={vi.fn()} />);
    const rows = () => screen.getAllByTestId(/^conversation-item-/);
    expect(rows()).toHaveLength(LIST_ROWS);
    list.mockRejectedValueOnce(new Error('offline'));
    const box = screen.getByTestId('inbox-list-rows');
    Object.defineProperties(box, { scrollHeight: { get: () => rows().length * 92 }, clientHeight: { value: 600 } });
    box.scrollTop = 1600;
    await act(async () => { fireEvent.scroll(box); });
    expect(rows()).toHaveLength(HELD_ROWS);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load more' })); });
    expect(ids()).toHaveLength(100);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  const draw = () =>
    renderWithProviders(<InboxConversationList onSelect={vi.fn()} onFiltersChanged={vi.fn()} onResetFilters={vi.fn()} onOpenOutboundEmail={vi.fn()} onOpenOutboundTemplate={vi.fn()} />);

  it('says that the list could not be read, shows no rows of another filter, and tries again (P1)', async () => {
    draw();
    list.mockRejectedValueOnce(new Error('offline'));
    useInboxStore.setState({ scope: 'all_assigned' });
    await act(async () => store().fetchConversations(true));
    expect(screen.getByTestId('load-failed')).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^conversation-item-/)).toHaveLength(0);
    expect(screen.queryByTestId('inbox-list-empty')).not.toBeInTheDocument();
    list.mockClear();
    act(() => { send(row(500, { activity_us: US + 5 })); });
    await act(async () => store().loadNextPage());
    expect(list).not.toHaveBeenCalled();
    expect(ids()).toEqual([]);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(screen.queryByTestId('load-failed')).not.toBeInTheDocument();
    expect(ids()).toHaveLength(HELD_ROWS);
  });

  it('keeps its rows when the same list could not be read again, and says so (P1)', async () => {
    draw();
    list.mockRejectedValueOnce(new Error('offline'));
    await act(async () => store().fetchConversations(true));
    expect(screen.getByTestId('load-failed')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^conversation-item-/)).toHaveLength(LIST_ROWS);
    await act(async () => store().loadNextPage());
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads four pages again at most (P2)', async () => {
    server = from(1, 400);
    await act(async () => store().fetchConversations(true));
    await readOn(14);
    expect(ids().length).toBeGreaterThan(300);
    list.mockClear();
    await act(async () => store().fetchConversations(true));
    expect(list).toHaveBeenCalledTimes(4);
    expect(ids()).toHaveLength(200);
    expect(store().shownRows).toBeLessThanOrEqual(200);
    await readOn(3);
    expect(ids().length).toBeGreaterThan(200);
  });

  function boxOf(height: number) {
    const box = screen.getByTestId('inbox-list-rows');
    const rows = () => screen.queryAllByTestId(/^conversation-item-/).length;
    Object.defineProperties(box, { scrollHeight: { configurable: true, get: () => Math.max(height, rows() * 92) }, clientHeight: { configurable: true, value: height } });
    return box;
  }

  it('goes on for a reader who waits at the end while the list is read again (P3)', async () => {
    draw();
    const box = boxOf(600);
    let done: () => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => { done = () => resolve(answer()); }));
    let reload: Promise<void> = Promise.resolve();
    act(() => { reload = store().fetchConversations(true); });
    for (const rows of [25, 50]) {
      box.scrollTop = rows * 92 - 600;
      await act(async () => { fireEvent.scroll(box); });
    }
    list.mockClear();
    await act(async () => { done(); await reload; });
    expect(list.mock.calls.map(([params]) => params.after)).toEqual(['place-50']);
  });

  it('fills a very tall screen, and stops there (P5)', async () => {
    draw();
    boxOf(5_000);
    await act(async () => store().fetchConversations(true));
    expect(screen.getAllByTestId(/^conversation-item-/).length * 92).toBeGreaterThan(5_000);
    expect(list.mock.calls.length).toBeLessThan(5);
  });

  it('starts at the top when older conversations are added (P6)', async () => {
    draw();
    const box = boxOf(600);
    box.scrollTop = 900;
    act(() => useInboxStore.setState({ includeOlder: true }));
    expect(box.scrollTop).toBe(0);
  });

  it('keeps the focus in the list when "Load more" goes, and announces the loading (P8)', async () => {
    draw();
    list.mockRejectedValueOnce(new Error('offline'));
    await act(async () => store().loadNextPage());
    const button = screen.getByRole('button', { name: 'Load more' });
    button.focus();
    let done: (value: unknown) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
    act(() => useInboxStore.setState({ shownRows: HELD_ROWS }));
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByTestId('inbox-list-rows')).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    await act(async () => done({ conversations: from(51, 50), meta: {} }));
  });
});
