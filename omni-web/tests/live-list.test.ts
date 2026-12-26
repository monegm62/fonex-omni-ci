/** Speed review 2026-12-26, finding 2: a live event changes the list by itself, without a request. */
import { describe, expect, it } from 'vitest';
import type { InboxConversationsResponse, InboxScopeCounts } from '@/app/api';
import { HELD_ROWS, LIST_ROWS, LiveList, type ListData, type ListFilters, type ListRow, type LiveChange } from '@/stores/liveList';

const ME = 7;
const NOW = Date.parse('2026-12-26T12:00:00Z');
const US = NOW * 1000;
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const ZERO: InboxScopeCounts = {
  all: 0, my_assigned: 0, all_assigned: 0, my_snoozed: 0, all_snoozed: 0, unassigned: 0, my_resolved: 0, all_resolved: 0, with_bot: 0,
};

/** minutes: since the last activity. */
function row(id: number, minutes: number, extra: Partial<ListRow> = {}): ListRow {
  return {
    id, display_id: id + 1000, status: 'open', snoozed_until: null, priority: null,
    last_activity_at: minutesAgo(minutes), activity_us: US - minutes * 60_000_000, created_at: minutesAgo(minutes + 60),
    unread_count: 0, can_reply: true, is_bot_handled: false,
    channel: { id: 3, inbox_id: 30, name: 'Web', kind: 'webchat' } as ListRow['channel'],
    workgroup: null, assignee: { id: ME, name: 'Me', initials: 'M' }, labels: [], last_message: null, read_us: US,
    contact: { id, name: `Customer ${id}`, email: `c${id}@example.test`, phone_number: `+15550100${id}`, initials: 'C' },
    ...extra,
  };
}

const other = { id: 8, name: 'Other', initials: 'O' };
const state = (item: ListRow): LiveChange['now'] => ({
  status: item.status, assignee_id: item.assignee?.id ?? null, bot: item.is_bot_handled,
  labels: item.labels.map((label) => label.slug), activity_us: item.activity_us ?? null,
});

function open(rows: ListRow[], options: Partial<ListFilters> & { scope?: string; total?: number; counts?: Partial<InboxScopeCounts>; cutoff?: string } = {}) {
  const { scope = 'my_assigned', total = rows.length, counts = {}, cutoff = minutesAgo(1440), ...filters } = options;
  const list = new LiveList();
  const answer = {
    conversations: rows,
    meta: { total, page: 1, per_page: 50, scope, scope_counts: { ...ZERO, ...counts }, history_cutoff_at: cutoff,
      show_all_filters: true, show_metadata: true, show_aggregated_sessions: true, filtered_by_assigned: false,
      listed_us: US, counted_us: US - 4_000_000 },
  } as InboxConversationsResponse;
  const all: ListFilters = { me: ME, channelId: '', label: 'all', query: '', fromAds: false, sla: '', sort: 'latest_message', includeOlder: false, ...filters };
  list.begin();
  let data: ListData = list.loaded(answer, all, NOW);
  let asks = false;
  return {
    list, answer, filters: all,
    get ids() { return data.conversations.map((item) => item.id); },
    get data() { return data; },
    get asks() { return asks; },
    send(item: ListRow, was?: ListRow | null, at = US + 1) {
      const change = was === undefined ? undefined : { was: was && state(was), now: state(item), at };
      const result = list.apply(data, { row: item, change }, NOW);
      data = result.data;
      asks = result.short || result.unsure;
      return this;
    },
    gone(displayId: number, at?: number) {
      const result = list.apply(data, { gone: displayId, at }, NOW);
      data = result.data;
      asks = result.short || result.unsure;
      return this;
    },
  };
}

