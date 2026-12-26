import type { InboxConversationSummary, InboxConversationsResponse, InboxScopeCounts } from '@/app/api';

/** Rows on screen at the start. The list holds twice as many, so a row that leaves is replaced without a request. */
export const LIST_ROWS = 25;
export const HELD_ROWS = 50;

/** The rows of a next page after the ones held. Of two copies the later one counts. */
export function joinRows(held: ListRow[], page: ListRow[]): ListRow[] {
  const next = new Map(page.map((row) => [row.id, row]));
  const kept = held.filter((row) => (next.get(row.id)?.read_us ?? 0) <= (row.read_us ?? 0));
  const ids = new Set(kept.map((row) => row.id));
  return [...kept, ...page.filter((row) => !ids.has(row.id))];
}
/** Longer than the server keeps its shared counters. */
const REMEMBER_US = 30_000_000;
/** Conversations whose last known time is kept: more than a minute of a busy company. */
const REMEMBER_ROWS = 2_000;

export type ListRow = InboxConversationSummary;

/** What the counters and filters read of a conversation. */
interface CountState {
  status: ListRow['status'];
  assignee_id: number | null;
  bot: boolean;
  labels: string[];
  activity_us: number | null;
}

/** `was` null: this person's counters did not know the conversation yet. `at`: server time in microseconds. */
export interface LiveChange {
  was: CountState | null;
  now: CountState;
  at: number;
}

export interface LiveEvent {
  row?: ListRow;
  change?: LiveChange;
  /** Display id of a conversation this person may no longer open. */
  gone?: number;
  /** When it was gone, server time in microseconds. */
  at?: number;
}

export interface ListFilters {
  /** chatwoot_user_id */
  me: number | null;
  channelId: string;
  label: string;
  query: string;
  fromAds: boolean;
  sla: string;
  sort: string;
  includeOlder: boolean;
}

export interface ListData {
  conversations: ListRow[];
  total: number;
  scopeCounts: InboxScopeCounts;
}

interface View extends ListFilters {
  scope: string;
  windowFrom: number | null;
  listedUs: number;
  countedUs: number;
  receivedAt: number;
}

const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

const time = (iso: string | null | undefined): number | null => (iso ? new Date(iso).getTime() : null);

const activity = (row: ListRow): number => row.activity_us ?? (time(row.last_activity_at) ?? 0) * 1000;

function stateOf(row: ListRow): CountState {
  return {
    status: row.status,
    assignee_id: row.assignee?.id ?? null,
    // The server's is_bot_handled: pending, or held by a bot.
    bot: row.is_bot_handled,
    labels: row.labels.map((label) => label.slug),
    activity_us: activity(row),
  };
}

/** The scopes of Omni::InboxQueryService that count this conversation. */
function scopesOf(state: CountState, me: number | null, windowFrom: number | null): Array<keyof InboxScopeCounts> {
  const { status, assignee_id: assignee, bot } = state;
  if (windowFrom !== null && status !== 'open' && (state.activity_us ?? 0) < windowFrom) return [];
  const mine = me !== null && assignee === me;
  const scopes: Array<keyof InboxScopeCounts> = ['all'];
  if (status === 'open' && mine) scopes.push('my_assigned');
  if (status === 'open' && assignee !== null) scopes.push('all_assigned');
  if (status === 'snoozed' && mine) scopes.push('my_snoozed');
  if (status === 'snoozed') scopes.push('all_snoozed');
  if (status === 'open' && assignee === null && !bot) scopes.push('unassigned');
  if (status === 'resolved' && mine) scopes.push('my_resolved');
  if (status === 'resolved') scopes.push('all_resolved');
  if (status === 'pending' || bot) scopes.push('with_bot');
  return scopes;
}

function matchesQuery(row: ListRow, query: string): boolean {
  if (!query) return true;
  const { name, email, phone_number: phone } = row.contact ?? {};
  if ([name, email, phone].some((text) => text?.toLowerCase().includes(query.toLowerCase()))) return true;
  return /^\d+$/.test(query) && row.display_id === Number(query);
}

function matchesSla(row: ListRow, wanted: string, nowMs: number): boolean {
  const due = time(row.sla?.due_at);
  if (wanted === 'late') return due !== null && due <= nowMs;
  if (wanted === 'due_soon') return due !== null && due > nowMs && (time(row.sla?.warn_at) ?? Infinity) <= nowMs;
  return true;
}

const byNumber = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);

/** Omni::InboxQueryService#apply_sort. */
export function compareRows(a: ListRow, b: ListRow, sort: string): number {
  const oldest = byNumber(time(a.created_at) ?? 0, time(b.created_at) ?? 0) || byNumber(a.id, b.id);
  switch (sort) {
    case 'newest_assigned':
      return -oldest;
    case 'latest_message':
      return byNumber(activity(b), activity(a)) || byNumber(b.id, a.id);
    case 'highest_priority':
      return (
        byNumber(PRIORITIES.indexOf(b.priority ?? ''), PRIORITIES.indexOf(a.priority ?? '')) ||
        byNumber(activity(b), activity(a)) ||
        byNumber(b.id, a.id)
      );
    case 'sla_due':
      return byNumber(time(a.sla?.due_at) ?? Infinity, time(b.sla?.due_at) ?? Infinity) || oldest;
    default:
      return oldest;
  }
}

