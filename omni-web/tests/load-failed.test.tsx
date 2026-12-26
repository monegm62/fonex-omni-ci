import type { ReactElement } from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { ContactsListView } from '@/modules/contacts/ContactsListView';
import { CustomFieldsTemplatesView } from '@/modules/custom-fields/CustomFieldsTemplatesView';
import { FaqListView } from '@/modules/faq/FaqListView';
import { MonitorInteractionsTab } from '@/modules/monitor/MonitorInteractionsTab';
import { MonitorMembersTab } from '@/modules/monitor/MonitorMembersTab';
import { MonitorOverviewCards } from '@/modules/monitor/MonitorOverviewCards';
import { MonitorWorkgroupsTab } from '@/modules/monitor/MonitorWorkgroupsTab';
import { TicketsListView } from '@/modules/tickets/TicketsListView';
import { WorkgroupsListView } from '@/modules/workgroups/WorkgroupsListView';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

const nothing = vi.fn();
const EMPTY = /No \w+ (match|found|configured|available)|No FAQs/i;

interface Case {
  name: string;
  call: string;
  view: ReactElement;
  start?: () => void;
}

const CASES: Case[] = [
  { name: 'tickets', call: 'listTickets', view: <TicketsListView /> },
  { name: 'contacts', call: 'listContacts', view: <ContactsListView /> },
  { name: 'FAQ', call: 'listFaqs', view: <FaqListView /> },
  { name: 'custom fields', call: 'listCustomFieldTemplates', view: <CustomFieldsTemplatesView /> },
  { name: 'workgroups', call: 'listWorkgroups', view: <WorkgroupsListView /> },
  {
    name: 'monitor, workgroups',
    call: 'listMonitorWorkgroups',
    view: <MonitorWorkgroupsTab />,
    start: () => void useMonitorStore.getState().fetchWorkgroups(),
  },
  {
    name: 'monitor, members',
    call: 'listMonitorMembers',
    view: <MonitorMembersTab onOpenDetails={nothing} onRequestSetOffline={nothing} />,
    start: () => void useMonitorStore.getState().fetchMembers(),
  },
  {
    name: 'monitor, conversations',
    call: 'listMonitorInteractions',
    view: <MonitorInteractionsTab onRequestResolve={nothing} onRequestTransfer={nothing} />,
    start: () => void useMonitorStore.getState().fetchInteractions(),
  },
];

describe('a list that could not be read', () => {
  beforeEach(() => {
    setAppLocale('en');
    useAuthStore.setState({ role: 'admin' });
  });

  it.each(CASES)('$name: says so and offers to try again, never that it is empty', async ({ call, view, start }) => {
    const user = userEvent.setup();
    const api = useAuthStore.getState().api as unknown as Record<string, () => Promise<unknown>>;
    for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(api))) {
      if (/^(list|get)/.test(name)) vi.spyOn(api, name).mockRejectedValue(new Error('server down'));
    }
    const read = vi.spyOn(api, call).mockRejectedValue(new Error('server down'));
    renderWithProviders(view);
    start?.();

    expect(await screen.findByTestId('load-failed')).toHaveTextContent('We could not load this');
    expect(document.body.textContent).not.toMatch(EMPTY);
    const before = read.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before));
  });
});

describe('the numbers above the monitor', () => {
  it('are a line, not zeros, when they could not be read', async () => {
    vi.spyOn(useAuthStore.getState().api, 'getMonitorOverview').mockRejectedValue(new Error('server down'));
    await useMonitorStore.getState().fetchOverview();
    expect(useMonitorStore.getState().failed.overview).toBe(true);
    renderWithProviders(
      <MonitorOverviewCards overview={useMonitorStore.getState().overview} failed onSelectStatus={nothing} />
    );
    expect(screen.getByTestId('overview-count-queued')).toHaveTextContent('—');
  });
});

describe('a link to a contact that was merged', () => {
  it('leads to the contact that is left', async () => {
    useAuthStore.setState({ initialized: true, isAuthenticated: true });
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] } as never);
    const get = vi.spyOn(api, 'getContact').mockResolvedValue({
      contact: { id: 9, name: 'Mona Left', initials: 'ML', tags: [], custom_attributes: {} }, conversations: [], tickets: [], notes: [],
    } as never);
    const { router } = renderAppRouter(['/service-desk/contacts/5']);
    expect((await screen.findAllByText('Mona Left')).length).toBeGreaterThan(0);
    expect(router.state.location.pathname).toBe('/service-desk/contacts/9');
    expect(get).toHaveBeenCalledWith('5');
  });
});