describe('a row changes in place', () => {
  it('moves to the top with a new message, and shows its text, unread mark and waiting lamp', () => {
    const list = open([row(1, 1), row(2, 5), row(3, 9)]);
    const written = row(3, 0, {
      unread_count: 2, waiting_since: minutesAgo(0),
      last_message: { id: 5, content: 'Hello?', has_attachment: false, message_type: 'incoming', created_at: minutesAgo(0) },
    });
    list.send(written);
    expect(list.ids).toEqual([3, 1, 2]);
    expect(list.data.conversations[0]).toBe(written);
    expect(list.asks).toBe(false);
  });

  it('keeps the newer of two copies that arrive in the wrong order', () => {
    const list = open([row(1, 1), row(2, 5)]);
    list.send(row(2, 0, { read_us: US + 20, unread_count: 2 })).send(row(2, 3, { read_us: US + 10, unread_count: 1 }));
    expect(list.data.conversations[0]).toMatchObject({ id: 2, unread_count: 2 });
  });

  it('loses its unread mark when the assignee has read it', () => {
    const list = open([row(1, 1, { unread_count: 3 })]);
    list.send(row(1, 1, { unread_count: 0, read_us: US + 5 }));
    expect(list.data.conversations[0].unread_count).toBe(0);
  });
});

describe('the order is the order of the server', () => {
  const rows = [row(1, 30, { priority: 'low' }), row(2, 20, { priority: 'urgent' }), row(3, 10)];
  it.each([
    ['latest_message', [3, 2, 1]],
    ['highest_priority', [2, 1, 3]],
    ['oldest_assigned', [1, 2, 3]],
    ['newest_assigned', [3, 2, 1]],
  ])('%s', (sort, expected) => {
    const list = open([], { sort });
    rows.forEach((item) => list.send(item, null));
    expect(list.ids).toEqual(expected);
  });

  it('sla_due: the nearest first, without a clock last', () => {
    const due = (minutes: number) => ({ policy: 'P', kind: 'first_response', paused: false, due_at: minutesAgo(-minutes), warn_at: null, answer_due_at: null }) as unknown as ListRow['sla'];
    const list = open([], { sort: 'sla_due' });
    [row(1, 9), row(2, 8, { sla: due(50) }), row(3, 7, { sla: due(5) })].forEach((item) => list.send(item, null));
    expect(list.ids).toEqual([3, 2, 1]);
  });

  it('two activities in one second keep the order of their microseconds', () => {
    const list = open([row(1, 0, { activity_us: US + 100 })]);
    list.send(row(2, 0, { activity_us: US + 50 }), null);
    expect(list.ids).toEqual([1, 2]);
  });
});