/**
 * Keeps the conversation list right from live events, without asking the server.
 * The rows it holds are always the first ones of the filter: a row that belongs after the last
 * one held stays out while the server has more.
 */
export class LiveList {
  private view: View | null = null;
  private hasMore = false;
  /** Rows it may hold: more than HELD_ROWS once the reader has scrolled down. */
  private keep = HELD_ROWS;
  /** The next page is on its way: it starts after the last row held now. */
  private paging = false;
  /** Events since the running request started: its answer may not know them. */
  private missed: LiveEvent[] | null = null;
  /** Display id of rows not on the list, and when they were read last: an older copy must not bring them back. */
  private left = new Map<number, number>();
  private changes: Array<{ row?: ListRow; change: LiveChange }> = [];

  /** The server has rows after the last one held. */
  get more(): boolean {
    return this.hasMore;
  }

  /** A list request starts. */
  begin(): void {
    this.missed = [];
    this.paging = false;
  }

  /** The request for the next page starts. */
  beginPage(): void {
    this.missed = [];
    this.paging = true;
  }

  /** No answer came. */
  failed(): void {
    this.missed = null;
    this.paging = false;
  }

  /** The next page, with the events that came while it was on its way. */
  page(data: ListData, rows: ListRow[], now = Date.now()): ListData {
    const missed = this.missed ?? [];
    this.missed = null;
    this.paging = false;
    this.hasMore = rows.length >= HELD_ROWS;
    let next: ListData = { ...data, conversations: joinRows(data.conversations, rows) };
    this.keep = Math.max(HELD_ROWS, next.conversations.length);
    if (this.view) for (const event of missed) next = this.place(next, this.view, event, now);
    return this.hasMore ? next : { ...next, total: next.conversations.length };
  }

  /** The reader is at the top again: the first rows are enough. */
  onlyFirst(data: ListData): ListData {
    if (this.paging || data.conversations.length <= HELD_ROWS) return data;
    this.keep = HELD_ROWS;
    this.hasMore = true;
    return { ...data, conversations: data.conversations.slice(0, HELD_ROWS) };
  }

  reset(): void {
    this.view = null;
    this.missed = null;
    this.changes = [];
    this.left.clear();
    this.hasMore = false;
    this.keep = HELD_ROWS;
    this.paging = false;
  }

  /** The answer, brought up to date with the events it does not know. */
  loaded(answer: InboxConversationsResponse, filters: ListFilters, now = Date.now()): ListData {
    const { meta } = answer;
    const missed = this.missed ?? [];
    this.missed = null;
    this.hasMore = meta.total > answer.conversations.length;
    this.keep = Math.max(HELD_ROWS, answer.conversations.length);
    if (meta.listed_us === undefined) {
      this.view = null;
      return { conversations: answer.conversations, total: meta.total, scopeCounts: meta.scope_counts };
    }
    const view: View = {
      ...filters,
      scope: meta.scope,
      windowFrom: meta.history_cutoff_at && !filters.includeOlder ? (time(meta.history_cutoff_at) ?? 0) * 1000 : null,
      listedUs: meta.listed_us,
      countedUs: meta.counted_us ?? meta.listed_us,
      receivedAt: now,
    };
    this.view = view;
    let data: ListData = { conversations: answer.conversations, total: meta.total, scopeCounts: meta.scope_counts };
    for (const { row, change } of this.changes) data = this.count(data, view, change, row, now);
    for (const event of missed) data = this.place(data, view, event, now);
    return data;
  }

  /** `short`: the server has rows this list should show. `unsure`: the counters could not follow. */
  apply(data: ListData, event: LiveEvent, now = Date.now()): { data: ListData; short: boolean; unsure: boolean } {
    this.missed?.push(event);
    const { view } = this;
    if (event.change) {
      const { at } = event.change;
      this.changes = [...this.changes.filter((old) => old.change.at > at - REMEMBER_US), { row: event.row, change: event.change }];
    }
    if (!view) return { data, short: false, unsure: false };

    let next = data;
    let unsure = false;
    if (event.change) next = this.count(next, view, event.change, event.row, now);
    if (event.gone !== undefined) {
      const held = data.conversations.find((row) => row.display_id === event.gone && !this.isOlder(event.at, row));
      unsure = !held && !data.conversations.some((row) => row.display_id === event.gone);
      if (held) {
        next = this.move(next, scopesOf(stateOf(held), view.me, this.windowFrom(view, now)), [], () => true);
        next = { ...next, total: Math.max(0, next.total - 1) };
      }
    }
    next = this.place(next, view, event, now);
    if (!this.hasMore && next !== data) next = { ...next, total: next.conversations.length };
    return { data: next, short: this.hasMore && next.conversations.length < LIST_ROWS, unsure };
  }

