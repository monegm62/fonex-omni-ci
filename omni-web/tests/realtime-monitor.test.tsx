import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { i18n } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { usePresenceStore } from '@/stores/presence.store';
import { useMonitorStore } from '@/stores/monitor.store';
import { RealtimeMonitorView } from '@/modules/monitor/RealtimeMonitorView';
import {
  formatDurationHms,
  formatShortTimestamp,
  memberPresenceDotClass,
} from '@/modules/monitor/monitorFormatters';

const BASE_NOW_ISO = '2026-12-18T12:00:00Z';

const MOCK_OVERVIEW = {
  overview: {
    all: 42,
    with_operator: 10,
    queued: 8,
    pending: 3,
    active: 6,
    snoozed: 2,
    resolved: 13,
  },
  meta: {
    computed_at: BASE_NOW_ISO,
    day_start_at: '2026-12-18T00:00:00Z',
    timezone: 'UTC',
    cached: true,
    filtered_by_assigned: false,
    cadence: {
      cron_poll_interval_sec: 5,
      sweeper_queue: 'monitors_live',
      sweepers: {
        agent_disconnect: {
          last_run_at: BASE_NOW_ISO,
          last_duration_ms: 14,
          sample_count: 5,
          min_gap_sec: 29.8,
          avg_gap_sec: 30.1,
          max_gap_sec: 30.4,
        },
      },
    },
  },
};

const MOCK_WORKGROUPS = {
  workgroups: [
    {
      id: 11,
      name: 'Acme Web Support',
      priority: 1,
      ready_members: 2,
      total_members: 5,
      with_operator: 6,
      queued: 5,
      pending: 2,
      active: 4,
      snoozed: 1,
      resolved: 9,
      longest_handle_sec: 3665,
      longest_handle_since: '2026-12-18T10:58:55Z',
      longest_wait_sec: 720,
      longest_wait_since: '2026-12-18T11:48:00Z',
    },
    {
      id: 12,
      name: 'Acme Social Care',
      priority: 2,
      ready_members: 1,
      total_members: 3,
      with_operator: 4,
      queued: 3,
      pending: 1,
      active: 2,
      snoozed: 1,
      resolved: 4,
      longest_handle_sec: 900,
      longest_handle_since: '2026-12-18T11:45:00Z',
      longest_wait_sec: 180,
      longest_wait_since: '2026-12-18T11:57:00Z',
    },
  ],
  meta: { total: 2, computed_at: BASE_NOW_ISO, filtered_by_assigned: false },
};

const MOCK_MEMBERS = {
  members: [
    {
      user_id: 201,
      name: 'Nadia Agent',
      email: 'nadia@demo.local',
      initials: 'NA',
      role: 'agent' as const,
      state: 'ready' as const,
      not_ready_reason_id: null,
      not_ready_reason_name: null,
      state_since: '2026-12-18T11:30:00Z',
      status_duration_sec: 1800,
      assigned_groups_count: 2,
      assigned_groups: [
        { id: 11, name: 'Acme Web Support', agent_ready: true },
        { id: 12, name: 'Acme Social Care', agent_ready: false },
      ],
      pending: 1,
      active: 3,
      longest_handle_sec: 1200,
      longest_handle_since: '2026-12-18T11:40:00Z',
      longest_wait_sec: 120,
      longest_wait_since: '2026-12-18T11:58:00Z',
    },
    {
      user_id: 202,
      name: 'Karim Agent',
      email: 'karim@demo.local',
      initials: 'KA',
      role: 'agent' as const,
      state: 'not_ready' as const,
      not_ready_reason_id: 4,
      not_ready_reason_name: 'Break',
      state_since: '2026-12-18T11:50:00Z',
      status_duration_sec: 600,
      assigned_groups_count: 1,
      assigned_groups: [{ id: 11, name: 'Acme Web Support', agent_ready: true }],
      pending: 0,
      active: 1,
      longest_handle_sec: 300,
      longest_handle_since: '2026-12-18T11:55:00Z',
      longest_wait_sec: 0,
      longest_wait_since: null,
    },
  ],
  meta: { total: 2, computed_at: BASE_NOW_ISO, filtered_by_assigned: false },
};

