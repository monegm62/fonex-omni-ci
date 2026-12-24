import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import type { MonitorMemberRow } from '@/app/api';
import { RequireRole } from '@/app/RequireRole';
import { CapacitySettingsView } from '@/modules/organization/CapacitySettingsView';
import { MonitorMembersTab } from '@/modules/monitor/MonitorMembersTab';
import { MemberDetailsDrawer } from '@/modules/monitor/MemberDetailsDrawer';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';

// Real omni-core CapacitySettingsController#show + MembersController#index fixtures
const CORE_CAPACITY_FIXTURE = {
  capacity_settings: { check_on_agents_capacity: false, agents_capacity: 5 },
};

const CORE_MEMBERS_FIXTURE = {
  members: [
    {
      user_id: 301,
      name: 'Salma Hassan',
      email: 'salma@demo.local',
      role: 'agent',
      initials: 'SH',
      last_activity_at: null,
      capacity: { chat: 3, email: null },
    },
  ],
};

function makeMemberRow(overrides: Partial<MonitorMemberRow> = {}): MonitorMemberRow {
  return {
    user_id: 301,
    name: 'Salma Hassan',
    email: 'salma@demo.local',
    initials: 'SH',
    role: 'agent',
    state: 'ready',
    not_ready_reason_id: null,
    not_ready_reason_name: null,
    state_since: '2026-12-23T08:00:00Z',
    status_duration_sec: 120,
    assigned_groups_count: 1,
    assigned_groups: [{ id: 1, name: 'Support', agent_ready: true }],
    pending: 0,
    active: 3,
    longest_handle_sec: 60,
    longest_handle_since: null,
    longest_wait_sec: 0,
    longest_wait_since: null,
    full_capacity: true,
    capacity: { chat: 3, email: 5 },
    active_by_medium: { chat: 3, email: 0 },
    ...overrides,
  };
}

describe('Phase 11 B2 — Capacity Settings & Monitor Full Capacity', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
  });

  it('loads real fixtures, omits call capacity, allows empty (default), and saves chat/email capacity', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const user = userEvent.setup();
    let savedCap: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/capacity-settings') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ capacity_settings: JSON.parse(String(init.body)) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/capacity-settings')) {
        return new Response(JSON.stringify(CORE_CAPACITY_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/members/301') && init?.method === 'PATCH') {
        savedCap = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ member: { ...CORE_MEMBERS_FIXTURE.members[0], capacity: savedCap.capacity } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(CORE_MEMBERS_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const router = createMemoryRouter([{ path: '/organization/capacity', element: <CapacitySettingsView /> }], {
      initialEntries: ['/organization/capacity'],
    });
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );

    expect(await screen.findByTestId('capacity-member-301')).toBeInTheDocument();
    expect(screen.queryByText(/Call capacity/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('capacity-chat-301')).toHaveValue(3);
    expect(screen.getByTestId('capacity-email-301')).toHaveValue(null);

    await user.clear(screen.getByTestId('capacity-chat-301'));
    await user.type(screen.getByTestId('capacity-chat-301'), '2');
    await user.click(screen.getByTestId('capacity-save-member-301'));

    await waitFor(() => expect(savedCap).not.toBeNull());
    expect(savedCap).toEqual({ capacity: { chat: 2, email: null } });
  });

  it('shows Full Capacity chip in Monitor table and drawer ONLY from server full_capacity flag', async () => {
    useAuthStore.setState({ role: 'supervisor', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ logs: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );

    const fullMember = makeMemberRow({ user_id: 301, full_capacity: true });
    // Even if active_by_medium >= capacity, when server says full_capacity: false (switch Off), chip MUST NOT show!
    const notFullMember = makeMemberRow({
      user_id: 302,
      name: 'Omar Adel',
      full_capacity: false,
      active_by_medium: { chat: 9, email: 9 },
      capacity: { chat: 3, email: 3 },
    });

    useMonitorStore.setState({
      members: [fullMember, notFullMember],
      membersTotal: 2,
      membersLoading: false,
    });

    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <MonitorMembersTab onOpenDetails={() => {}} onRequestSetOffline={() => {}} />
      </I18nextProvider>
    );

    expect(screen.getByTestId('member-full-capacity-301')).toHaveTextContent('Full Capacity');
    expect(screen.queryByTestId('member-full-capacity-302')).not.toBeInTheDocument();
    unmount();

    render(
      <I18nextProvider i18n={i18n}>
        <MemberDetailsDrawer member={fullMember} onClose={() => {}} />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('member-full-capacity-301')).toHaveTextContent('Full Capacity');
  });

  it('blocks non-admin roles from /organization/capacity', async () => {
    useAuthStore.setState({ role: 'supervisor', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const router = createMemoryRouter(
      [
        {
          path: '/organization/capacity',
          element: (
            <RequireRole min="admin">
              <CapacitySettingsView />
            </RequireRole>
          ),
        },
        { path: '/access-denied', element: <div data-testid="denied">Denied</div> },
      ],
      { initialEntries: ['/organization/capacity'] }
    );

    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('denied')).toBeInTheDocument();
  });

  it('F6: hides form and Save when initial load fails and asks confirmation before Refresh with unsaved changes', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const user = userEvent.setup();
    let fail = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (fail) {
        return new Response(JSON.stringify({ error: 'unavailable' }), { status: 500 });
      }
      if (String(input).endsWith('/capacity-settings')) {
        return new Response(JSON.stringify(CORE_CAPACITY_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(CORE_MEMBERS_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const router = createMemoryRouter([{ path: '/organization/capacity', element: <CapacitySettingsView /> }], {
      initialEntries: ['/organization/capacity'],
    });
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );

    expect(await screen.findByTestId('capacity-load-error')).toBeInTheDocument();
    expect(screen.queryByTestId('capacity-save-workspace-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('capacity-check-toggle')).not.toBeInTheDocument();

    fail = false;
    await user.click(screen.getByTestId('capacity-try-again-btn'));
    expect(await screen.findByTestId('capacity-save-workspace-btn')).toBeInTheDocument();

    await user.click(screen.getByTestId('capacity-check-toggle'));
    await user.click(screen.getByTestId('capacity-refresh-btn'));
    expect(await screen.findByTestId('capacity-unsaved-modal')).toBeInTheDocument();
  });
});