  private serverNow(view: View, now: number): number {
    return view.listedUs + (now - view.receivedAt) * 1000;
  }

  private windowFrom(view: View, now: number): number | null {
    return view.windowFrom === null ? null : view.windowFrom + (now - view.receivedAt) * 1000;
  }

  private belongs(row: ListRow, state: CountState, view: View, now: number): boolean {
    return (
      scopesOf(state, view.me, this.windowFrom(view, now)).some((scope) => scope === view.scope) &&
      (!view.channelId || row.channel.id === Number(view.channelId)) &&
      (view.label === 'all' || state.labels.includes(view.label)) &&
      (!view.fromAds || row.from_ad === true) &&
      matchesQuery(row, view.query) &&
      matchesSla(row, view.sla, this.serverNow(view, now) / 1000)
    );
  }

  private count(data: ListData, view: View, change: LiveChange, row: ListRow | undefined, now: number): ListData {
    const from = this.windowFrom(view, now);
    const was = change.was ? scopesOf(change.was, view.me, from) : [];
    const is = scopesOf(change.now, view.me, from);
    const listed = (state: CountState | null): boolean => Boolean(row && state && this.belongs(row, state, view, now));
    const own = change.at > view.listedUs;
    const next = this.move(data, was, is, (scope) => (scope.startsWith('my_') ? own : change.at > view.countedUs));
    if (!own) return next;
    const step = Number(listed(change.now)) - Number(listed(change.was));
    return step === 0 ? next : { ...next, total: Math.max(0, next.total + step) };
  }

  private move(
    data: ListData,
    was: Array<keyof InboxScopeCounts>,
    is: Array<keyof InboxScopeCounts>,
    news: (scope: keyof InboxScopeCounts) => boolean
  ): ListData {
    const counts = { ...data.scopeCounts };
    let changed = false;
    const step = (scope: keyof InboxScopeCounts, by: number): void => {
      if (!news(scope)) return;
      counts[scope] = Math.max(0, counts[scope] + by);
      changed = true;
    };
    was.filter((scope) => !is.includes(scope)).forEach((scope) => step(scope, -1));
    is.filter((scope) => !was.includes(scope)).forEach((scope) => step(scope, 1));
    return changed ? { ...data, scopeCounts: counts } : data;
  }

  private place(data: ListData, view: View, event: LiveEvent, now: number): ListData {
    const { row } = event;
    if (!row) {
      if (event.gone === undefined) return data;
      this.remember(event.gone, event.at ?? 0);
      const left = data.conversations.filter((item) => item.display_id !== event.gone || this.isOlder(event.at, item));
      return left.length === data.conversations.length ? data : { ...data, conversations: left };
    }
    const held = data.conversations.find((item) => item.id === row.id);
    // An older copy that arrived late.
    const readUs = row.read_us ?? 0;
    if (held ? (held.read_us ?? 0) > readUs : readUs < Math.max(view.listedUs, this.left.get(row.display_id) ?? 0)) return data;
    const next = this.put(data, view, row, held, now);
    if (!next.conversations.some((item) => item.id === row.id)) this.remember(row.display_id, readUs);
    return next;
  }

  private isOlder(at: number | undefined, held: ListRow): boolean {
    return at !== undefined && at < (held.read_us ?? 0);
  }

  private remember(displayId: number, us: number): void {
    const known = Math.max(us, this.left.get(displayId) ?? 0);
    this.left.delete(displayId);
    this.left.set(displayId, known);
    if (this.left.size > REMEMBER_ROWS) this.left.delete(this.left.keys().next().value!);
  }

  private put(data: ListData, view: View, row: ListRow, held: ListRow | undefined, now: number): ListData {
    const belongs = this.belongs(row, stateOf(row), view, now);
    if (!held && !belongs) return data;

    const rest = data.conversations.filter((item) => item.id !== row.id);
    if (!belongs) return { ...data, conversations: rest };
    const found = rest.findIndex((item) => compareRows(row, item, view.sort) < 0);
    const at = found === -1 ? rest.length : found;
    // After the last one held there may be others we do not know.
    const known = !this.hasMore || at < rest.length || (held !== undefined && compareRows(row, held, view.sort) <= 0);
    if (!known) return held ? { ...data, conversations: rest } : data;
    const conversations = [...rest.slice(0, at), row, ...rest.slice(at)];
    // While the next page is on its way no row may go: that page starts after the last one.
    if (this.paging || conversations.length <= this.keep) return { ...data, conversations };
    this.hasMore = true;
    return { ...data, conversations: conversations.slice(0, this.keep) };
  }
}