describe('a conversation enters or leaves the filter', () => {
  it('appears when it is assigned to me and leaves when it is given away', () => {
    const list = open([row(1, 1)], { counts: { all: 9, my_assigned: 1, all_assigned: 5, unassigned: 4 } });
    list.send(row(2, 0), row(2, 0, { assignee: null }));
    expect(list.ids).toEqual([2, 1]);
    expect(list.data.total).toBe(2);
    expect(list.data.scopeCounts).toMatchObject({ all: 9, my_assigned: 2, all_assigned: 6, unassigned: 3 });

    list.send(row(2, 0, { assignee: other, read_us: US + 9 }), row(2, 0), US + 2);
    expect(list.ids).toEqual([1]);
    expect(list.data.scopeCounts).toMatchObject({ my_assigned: 1, all_assigned: 6, unassigned: 3 });
  });

  it.each([
    ['all_assigned', { assignee: other }],
    ['unassigned', { assignee: null }],
    ['my_snoozed', { status: 'snoozed' }],
    ['all_snoozed', { status: 'snoozed', assignee: other }],
    ['my_resolved', { status: 'resolved' }],
    ['all_resolved', { status: 'resolved', assignee: null }],
    ['with_bot', { status: 'pending', is_bot_handled: true, assignee: null }],
    ['with_bot', { is_bot_handled: true, assignee: null }],
    ['all', { status: 'resolved' }],
  ] as Array<[string, Partial<ListRow>]>)('is listed in %s', (scope, extra) => {
    const list = open([], { scope });
    list.send(row(5, 0, extra), null);
    expect(list.ids).toEqual([5]);
    expect(list.data.scopeCounts[scope as keyof InboxScopeCounts]).toBe(1);
  });

  it('a chat held by a bot is not in Unassigned', () => {
    const list = open([], { scope: 'unassigned' });
    expect(list.send(row(5, 0, { is_bot_handled: true, assignee: null }), null).ids).toEqual([]);
  });

  it('follows channel, label, search, ads and SLA filters', () => {
    const vip = [{ id: 1, slug: 'vip', title: 'VIP', color: '#000000' }];
    const late = { due_at: minutesAgo(1), warn_at: minutesAgo(5) } as ListRow['sla'];
    const soon = { due_at: minutesAgo(-5), warn_at: minutesAgo(1) } as ListRow['sla'];
    const cases: Array<[Partial<ListFilters>, Partial<ListRow>, Partial<ListRow>]> = [
      [{ channelId: '3' }, {}, { channel: { id: 4, inbox_id: 40, name: 'Mail', kind: 'email' } as ListRow['channel'] }],
      [{ label: 'vip' }, { labels: vip }, {}],
      [{ query: 'CUSTOMER 5' }, {}, { contact: { ...row(5, 0).contact!, name: 'Nobody' } }],
      [{ query: '1005' }, {}, { display_id: 1, contact: null }],
      [{ fromAds: true }, { from_ad: true }, {}],
      [{ sla: 'late' }, { sla: late }, { sla: soon }],
      [{ sla: 'due_soon' }, { sla: soon }, { sla: late }],
    ];
    cases.forEach(([filters, inside, outside]) => {
      const list = open([], filters);
      expect(list.send(row(5, 0, outside), null).ids).toEqual([]);
      expect(list.data.total).toBe(0);
      expect(list.send(row(5, 0, { ...inside, read_us: US + 1 })).ids).toEqual([5]);
      expect(list.send(row(5, 0, { ...outside, read_us: US + 2 })).ids).toEqual([]);
    });
  });

  it('an old resolved chat is outside the history window, an old open one is not', () => {
    const list = open([], { scope: 'all', cutoff: minutesAgo(60) });
    list.send(row(1, 90, { status: 'resolved' }), null).send(row(2, 90), null);
    expect(list.ids).toEqual([2]);
    expect(list.data.scopeCounts).toMatchObject({ all: 1, all_resolved: 0 });

    const older = open([], { scope: 'all', cutoff: minutesAgo(60), includeOlder: true });
    expect(older.send(row(1, 90, { status: 'resolved' }), null).ids).toEqual([1]);
  });
});

describe('what costs nothing', () => {
  it('an event about a chat outside the filter leaves the same list', () => {
    const list = open([row(1, 1)]);
    const before = list.data;
    list.send(row(2, 0, { assignee: other }));
    expect(list.data).toBe(before);
    expect(list.asks).toBe(false);
  });

  it('a chat I may no longer open goes, with its counters', () => {
    const list = open([row(1, 1), row(2, 2)], { counts: { all: 2, my_assigned: 2, all_assigned: 2 } });
    list.gone(1001);
    expect(list.ids).toEqual([2]);
    expect(list.data).toMatchObject({ total: 1, scopeCounts: { all: 1, my_assigned: 1, all_assigned: 1 } });
    expect(list.asks).toBe(false);
    // Not on this list: only the server knows which counters it was in.
    expect(list.gone(4444).asks).toBe(true);
  });
});

