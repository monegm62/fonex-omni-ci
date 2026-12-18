import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { defaultWebchatSettings } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { usePresenceStore } from '@/stores/presence.store';
import { renderAppRouter } from './renderWithProviders';

function seedSupervisor(role: 'admin' | 'supervisor' = 'admin') {
  useAuthStore.setState({
    accessToken: 'jwt-p2',
    initialized: true,
    isAuthenticated: true,
    role,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

const MOCK_WORKGROUPS = [
  {
    id: 1,
    name: 'Acme Web Support',
    description: 'Primary website queue',
    priority: 1,
    allow_agent_readiness: true,
    routing_strategy: 'least_busy',
    max_concurrent_conversations: 5,
    handover_timeout_sec: 60,
    chatwoot_team_id: 11,
    members_count: 4,
    inbox_ids: [101],
  },
  {
    id: 2,
    name: 'Acme Social Care',
    description: 'Social comments & DMs',
    priority: 5,
    allow_agent_readiness: false,
    routing_strategy: 'round_robin',
    max_concurrent_conversations: 4,
    handover_timeout_sec: 90,
    chatwoot_team_id: 12,
    members_count: 13,
    inbox_ids: [102],
  },
];

describe('Phase 2 — Workgroups [05][39], Livechat Settings [06][49], Agent Presence & Carry-Over', () => {
  beforeEach(() => {
    setAppLocale('en');
    seedSupervisor('admin');
  });

  it('lists, filters by priority, searches, sorts, inspects routing rules, and deletes workgroups [05]', async () => {
    const user = userEvent.setup();
    const deleteSpy = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/workgroups/1') && method === 'DELETE') {
        deleteSpy();
        return new Response(JSON.stringify({ deleted: true, id: 1 }), { status: 200 });
      }
      if (url.includes('/workgroups') && method === 'GET') {
        return new Response(
          JSON.stringify({ workgroups: MOCK_WORKGROUPS, total: 2, filtered_by_assigned: true }),
          { status: 200 }
        );
      }
      if (url.includes('/routing-rules')) {
        return new Response(
          JSON.stringify({
            rules: [
              {
                id: 10,
                name: 'Webchat -> Acme Web Support',
                inbox_id: 101,
                inbox_name: 'Acme Online Support',
                workgroup_id: 1,
                workgroup_name: 'Acme Web Support',
                priority_override: null,
                effective_priority: 1,
                conditions: {},
                enabled: true,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    renderAppRouter(['/supervisor/workgroups']);

    await waitFor(() => expect(screen.getByTestId('workgroups-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('workgroups-filtered-banner')).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('workgroups-priority-filter'), '1');
    expect(screen.getByTestId('workgroups-count')).toHaveTextContent('1');
    await user.selectOptions(screen.getByTestId('workgroups-priority-filter'), '');

    await user.type(screen.getByTestId('workgroups-search'), 'Social');
    expect(screen.getByTestId('workgroups-count')).toHaveTextContent('1');
    await user.clear(screen.getByTestId('workgroups-search'));

    await user.click(screen.getByTestId('sort-members-btn'));
    await user.click(screen.getByTestId('sort-priority-btn'));

    await user.click(screen.getByTestId('routing-flows-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('routing-rules-modal')).toHaveTextContent('Acme Online Support')
    );
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByTestId('routing-rules-modal')).not.toBeInTheDocument()
    );

    await user.click(screen.getByTestId('delete-workgroup-1'));
    await user.click(screen.getByTestId('confirm-delete-workgroup-btn'));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('workgroups-count')).toHaveTextContent('1');
  });

  it('keeps a workgroup and says why when the server refuses delete because chats are waiting', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/workgroups/1') && method === 'DELETE') {
        return new Response(
          JSON.stringify({
            error: 'workgroup_has_queued_conversations',
            message: '3 conversation(s) are waiting',
            queued_count: 3,
          }),
          { status: 422 }
        );
      }
      if (url.includes('/workgroups') && method === 'GET') {
        return new Response(
          JSON.stringify({ workgroups: MOCK_WORKGROUPS, total: 2, filtered_by_assigned: false }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    renderAppRouter(['/supervisor/workgroups']);
    await waitFor(() => expect(screen.getByTestId('workgroups-count')).toHaveTextContent('2'));

    await user.click(screen.getByTestId('delete-workgroup-1'));
    await user.click(screen.getByTestId('confirm-delete-workgroup-btn'));
    await waitFor(() =>
      expect(
        screen.getByText('This workgroup still has 3 waiting conversations. Move or close them before deleting it.')
      ).toBeInTheDocument()
    );
    expect(screen.getByTestId('workgroups-count')).toHaveTextContent('2');
  });

  it('completes 2-step Workgroup Create & Edit Wizard [39] with skills and routed channels', async () => {
    const user = userEvent.setup();
    const createSpy = vi.fn();
    const updateSpy = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/workspace-members')) {
        return new Response(
          JSON.stringify({
            members: [
              { user_id: 21, name: 'Sara Agent', email: 'sara@demo.local', role: 'agent', initials: 'SA' },
              { user_id: 22, name: 'Omar Lead', email: 'omar@demo.local', role: 'supervisor', initials: 'OL' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/channels')) {
        return new Response(
          JSON.stringify({
            channels: [{ id: 1, inbox_id: 101, name: 'Acme Online Support', channel_kind: 'webchat' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/workgroups/1') && method === 'GET') {
        return new Response(
          JSON.stringify({
            workgroup: {
              ...MOCK_WORKGROUPS[0],
              members: [
                {
                  user_id: 21,
                  name: 'Sara Agent',
                  email: 'sara@demo.local',
                  initials: 'SA',
                  skills: ['vip'],
                  max_concurrent_conversations: 3,
                  agent_ready: true,
                  last_assigned_at: null,
                },
              ],
              routing_rules: [],
            },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/workgroups') && method === 'POST') {
        createSpy(JSON.parse(String(init?.body ?? '{}')));
        return new Response(JSON.stringify({ workgroup: MOCK_WORKGROUPS[0] }), { status: 201 });
      }
      if (url.includes('/workgroups/1') && method === 'PATCH') {
        updateSpy(JSON.parse(String(init?.body ?? '{}')));
        return new Response(JSON.stringify({ workgroup: MOCK_WORKGROUPS[0] }), { status: 200 });
      }
      return new Response(JSON.stringify({ workgroups: MOCK_WORKGROUPS, total: 2, filtered_by_assigned: false }), { status: 200 });
    });

    const createView = renderAppRouter(['/supervisor/workgroups/new']);

    await user.click(screen.getByTestId('wg-next-btn'));
    expect(screen.getByTestId('wg-name-error')).toBeInTheDocument();

    await user.type(screen.getByTestId('wg-name-input'), 'Acme VIP Queue');
    await user.selectOptions(screen.getByTestId('wg-priority-select'), '2');
    await user.type(screen.getByTestId('wg-description-input'), 'High priority queue');
    await user.click(screen.getByTestId('wg-allow-readiness-checkbox'));
    await user.selectOptions(screen.getByTestId('wg-strategy-select'), 'skill');
    await user.clear(screen.getByTestId('wg-max-concurrent-input'));
    await user.type(screen.getByTestId('wg-max-concurrent-input'), '3');
    await user.clear(screen.getByTestId('wg-handover-timeout-input'));
    await user.type(screen.getByTestId('wg-handover-timeout-input'), '45');

    await user.click(screen.getByTestId('wg-next-btn'));
    expect(screen.getByTestId('wizard-step-2-panel')).toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId('wg-member-checkbox-21')).toBeInTheDocument());
    await user.click(screen.getByTestId('wg-member-checkbox-21'));
    await user.type(screen.getByTestId('wg-member-skills-21'), 'vip, arabic');
    expect(screen.getByTestId('wg-selected-members-count')).toHaveTextContent('1');

    await user.click(screen.getByTestId('wg-save-btn'));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      name: 'Acme VIP Queue',
      priority: 2,
      allow_agent_readiness: true,
      routing_strategy: 'skill',
      max_concurrent_conversations: 3,
      handover_timeout_sec: 45,
    });
    createView.unmount();

    const editView = renderAppRouter(['/supervisor/workgroups/1/edit']);
    await waitFor(() =>
      expect(screen.getByTestId('wg-name-input')).toHaveValue('Acme Web Support')
    );
    await user.click(screen.getByTestId('wg-save-exit-btn'));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    editView.unmount();
  });

  it('manages Livechat Settings [06][49] general config, reasons, labels, and visibility toggles', async () => {
    const user = userEvent.setup();
    const patchSpy = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/livechat-settings') && method === 'GET') {
        return new Response(
          JSON.stringify({
            livechat_settings: {
              agent_disconnect_timeout_sec: 0,
              livechat_history_duration_min: 1440,
              show_metadata: false,
              show_aggregated_sessions: false,
              show_all_filters: true,
              filter_by_assigned_workgroup: false,
              default_handover_timeout_sec: 60,
            },
            not_ready_reasons: [{ id: 1, name: 'Pre-Break', position: 1 }],
            labels: [{ id: 10, title: 'Price Issue', slug: 'price-issue', color: '#FE7312', position: 1 }],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/livechat-settings') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        patchSpy(body);
        return new Response(JSON.stringify({ livechat_settings: body, not_ready_reasons: [], labels: [] }), { status: 200 });
      }
      if (url.endsWith('/not-ready-reasons') && method === 'POST') {
        return new Response(JSON.stringify({ reason: { id: 2, name: 'Training', position: 2 } }), { status: 201 });
      }
      if (url.includes('/not-ready-reasons/') && method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true, id: 1 }), { status: 200 });
      }
      if (url.endsWith('/labels') && method === 'POST') {
        return new Response(
          JSON.stringify({ label: { id: 11, title: 'Out of Stock', slug: 'out-of-stock', color: '#0C646E', position: 2 } }),
          { status: 201 }
        );
      }
      if (url.includes('/labels/') && method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true, id: 10 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    renderAppRouter(['/setup/livechat-settings']);

    await waitFor(() =>
      expect(screen.getByTestId('reasons-count-badge')).toHaveTextContent('1')
    );
    expect(screen.getByTestId('save-livechat-settings-btn')).toBeDisabled();

    await user.type(screen.getByTestId('new-reason-input'), 'Training');
    await user.click(screen.getByTestId('add-reason-btn'));
    await waitFor(() => expect(screen.getByTestId('reasons-count-badge')).toHaveTextContent('2'));
    await user.click(screen.getByTestId('delete-reason-1'));
    await waitFor(() => expect(screen.getByTestId('reasons-count-badge')).toHaveTextContent('1'));

    await user.type(screen.getByTestId('new-label-input'), 'Out of Stock');
    await user.click(screen.getByTestId('add-label-btn'));
    await waitFor(() => expect(screen.getByTestId('labels-count-badge')).toHaveTextContent('2'));
    await user.click(screen.getByTestId('delete-label-10'));
    await waitFor(() => expect(screen.getByTestId('labels-count-badge')).toHaveTextContent('1'));

    await user.clear(screen.getByTestId('input-disconnect-timeout'));
    await user.type(screen.getByTestId('input-disconnect-timeout'), '45');
    await user.click(screen.getByTestId('toggle-show-metadata'));
    await user.click(screen.getByTestId('toggle-filter-by-assigned-workgroup'));
    expect(screen.getByTestId('save-livechat-settings-btn')).not.toBeDisabled();

    await user.click(screen.getByTestId('save-livechat-settings-btn'));
    await waitFor(() =>
      expect(patchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agent_disconnect_timeout_sec: 45,
          show_metadata: true,
          filter_by_assigned_workgroup: true,
        })
      )
    );
  });

  it('controls Agent Status (Ready / Not Ready + reason / Offline / Workgroup readiness) in User Menu & Presence Store', async () => {
    const user = userEvent.setup();
    const heartbeatSpy = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/agent-state') && method === 'GET') {
        return new Response(
          JSON.stringify({
            agent_state: {
              user_id: 1,
              state: 'offline',
              not_ready_reason_id: null,
              not_ready_reason_name: null,
              since: '2026-12-15T00:00:00Z',
              duration_sec: 0,
              last_heartbeat_at: null,
              disconnected_at: null,
            },
            not_ready_reasons: [{ id: 5, name: 'Lunch Break', position: 1 }],
            workgroups: [
              { workgroup_id: 1, workgroup_name: 'Acme Web Support', allow_agent_readiness: true, agent_ready: true },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/agent-state') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            agent_state: {
              user_id: 1,
              state: body.state ?? 'ready',
              not_ready_reason_id: body.not_ready_reason_id ?? null,
              not_ready_reason_name: body.not_ready_reason_id === 5 ? 'Lunch Break' : null,
              since: '2026-12-15T00:01:00Z',
              duration_sec: 0,
              last_heartbeat_at: '2026-12-15T00:01:00Z',
              disconnected_at: null,
            },
            workgroups: [
              {
                workgroup_id: 1,
                workgroup_name: 'Acme Web Support',
                allow_agent_readiness: true,
                agent_ready: body.workgroup_readiness ? body.workgroup_readiness['1'] : true,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/agent-state/heartbeat')) {
        heartbeatSpy();
        return new Response(
          JSON.stringify({
            agent_state: {
              user_id: 1,
              state: 'ready',
              not_ready_reason_id: null,
              not_ready_reason_name: null,
              since: '2026-12-15T00:01:00Z',
              duration_sec: 15,
              last_heartbeat_at: '2026-12-15T00:01:15Z',
              disconnected_at: null,
            },
            server_time: '2026-12-15T00:01:15Z',
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ channels: [], meta: { total: 0 }, limits: {} }), { status: 200 });
    });

    renderAppRouter(['/home']);
    await waitFor(() =>
      expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'offline')
    );

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('status-btn-ready'));
    await waitFor(() =>
      expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'ready')
    );

    await usePresenceStore.getState().sendHeartbeat();
    expect(heartbeatSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('wg-readiness-toggle-1'));
    await user.click(screen.getByTestId('status-btn-not-ready'));
    await user.click(screen.getByTestId('select-reason-5'));
    await waitFor(() =>
      expect(screen.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'not_ready')
    );
    expect(screen.getByTestId('agent-current-state-label')).toHaveTextContent('Lunch Break');
  });

  it('keeps the heartbeat alive in a hidden tab: worker timer, plus a beat when the tab is shown again', async () => {
    class FakeWorker {
      static instances: FakeWorker[] = [];
      posted: unknown[] = [];
      terminated = false;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(public url: string | URL) {
        FakeWorker.instances.push(this);
      }
      postMessage(data: unknown): void {
        this.posted.push(data);
      }
      terminate(): void {
        this.terminated = true;
      }
      tick(): void {
        this.onmessage?.({ data: 'tick' } as MessageEvent);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    const heartbeat = vi.spyOn(useAuthStore.getState().api, 'sendAgentHeartbeat').mockResolvedValue({
      agent_state: {
        user_id: 1,
        state: 'ready',
        not_ready_reason_id: null,
        not_ready_reason_name: null,
        since: '2026-12-15T00:01:00Z',
        duration_sec: 15,
        last_heartbeat_at: '2026-12-15T00:01:15Z',
        disconnected_at: null,
      },
      server_time: '2026-12-15T00:01:15Z',
    });
    try {
      usePresenceStore.setState({ state: 'ready' });
      usePresenceStore.getState().startHeartbeat(15_000);

      // Background tabs throttle page timers to about once a minute; a worker timer is not throttled.
      expect(FakeWorker.instances).toHaveLength(1);
      const worker = FakeWorker.instances[0];
      expect(worker.posted).toEqual([{ intervalMs: 15_000 }]);
      worker.tick();
      await waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(1));

      // Coming back to the tab sends a beat at once.
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(heartbeat).toHaveBeenCalledTimes(2));

      usePresenceStore.getState().stopHeartbeat();
      expect(worker.terminated).toBe(true);
      document.dispatchEvent(new Event('visibilitychange'));
      worker.tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(heartbeat).toHaveBeenCalledTimes(2);
    } finally {
      usePresenceStore.getState().stopHeartbeat();
      vi.unstubAllGlobals();
    }
  });

  it('falls back to a page timer when the heartbeat worker fails to load', async () => {
    // A worker whose script cannot load does not throw from the constructor;
    // the browser reports it later through onerror.
    class FailingWorker {
      static instances: FailingWorker[] = [];
      terminated = false;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: Event) => void) | null = null;
      constructor() {
        FailingWorker.instances.push(this);
        setTimeout(() => this.onerror?.(new Event('error')), 0);
      }
      postMessage(): void {}
      terminate(): void {
        this.terminated = true;
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FailingWorker);
    const onTick = vi.fn();
    const { startHeartbeatTicker } = await import('@/stores/heartbeatTicker');
    try {
      const stop = startHeartbeatTicker(15_000, onTick);
      await vi.advanceTimersByTimeAsync(0);
      expect(FailingWorker.instances[0].terminated).toBe(true);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(onTick).toHaveBeenCalledTimes(2);

      stop();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(onTick).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('shows warning badge in ChannelEditView Security section when allowed_domains is empty', async () => {
    const user = userEvent.setup();
    const emptyDomainsChannel = {
      id: 10,
      inbox_id: 100,
      name: 'Acme Open Webchat',
      channel_kind: 'webchat',
      tag: 'Acme_Open_Web',
      brand_label: 'Acme Demo',
      enabled: true,
      connection_status: 'connected',
      last_error: null,
      banner_url: null,
      website_token: 'wt-10',
      external_account_id: null,
      webhook_verify_token: 'vt-10',
      webhook_url: null,
      masked_credentials: {},
      channel_details: {
        website_url: 'https://acme.demo.local',
        website_token: 'wt-10',
        hmac_mandatory: false,
        hmac_token_masked: '****1234',
        allowed_domains: '',
      },
      widget_settings: defaultWebchatSettings('Acme Open Webchat'),
      deploy: {
        website_token: 'wt-10',
        widget_script_url: 'https://acme.demo.local/widget/fonex-omni-widget.iife.js',
        preview_url: 'https://acme.demo.local/app/setup/channels/10/preview',
        web_snippet: '<script></script>',
        mobile_sdk: { webview_url: '', ios_swift_hint: '', android_kotlin_hint: '' },
      },
      created_at: '2026-12-15T00:00:00Z',
      updated_at: '2026-12-15T00:00:00Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/channels/10')) {
        return new Response(JSON.stringify({ channel: emptyDomainsChannel }), { status: 200 });
      }
      if (url.includes('/language-settings')) {
        return new Response(
          JSON.stringify({
            language_settings: {
              supported_locales: ['en', 'ar'],
              default_locale: 'en',
              allow_user_language_choice: true,
              auto_reply_texts: { en: { welcome: 'Hello' }, ar: { welcome: 'مرحباً' } },
              available_locales: ['en', 'ar'],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    renderAppRouter(['/setup/channels/10/edit']);
    await waitFor(() =>
      expect(screen.getByTestId('webchat-tab-settings')).toBeInTheDocument()
    );
    await user.click(screen.getByTestId('webchat-tab-settings'));
    await user.click(screen.getByTestId('accordion-security'));

    expect(screen.getByTestId('empty-allowed-domains-warning')).toBeInTheDocument();
    expect(screen.getByTestId('empty-allowed-domains-hint')).toBeInTheDocument();

    await user.type(screen.getByTestId('widget-allowed-domains'), 'shop.demo.local');
    expect(screen.queryByTestId('empty-allowed-domains-warning')).not.toBeInTheDocument();
  });
});
