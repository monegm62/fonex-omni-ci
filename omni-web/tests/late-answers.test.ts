import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth.store';
import { useContactsStore } from '@/stores/contacts.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { useFaqStore } from '@/stores/faq.store';
import { useMentionsStore } from '@/stores/mentions.store';
import { useMonitorStore } from '@/stores/monitor.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useReportsStore } from '@/stores/reports.store';
import { resetAllFeatureStores } from '@/stores/resetAllStores';
import { useTicketsStore } from '@/stores/tickets.store';

const meta = { total: 1, page: 1, computed_at: '2026-12-26T10:00:00Z', filtered_by_assigned: false, cadence: null };
const row = (name: string) => [{ id: 1, name, title: name, subject: name }];

interface Case {
  name: string;
  call: string;
  answer: (name: string) => unknown;
  load: () => Promise<unknown>;
  shown: () => string;
  failed?: () => boolean;
}

const CASES: Case[] = [
  {
    name: 'tickets',
    call: 'listTickets',
    answer: (n) => ({ tickets: row(n), meta }),
    load: () => useTicketsStore.getState().fetchTickets(),
    shown: () => JSON.stringify(useTicketsStore.getState().tickets),
    failed: () => useTicketsStore.getState().error !== null,
  },
  {
    name: 'ticket options',
    call: 'getTicketOptions',
    answer: (n) => ({ workgroups: row(n) }),
    load: () => useTicketsStore.getState().fetchOptions(),
    shown: () => JSON.stringify(useTicketsStore.getState().options ?? ''),
  },
  {
    name: 'saved filters',
    call: 'listTicketSavedFilters',
    answer: (n) => ({ presets: [], saved_filters: row(n) }),
    load: () => useTicketsStore.getState().fetchSavedFilters(),
    shown: () => JSON.stringify(useTicketsStore.getState().savedFilters),
  },
  {
    name: 'contacts',
    call: 'listContacts',
    answer: (n) => ({ contacts: row(n), meta }),
    load: () => useContactsStore.getState().fetchContacts(),
    shown: () => JSON.stringify(useContactsStore.getState().contacts),
    failed: () => useContactsStore.getState().error !== null,
  },
  {
    name: 'one contact',
    call: 'getContact',
    answer: (n) => ({ contact: { id: 1, name: n } }),
    load: () => useContactsStore.getState().fetchContactDetail(1),
    shown: () => JSON.stringify(useContactsStore.getState().activeDetail ?? ''),
    failed: () => useContactsStore.getState().detailError !== null,
  },
  {
    name: 'contact tags',
    call: 'listContactTags',
    answer: (n) => ({ tags: row(n) }),
    load: () => useContactsStore.getState().fetchTags(),
    shown: () => JSON.stringify(useContactsStore.getState().tags),
  },
  {
    name: 'FAQ',
    call: 'listFaqs',
    answer: (n) => ({ faqs: row(n), languages: ['en'], counts_by_language: {}, meta }),
    load: () => useFaqStore.getState().fetchFaqs(),
    shown: () => JSON.stringify(useFaqStore.getState().faqs),
    failed: () => useFaqStore.getState().error !== null,
  },
  {
    name: 'custom fields',
    call: 'listCustomFieldTemplates',
    answer: (n) => ({ templates: row(n) }),
    load: () => useCustomFieldsStore.getState().fetchTemplates(),
    shown: () => JSON.stringify(useCustomFieldsStore.getState().templates),
    failed: () => useCustomFieldsStore.getState().error !== null,
  },
  {
    name: 'mentions',
    call: 'listMentions',
    answer: (n) => ({ mentions: row(n), unread_count: 1 }),
    load: () => useMentionsStore.getState().load(),
    shown: () => JSON.stringify(useMentionsStore.getState().mentions),
  },
  {
    name: 'reports',
    call: 'getReportsCatalog',
    answer: (n) => ({ dashboards: row(n), options: null }),
    load: () => useReportsStore.getState().fetchCatalog(),
    shown: () => JSON.stringify(useReportsStore.getState().dashboards),
    failed: () => useReportsStore.getState().error !== null,
  },
  {
    name: 'monitor cards',
    call: 'getMonitorOverview',
    answer: (n) => ({ overview: { all: n }, meta }),
    load: () => useMonitorStore.getState().fetchOverview(),
    shown: () => JSON.stringify(useMonitorStore.getState().overview),
    failed: () => useMonitorStore.getState().failed.overview,
  },
  {
    name: 'monitor workgroups',
    call: 'listMonitorWorkgroups',
    answer: (n) => ({ workgroups: row(n), meta }),
    load: () => useMonitorStore.getState().fetchWorkgroups(),
    shown: () => JSON.stringify(useMonitorStore.getState().workgroups),
    failed: () => useMonitorStore.getState().failed.workgroups,
  },
  {
    name: 'monitor members',
    call: 'listMonitorMembers',
    answer: (n) => ({ members: row(n), meta }),
    load: () => useMonitorStore.getState().fetchMembers(),
    shown: () => JSON.stringify(useMonitorStore.getState().members),
    failed: () => useMonitorStore.getState().failed.members,
  },
  {
    name: 'monitor conversations',
    call: 'listMonitorInteractions',
    answer: (n) => ({ interactions: row(n), meta }),
    load: () => useMonitorStore.getState().fetchInteractions(),
    shown: () => JSON.stringify(useMonitorStore.getState().interactions),
    failed: () => useMonitorStore.getState().failed.interactions,
  },
  {
    name: 'my own state',
    call: 'getMyAgentState',
    answer: (n) => ({ agent_state: { state: 'offline', not_ready_reason_name: n }, workgroups: row(n), not_ready_reasons: [] }),
    load: () => {
      useAuthStore.setState({ isAuthenticated: true });
      return usePresenceStore.getState().load();
    },
    shown: () => JSON.stringify(usePresenceStore.getState().workgroups),
  },
];