const MOCK_INTERACTIONS = {
  interactions: [
    {
      id: 501,
      display_id: 9001,
      monitor_status: 'pending' as const,
      chatwoot_status: 'open',
      contact: {
        id: 701,
        name: 'Layla Hassan',
        email: 'layla@example.test',
        phone_number: '+15550101001',
        initials: 'LH',
      },
      channel: { id: 31, inbox_id: 301, name: 'Acme Webchat', kind: 'webchat' },
      workgroup: { id: 11, name: 'Acme Web Support' },
      assignee: { id: 201, name: 'Nadia Agent', initials: 'NA' },
      labels: [{ slug: 'vip_customer', title: 'VIP Customer', color: '#1AB296' }],
      created_at: '2026-12-18T11:10:00Z',
      last_activity_at: '2026-12-18T11:55:00Z',
      waiting_since: '2026-12-18T11:55:00Z',
      can_open_live: false,
    },
    {
      id: 502,
      display_id: 9002,
      monitor_status: 'active' as const,
      chatwoot_status: 'open',
      contact: {
        id: 702,
        name: 'Omar Nabil',
        email: 'omar@example.test',
        phone_number: '+15550101002',
        initials: 'ON',
      },
      channel: { id: 32, inbox_id: 302, name: 'Acme WhatsApp', kind: 'whatsapp_cloud' },
      workgroup: { id: 12, name: 'Acme Social Care' },
      assignee: { id: 202, name: 'Karim Agent', initials: 'KA' },
      labels: [],
      created_at: '2026-12-18T11:20:00Z',
      last_activity_at: '2026-12-18T11:59:00Z',
      waiting_since: null,
      can_open_live: true,
    },
  ],
  meta: { total: 2, page: 1, per_page: 25, computed_at: BASE_NOW_ISO, filtered_by_assigned: false },
};

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  triggerOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe('Phase 4 — Realtime Monitor, Clock Offset & Immediate Offline Push', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(async () => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    usePresenceStore.getState().disconnectPresenceCable();
    useMonitorStore.getState().reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.stubGlobal('WebSocket', originalWebSocket);
  });

  it('formats durations, timestamps, and presence dots cleanly', () => {
    expect(formatDurationHms(0)).toBe('00:00:00');
    expect(formatDurationHms(-15)).toBe('00:00:00');
    expect(formatDurationHms(3665)).toBe('01:01:05');
    expect(formatShortTimestamp(null, 'en')).toBe('—');
    expect(formatShortTimestamp('not-a-date', 'en')).toBe('—');
    expect(formatShortTimestamp(BASE_NOW_ISO, 'en')).not.toBe('—');
    expect(memberPresenceDotClass('ready')).toContain('--omni-ready');
    expect(memberPresenceDotClass('not_ready')).toContain('#F59E0B');
    expect(memberPresenceDotClass('offline')).toContain('#DC3545');
    expect(memberPresenceDotClass('disconnected')).toContain('#9CA3AF');
  });

  it('applies immediate RoomChannel omni.agent_state.changed push and stops heartbeat', async () => {
    vi.useFakeTimers();
    useAuthStore.setState({
      accessToken: 'tok-agent',
      user: {
        id: 201,
        chatwoot_user_id: 201,
        name: 'Nadia Agent',
        email: 'nadia@demo.local',
        initials: 'NA',
        role: 'agent',
        preferred_locale: 'en',
        pubsub_token: 'pubsub-agent-201',
      },
      activeWorkspace: {
        id: 100,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });

    const heartbeatSpy = vi
      .spyOn(useAuthStore.getState().api, 'sendAgentHeartbeat')
      .mockResolvedValue({
        agent_state: {
          user_id: 201,
          state: 'ready',
          not_ready_reason_id: null,
          not_ready_reason_name: null,
          since: BASE_NOW_ISO,
          duration_sec: 10,
          last_heartbeat_at: BASE_NOW_ISO,
          disconnected_at: null,
        },
        server_time: BASE_NOW_ISO,
      });

    usePresenceStore.setState({ state: 'ready' });
    usePresenceStore.getState().startHeartbeat(15_000);
    usePresenceStore.getState().connectPresenceCable();

    expect(FakeWebSocket.instances).toHaveLength(1);
    const sock = FakeWebSocket.instances[0];
    sock.triggerOpen();
    expect(sock.sent[0]).toContain('RoomChannel');
    expect(sock.sent[0]).toContain('pubsub-agent-201');

    sock.triggerMessage({
      message: {
        event: 'omni.agent_state.changed',
        data: { user_id: 999, state: 'offline', since: BASE_NOW_ISO },
      },
    });
    expect(usePresenceStore.getState().state).toBe('ready');

    sock.triggerMessage({
      message: {
        event: 'omni.agent_state.changed',
        data: {
          user_id: 201,
          state: 'offline',
          not_ready_reason_id: null,
          not_ready_reason_name: null,
          since: '2026-12-18T12:01:00Z',
        },
      },
    });
    expect(usePresenceStore.getState().state).toBe('offline');
    expect(usePresenceStore.getState().since).toBe('2026-12-18T12:01:00Z');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeatSpy).not.toHaveBeenCalled();

    usePresenceStore.getState().disconnectPresenceCable();
    expect(usePresenceStore.getState().presenceCableConnected).toBe(false);
  });

  it('aligns ticking timers using server computed_at clock offset and applies WS snapshots', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:10:00Z'));

    const monitor = useMonitorStore.getState();
    monitor.syncClockOffset('2026-12-18T12:00:00Z');
    useMonitorStore.setState({ nowMs: Date.now() });
    expect(useMonitorStore.getState().serverClockOffsetMs).toBe(-600_000);

    expect(useMonitorStore.getState().elapsedSince('2026-12-18T11:55:00Z', 0)).toBe(300);

    useMonitorStore.getState().handleCableEvent('monitor.snapshot', {
      computed_at: '2026-12-18T12:00:05Z',
      overview: MOCK_OVERVIEW.overview,
      workgroups: MOCK_WORKGROUPS.workgroups,
      members: MOCK_MEMBERS.members,
    });
    expect(useMonitorStore.getState().overview.all).toBe(42);
    expect(useMonitorStore.getState().workgroups).toHaveLength(2);
    expect(useMonitorStore.getState().members).toHaveLength(2);
  });

  it('renders Realtime Monitor [01]/[02]/[37], tooltips, cross-tab drill-down, drawer, set-offline, resolve & transfer', async () => {
    useAuthStore.setState({
      accessToken: 'tok-sup',
      role: 'supervisor',
      activeWorkspace: {
        id: 100,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });

    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getMonitorOverview').mockResolvedValue(MOCK_OVERVIEW);
    vi.spyOn(api, 'listMonitorWorkgroups').mockResolvedValue(MOCK_WORKGROUPS);
    vi.spyOn(api, 'listMonitorMembers').mockResolvedValue(MOCK_MEMBERS);
    vi.spyOn(api, 'listMonitorInteractions').mockResolvedValue(MOCK_INTERACTIONS);
    vi.spyOn(api, 'listChannels').mockResolvedValue({
      channels: [
        {
          id: 31,
          inbox_id: 301,
          channel_kind: 'webchat',
          name: 'Acme Webchat',
          tag: 'Acme_Webchat',
          brand_label: 'Acme Demo',
          enabled: true,
          connection_status: 'connected',
          last_error: null,
          banner_url: null,
          website_token: 'wt-1',
          created_at: BASE_NOW_ISO,
          updated_at: BASE_NOW_ISO,
        },
      ],
      meta: { total: 1, page: 1, per_page: 100 },
      limits: {} as never,
    });
    vi.spyOn(api, 'getLivechatSettings').mockResolvedValue({
      livechat_settings: {
        agent_disconnect_timeout_sec: 120,
        livechat_history_duration_min: 1440,
        filter_by_assigned_workgroup: false,
        show_all_filters: true,
        show_metadata: true,
        show_aggregated_sessions: true,
        default_handover_timeout_sec: 60,
      },
      not_ready_reasons: [{ id: 4, name: 'Break', position: 1 }],
      labels: [
        { id: 1, title: 'VIP Customer', slug: 'vip_customer', color: '#1AB296', position: 1 },
      ],
    });
    vi.spyOn(api, 'listWorkgroups').mockResolvedValue({
      workgroups: [
        {
          id: 11,
          name: 'Acme Web Support',
          description: '',
          priority: 1,
          allow_agent_readiness: true,
          routing_strategy: 'least_busy',
          max_concurrent_conversations: 5,
          handover_timeout_sec: 60,
          chatwoot_team_id: 50,
          members_count: 5,
          inbox_ids: [301],
        },
      ],
      total: 1,
      filtered_by_assigned: false,
    });
    vi.spyOn(api, 'listWorkspaceMembers').mockResolvedValue({
      members: [
        { user_id: 201, name: 'Nadia Agent', email: 'nadia@demo.local', role: 'agent', initials: 'NA' },
        { user_id: 202, name: 'Karim Agent', email: 'karim@demo.local', role: 'agent', initials: 'KA' },
      ],
    });
    const logsSpy = vi.spyOn(api, 'listAgentStateLogs').mockResolvedValue({
      logs: [
        {
          id: 1,
          user_id: 201,
          user_name: 'Nadia Agent',
          previous_state: 'offline',
          state: 'ready',
          not_ready_reason_id: null,
          reason_name: null,
          source: 'user',
          changed_by_user_id: 201,
          started_at: '2026-12-18T11:30:00Z',
          ended_at: null,
          duration_sec: 1800,
        },
      ],
    });
    const setOfflineSpy = vi.spyOn(api, 'setAgentOffline').mockResolvedValue({
      agent_state: {
        user_id: 201,
        state: 'offline',
        not_ready_reason_id: null,
        not_ready_reason_name: null,
        since: BASE_NOW_ISO,
        duration_sec: 0,
        last_heartbeat_at: null,
        disconnected_at: null,
      },
    });
    const resolveSpy = vi.spyOn(api, 'resolveMonitorInteraction').mockResolvedValue({
      interaction: { ...MOCK_INTERACTIONS.interactions[0], monitor_status: 'resolved' },
    });
    const transferSpy = vi.spyOn(api, 'transferMonitorInteraction').mockResolvedValue({
      interaction: MOCK_INTERACTIONS.interactions[0],
    });

    const router = createMemoryRouter(
      [
        { path: '/supervisor/realtime-monitor', element: <RealtimeMonitorView /> },
        { path: '/service-desk/inbox', element: <div data-testid="inbox-stub" /> },
        { path: '/service-desk/inbox/investigate', element: <div data-testid="investigate-stub" /> },
      ],
      { initialEntries: ['/supervisor/realtime-monitor'] }
    );

    const { unmount } = render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('overview-count-all').textContent).toBe('42');
    });

    act(() => {
      FakeWebSocket.instances[0]?.triggerOpen();
      // Live only once the server confirms the subscription (review 4-6, Must fix 1).
      FakeWebSocket.instances[0]?.triggerMessage({ type: 'confirm_subscription' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('monitor-live-indicator').textContent).toContain('Live Updated');
    });

    fireEvent.click(screen.getByTestId('monitor-live-indicator'));
    expect(screen.getByTestId('monitor-live-tooltip').textContent).toContain('monitors_live');
    expect(screen.getByTestId('monitor-live-tooltip').textContent).toContain('29.8');

    expect(screen.getByTestId('overview-count-pending').textContent).toBe('3');
    expect(screen.getByTestId('overview-count-active').textContent).toBe('6');

    fireEvent.click(screen.getByTestId('overview-info-pending'));
    expect(screen.getByTestId('overview-tooltip-pending').textContent).toContain('handover deadline');

    expect(screen.getByTestId('monitor-wg-row-11')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('wg-filter-search'), { target: { value: 'Web' } });
    fireEvent.click(screen.getByTestId('wg-filter-apply'));
    fireEvent.click(screen.getByTestId('wg-filter-clear'));
    fireEvent.click(screen.getByTestId('wg-sort-queued'));
    await waitFor(() => {
      expect(api.listMonitorWorkgroups).toHaveBeenCalledWith(
        expect.objectContaining({ sort_by: 'queued', sort_dir: 'desc' })
      );
    });

    fireEvent.click(screen.getByTestId('wg-badge-11-queued'));
    await waitFor(() => {
      expect(api.listMonitorInteractions).toHaveBeenCalledWith(
        expect.objectContaining({ workgroup_id: '11', status: 'queued' })
      );
    });

    fireEvent.click(screen.getByTestId('monitor-tab-workgroups'));
    await waitFor(() => expect(screen.getByTestId('wg-action-interactions-11')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('wg-action-interactions-11'));
    await waitFor(() => expect(screen.getByTestId('monitor-interactions-tab')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('monitor-tab-workgroups'));
    await waitFor(() => expect(screen.getByTestId('wg-action-members-11')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('wg-action-members-11'));

    await waitFor(() => expect(screen.getByTestId('monitor-member-row-201')).toBeInTheDocument());
    expect(screen.getByTestId('monitor-member-row-202').textContent).toContain('Break');
    fireEvent.change(screen.getByTestId('member-filter-search'), { target: { value: 'Nadia' } });
    fireEvent.click(screen.getByTestId('member-filter-apply'));
    fireEvent.click(screen.getByTestId('member-filter-clear'));
    fireEvent.click(screen.getByTestId('member-sort-pending'));
    fireEvent.click(screen.getByTestId('member-badge-201-pending'));
    await waitFor(() => expect(screen.getByTestId('monitor-interactions-tab')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('monitor-tab-members'));
    await waitFor(() =>
      expect(screen.getByTestId('member-action-interactions-201')).toBeInTheDocument()
    );
    fireEvent.click(screen.getByTestId('member-action-interactions-201'));
    await waitFor(() => expect(screen.getByTestId('monitor-interactions-tab')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('monitor-tab-members'));
    await waitFor(() => expect(screen.getByTestId('member-action-details-201')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('member-action-details-201'));
    await waitFor(() => {
      expect(logsSpy).toHaveBeenCalledWith({ user_id: 201 });
      expect(screen.getByTestId('state-log-row-1')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('drawer-close-btn'));

    fireEvent.click(screen.getByTestId('member-action-offline-201'));
    expect(screen.getByTestId('set-offline-confirm-modal')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('btn-confirm-set-offline'));
    await waitFor(() => expect(setOfflineSpy).toHaveBeenCalledWith(201));

    fireEvent.click(screen.getByTestId('overview-link-pending'));
    await waitFor(() => {
      expect(screen.getByTestId('monitor-interactions-tab')).toBeInTheDocument();
      expect(api.listMonitorInteractions).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'pending' })
      );
    });

    fireEvent.change(screen.getByTestId('int-filter-search'), { target: { value: 'Layla' } });
    fireEvent.click(screen.getByTestId('int-filter-apply'));
    fireEvent.click(screen.getByTestId('int-filter-clear'));
    fireEvent.click(screen.getByTestId('int-sort-created_at'));

    fireEvent.click(screen.getByTestId('int-action-resolve-501'));
    fireEvent.click(screen.getByTestId('btn-confirm-monitor-resolve'));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith(501));

    fireEvent.click(screen.getByTestId('int-action-transfer-502'));
    fireEvent.click(screen.getByTestId('monitor-transfer-tab-workgroup'));
    fireEvent.click(screen.getByTestId('monitor-transfer-workgroup-11'));
    fireEvent.click(screen.getByTestId('monitor-transfer-tab-agent'));
    fireEvent.click(screen.getByTestId('monitor-transfer-agent-201'));
    fireEvent.click(screen.getByTestId('btn-confirm-monitor-transfer'));
    await waitFor(() =>
      expect(transferSpy).toHaveBeenCalledWith(502, {
        target_type: 'agent',
        target_id: 201,
        note: '',
      })
    );

    fireEvent.click(screen.getByTestId('int-action-open-501'));
    await waitFor(() => expect(screen.getByTestId('investigate-stub')).toBeInTheDocument());

    unmount();
  });

  it('exercises Phase 4 OmniApiClient methods and monitor.dirty WebSocket debounce', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        overview: MOCK_OVERVIEW.overview,
        workgroups: MOCK_WORKGROUPS.workgroups,
        members: MOCK_MEMBERS.members,
        interactions: MOCK_INTERACTIONS.interactions,
        logs: [],
        agent_state: { user_id: 201, state: 'offline' },
        interaction: MOCK_INTERACTIONS.interactions[0],
        meta: {
          total: 1,
          page: 1,
          per_page: 25,
          computed_at: BASE_NOW_ISO,
          filtered_by_assigned: false,
          cadence: MOCK_OVERVIEW.meta.cadence,
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore.setState({
      accessToken: 'tok-api',
      activeWorkspace: {
        id: 100,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });

    const api = useAuthStore.getState().api;
    await api.getMonitorOverview({ media_kind: 'webchat' });
    await api.listMonitorWorkgroups({
      q: 'Acme',
      media_kind: 'webchat',
      sort_by: 'queued',
      sort_dir: 'desc',
    });
    await api.listMonitorMembers({
      q: 'Nadia',
      media_kind: 'webchat',
      workgroup_id: 11,
      sort_by: 'active',
      sort_dir: 'desc',
    });
    await api.listMonitorInteractions({
      q: 'Layla',
      media_kind: 'webchat',
      channel_id: 31,
      workgroup_id: 11,
      assignee_id: 201,
      status: 'active',
      label: 'vip',
      sort_by: 'created_at',
      sort_dir: 'asc',
      page: 2,
      per_page: 25,
    });
    await api.resolveMonitorInteraction(501);
    await api.transferMonitorInteraction(501, {
      target_type: 'agent',
      target_id: 201,
      note: 'handoff',
    });
    await api.setAgentOffline(201);
    await api.listAgentStateLogs({ user_id: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(8);

    useMonitorStore.getState().handleCableEvent('monitor.dirty', { reason: 'update' });
    await vi.advanceTimersByTimeAsync(300);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(8);
  });
});
