import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import type { SlaClock, SlaSettings } from '@/app/api';
import { lampLevel } from '@/modules/inbox/WaitingLamp';
import { MonitorOverviewCards } from '@/modules/monitor/MonitorOverviewCards';
import { SlaBadge } from '@/modules/sla/SlaBadge';
import { SlaReportPanel } from '@/modules/sla/SlaReportPanel';
import { SlaSettingsView } from '@/modules/sla/SlaSettingsView';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { usePushStore } from '@/stores/push.store';
import { renderWithProviders } from './renderWithProviders';

const request = vi.fn();
let settings: SlaSettings;

const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const clock = (over: Partial<SlaClock> = {}): SlaClock => ({
  policy: 'Standard',
  kind: 'first_response',
  paused: false,
  due_at: iso(30.5),
  warn_at: iso(20),
  answer_due_at: iso(30),
  ...over,
});

beforeEach(() => {
  setAppLocale('en');
  vi.clearAllMocks();
  settings = { enabled: false, policies: [], options: { channels: [{ id: 4, name: 'Chat' }], workgroups: [], contact_tags: [] } };
  request.mockImplementation((path: string) => {
    if (path.startsWith('/reports/sla')) {
      return Promise.resolve({
        kpis: { met: 3, missed: 1, hit_rate: 75, breached_conversations: 1 },
        policies: [{ id: 1, name: 'Standard', met: 3, missed: 1, hit_rate: 75 }],
        workgroups: [],
        agents: [],
      });
    }
    if (path === '/sla/policies') return Promise.resolve({ policy: {} });
    return Promise.resolve(settings);
  });
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { request });
  useAuthStore.setState({ role: 'admin', activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
});

describe('the SLA badge and the waiting lamp', () => {
  it.each([
    ['running', {}, 'Due in 30m'],
    ['soon', { warn_at: iso(-1) }, 'Due soon'],
    ['late', { due_at: iso(-1) }, 'Breached'],
    ['paused', { paused: true, due_at: null, warn_at: null }, 'Paused'],
  ] as const)('says %s', (level, over, text) => {
    renderWithProviders(<SlaBadge clock={clock(over)} />);
    expect(screen.getByTestId('sla-badge')).toHaveAttribute('data-level', level);
    expect(screen.getByTestId('sla-badge')).toHaveTextContent(text);
  });

  it('fills the lamp exactly when the badge says breached', () => {
    const since = '2027-01-04T10:00:00Z';
    const due = '2027-01-04T11:00:00Z';
    expect(lampLevel(since, Date.parse('2027-01-04T10:30:00Z'), due)).toBe(50);
    expect(lampLevel(since, Date.parse(due), due)).toBe(100);
    // Without a clock it stays the ten-minute lamp.
    expect(lampLevel(since, Date.parse('2027-01-04T10:05:00Z'))).toBe(50);
  });
});

describe('the SLA cable event', () => {
  it('notifies only the people the server marked', () => {
    const push = vi.fn();
    usePushStore.setState({ pushLiveNotification: push });
    const event = { id: 9, conversation_id: 12, level: 'late', policy: 'Standard' };

    useInboxStore.getState().handleCableEvent('omni.sla.changed', { ...event, notify: false });
    expect(push).not.toHaveBeenCalled();
    useInboxStore.getState().handleCableEvent('omni.sla.changed', { ...event, notify: true });
    expect(push).toHaveBeenCalledWith({ title: 'Breached', body: '#12 · Standard', displayId: 12 });
  });
});

describe('the SLA screens', () => {
  it('turns the switch on and adds a policy', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SlaSettingsView />);
    await user.click(await screen.findByTestId('toggle-sla'));
    expect(request).toHaveBeenCalledWith('/sla/settings', { method: 'PUT', body: '{"enabled":true}' });

    await user.click(screen.getByTestId('sla-add'));
    expect(screen.getByTestId('sla-save')).toBeDisabled();
    await user.type(screen.getByTestId('sla-name'), 'Standard');
    await user.type(screen.getByTestId('sla-first_response_min'), '30');
    await user.click(screen.getByLabelText('Chat'));
    await user.click(screen.getByTestId('sla-save'));

    await waitFor(() => expect(request.mock.calls.some(([path]) => path === '/sla/policies')).toBe(true));
    const [, init] = request.mock.calls.find(([path]) => path === '/sla/policies') as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ name: 'Standard', first_response_min: 30, inbox_ids: [4] });
  });

  it('counts breached conversations on the Monitor only while the server sends the number', () => {
    const counts = { all: 2, with_operator: 0, queued: 0, pending: 0, active: 2, snoozed: 0, resolved: 0 };
    const view = renderWithProviders(<MonitorOverviewCards overview={counts} onSelectStatus={vi.fn()} />);
    expect(screen.queryByTestId('overview-card-late')).toBeNull();
    view.unmount();
    renderWithProviders(<MonitorOverviewCards overview={{ ...counts, late: 2 }} onSelectStatus={vi.fn()} />);
    expect(screen.getByTestId('overview-count-late')).toHaveTextContent('2');
  });

  it('reports the share of targets met', async () => {
    renderWithProviders(<SlaReportPanel params={{ tab: 'sla' }} />);
    expect((await screen.findAllByText('75%')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('sla-by-policy')).toHaveTextContent('Standard');
  });
});