/** Every question to the server waits until the test answers it. */
function server(call: string) {
  const waiting: Array<{ answer: (value: unknown) => void; fail: () => void }> = [];
  const api = useAuthStore.getState().api as unknown as Record<string, () => Promise<unknown>>;
  vi.spyOn(api, call).mockImplementation(
    () => new Promise((resolve, reject) => waiting.push({ answer: resolve, fail: () => reject(new Error('down')) }))
  );
  return waiting;
}

describe.each(CASES)('$name', ({ call, answer, load, shown, failed }) => {
  beforeEach(() => vi.restoreAllMocks());

  it('a late answer of the company before is not written into this one', async () => {
    const waiting = server(call);
    const before = load();
    resetAllFeatureStores();
    waiting[0].answer(answer('Company A'));
    await before;
    expect(shown()).not.toContain('Company A');
  });

  it('of two questions, the last one counts, whichever answer comes last', async () => {
    const waiting = server(call);
    const [first, second] = [load(), load()];
    waiting[1].answer(answer('new'));
    await second;
    waiting[0].answer(answer('old'));
    await first;
    expect(shown()).toContain('new');
    expect(shown()).not.toContain('old');
  });

  it('a late failure does not hide a good answer', async () => {
    const waiting = server(call);
    const [first, second] = [load(), load()];
    waiting[1].answer(answer('new'));
    await second;
    waiting[0].fail();
    await first.catch(() => undefined);
    expect(shown()).toContain('new');
    if (failed) expect(failed()).toBe(false);
  });
});

describe('the signed-in person', () => {
  it('stays in the company chosen last', async () => {
    const waiting = server('getMe');
    const me = (id: number) => ({
      user: { id: 1, preferred_locale: 'en' }, role: 'admin', permissions: {}, workspaces: [], branding: {}, active_workspace: { id, name: `W${id}` },
    });
    useAuthStore.setState({ accessToken: 't' });
    const first = useAuthStore.getState().selectWorkspace(1);
    const second = useAuthStore.getState().selectWorkspace(2);
    waiting[1].answer(me(2));
    await second;
    waiting[0].answer(me(1));
    await first;
    expect(useAuthStore.getState().activeWorkspace?.id).toBe(2);
    expect(window.localStorage.getItem('fonex_omni_workspace_id')).toBe('2');
  });
});