describe('a list longer than what is held', () => {
  const many = (count: number, from = 1) => Array.from({ length: count }, (_, i) => row(from + i, from + i));

  it('ignores a chat that belongs further down than the last one held', () => {
    const list = open(many(HELD_ROWS), { total: 80 });
    list.send(row(99, 500), row(99, 500, { assignee: null }));
    expect(list.ids).toHaveLength(HELD_ROWS);
    expect(list.ids).not.toContain(99);
    expect(list.data.total).toBe(81);
  });

  it('keeps the last one when only its text changes, and drops it when it moves further down', () => {
    const list = open(many(HELD_ROWS), { total: 80 });
    list.send(row(HELD_ROWS, HELD_ROWS, { unread_count: 1 }));
    expect(list.ids).toContain(HELD_ROWS);
    list.send(row(HELD_ROWS, HELD_ROWS + 10, { read_us: US + 1 }));
    expect(list.ids).not.toContain(HELD_ROWS);
  });

  it('asks the server only when fewer rows are left than the screen shows', () => {
    const list = open(many(HELD_ROWS), { total: 80 });
    for (let id = 1; id <= HELD_ROWS - LIST_ROWS; id += 1) {
      list.send(row(id, id, { status: 'resolved', read_us: US + 1 }), row(id, id), US + id);
      expect(list.asks).toBe(false);
    }
    list.send(row(40, 40, { status: 'resolved', read_us: US + 1 }), row(40, 40), US + 99);
    expect(list.asks).toBe(true);
    expect(list.data.total).toBe(80 - (HELD_ROWS - LIST_ROWS) - 1);
  });

  it('never asks when the server has nothing more', () => {
    const list = open(many(3));
    list.send(row(1, 1, { status: 'resolved', read_us: US + 1 }), row(1, 1));
    expect(list.asks).toBe(false);
    expect(list.data.total).toBe(2);
  });
});

describe('an old copy never brings a row back (M3)', () => {
  it('when it left the filter', () => {
    const list = open([row(1, 1)], { scope: 'unassigned' });
    list.send(row(5, 0, { read_us: US + 20 }), row(5, 0, { assignee: null }));
    list.send(row(5, 0, { assignee: null, read_us: US + 10 }), null);
    expect(list.ids).not.toContain(5);
  });

  it('when it was read before the list was', () => {
    expect(open([]).send(row(5, 0, { read_us: US - 1 })).ids).toEqual([]);
  });

  it('when this person may no longer open it, until they may again', () => {
    const list = open([row(1, 1), row(2, 2)]);
    list.gone(1001, US + 20).send(row(1, 0, { read_us: US + 10 }));
    expect(list.ids).toEqual([2]);
    list.send(row(1, 0, { read_us: US + 30 }));
    expect(list.ids).toEqual([1, 2]);
    // A late note about the time before that.
    list.gone(1001, US + 25);
    expect(list.ids).toEqual([1, 2]);
  });
});

describe('an answer that is older than an event', () => {
  it('gets the events that came while it was on its way', () => {
    const list = open([row(1, 1)], { counts: { all: 5, my_assigned: 1, unassigned: 4 } });
    list.list.begin();
    list.send(row(2, 0, { read_us: US + 5 }), row(2, 0, { assignee: null }), US + 5);
    const again = list.list.loaded(list.answer, list.filters, NOW);
    expect(again.conversations.map((item) => item.id)).toEqual([2, 1]);
    expect(again).toMatchObject({ total: 2, scopeCounts: { my_assigned: 2, unassigned: 3 } });
  });

  it('counts a change once: shared counters are some seconds old, my own are not', () => {
    const list = open([row(1, 1)]);
    list.send(row(1, 1), row(1, 1, { assignee: null }), US - 2_000_000);
    list.list.begin();
    const again = list.list.loaded(
      { ...list.answer, meta: { ...list.answer.meta, scope_counts: { ...ZERO, all: 9, my_assigned: 3, all_assigned: 5, unassigned: 4 } } },
      list.filters, NOW,
    );
    expect(again.scopeCounts).toMatchObject({ all: 9, my_assigned: 3, all_assigned: 6, unassigned: 3 });
    expect(again.total).toBe(1);
  });
});
