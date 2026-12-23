import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-4/raw');
const NOW_ISO = '2026-12-18T12:00:00Z';

function buildDemoMe(role: 'admin' | 'supervisor' | 'agent' = 'admin', locale: 'en' | 'ar' = 'en') {
  return {
    user: {
      id: role === 'agent' ? 201 : 1,
      chatwoot_user_id: role === 'agent' ? 201 : 101,
      name: role === 'agent' ? 'Nadia Agent' : 'Admin Demo',
      email: role === 'agent' ? 'nadia@demo.local' : 'admin@demo.local',
      initials: role === 'agent' ? 'NA' : 'AD',
      role,
      preferred_locale: locale,
      pubsub_token: role === 'agent' ? 'pubsub-agent-201' : 'pubsub-admin-101',
    },
    role,
    permissions: {
      home: true,
      service_desk: true,
      supervisor_hub: role !== 'agent',
      agentic_ai: role === 'admin',
      setup: role === 'admin',
      organization: role === 'admin',
      manage_branding: role === 'admin',
      view_audit_logs: role === 'admin',
    },
    active_workspace: {
      id: 100,
      name: 'Acme Demo',
      logo_url: null,
      website: 'https://acme.demo.local',
      default_locale: 'en',
      timezone: 'UTC',
    },
    workspaces: [
      {
        id: 100,
        name: 'Acme Demo',
        role,
        users_count: 14,
        logo_url: null,
        website: 'https://acme.demo.local',
      },
    ],
    branding: {
      product_name: 'Fonex Omni',
      primary_color: '#0C646E',
      primary_dark_color: '#0B464B',
      accent_color: '#1AB296',
      logo_url: null,
      workspace_logo_url: null,
      workspace_website: 'https://acme.demo.local',
    },
  };
}

const DEMO_OVERVIEW = {
  overview: {
    all: 2726,
    with_operator: 891,
    queued: 282,
    pending: 5,
    active: 20,
    snoozed: 24,
    resolved: 1504,
  },
  meta: {
    computed_at: NOW_ISO,
    day_start_at: '2026-12-18T00:00:00Z',
    timezone: 'UTC',
    cached: true,
    filtered_by_assigned: false,
    cadence: {
      cron_poll_interval_sec: 5,
      sweeper_queue: 'monitors_live',
      sweepers: {
        agent_disconnect: {
          last_run_at: NOW_ISO,
          last_duration_ms: 11,
          sample_count: 8,
          min_gap_sec: 29.7,
          avg_gap_sec: 30.1,
          max_gap_sec: 30.5,
        },
        handover_timeout: {
          last_run_at: NOW_ISO,
          last_duration_ms: 8,
          sample_count: 12,
          min_gap_sec: 14.8,
          avg_gap_sec: 15.1,
          max_gap_sec: 15.4,
        },
      },
    },
  },
};

const DEMO_WORKGROUPS = [
  {
    id: 11,
    name: 'Acme Campaign WhatsApp',
    priority: 1,
    ready_members: 4,
    total_members: 12,
    with_operator: 145,
    queued: 25,
    pending: 2,
    active: 7,
    snoozed: 4,
    resolved: 512,
    longest_handle_sec: 20467,
    longest_handle_since: null,
    longest_wait_sec: 18960,
    longest_wait_since: null,
  },
  {
    id: 12,
    name: 'Acme Online Support',
    priority: 2,
    ready_members: 6,
    total_members: 8,
    with_operator: 420,
    queued: 14,
    pending: 1,
    active: 8,
    snoozed: 9,
    resolved: 618,
    longest_handle_sec: 4320,
    longest_handle_since: null,
    longest_wait_sec: 910,
    longest_wait_since: null,
  },
  {
    id: 13,
    name: 'Acme Social Care',
    priority: 3,
    ready_members: 2,
    total_members: 5,
    with_operator: 326,
    queued: 9,
    pending: 2,
    active: 5,
    snoozed: 11,
    resolved: 374,
    longest_handle_sec: 1845,
    longest_handle_since: null,
    longest_wait_sec: 540,
    longest_wait_since: null,
  },
];

const DEMO_MEMBERS = [
  {
    user_id: 201,
    name: 'Nadia Hassan',
    email: 'nadia@demo.local',
    initials: 'NH',
    role: 'agent',
    state: 'ready',
    not_ready_reason_id: null,
    not_ready_reason_name: null,
    state_since: null,
    status_duration_sec: 5420,
    assigned_groups_count: 3,
    assigned_groups: [
      { id: 11, name: 'Acme Campaign WhatsApp', agent_ready: true },
      { id: 12, name: 'Acme Online Support', agent_ready: true },
      { id: 13, name: 'Acme Social Care', agent_ready: true },
    ],
    pending: 1,
    active: 4,
    longest_handle_sec: 1920,
    longest_handle_since: null,
    longest_wait_sec: 245,
    longest_wait_since: null,
  },
  {
    user_id: 202,
    name: 'Karim Mansour',
    email: 'karim@demo.local',
    initials: 'KM',
    role: 'agent',
    state: 'not_ready',
    not_ready_reason_id: 1,
    not_ready_reason_name: 'Break',
    state_since: null,
    status_duration_sec: 915,
    assigned_groups_count: 2,
    assigned_groups: [
      { id: 11, name: 'Acme Campaign WhatsApp', agent_ready: true },
      { id: 12, name: 'Acme Online Support', agent_ready: false },
    ],
    pending: 0,
    active: 1,
    longest_handle_sec: 740,
    longest_handle_since: null,
    longest_wait_sec: 0,
    longest_wait_since: null,
  },
  {
    user_id: 203,
    name: 'Salma Farid',
    email: 'salma@demo.local',
    initials: 'SF',
    role: 'agent',
    state: 'offline',
    not_ready_reason_id: null,
    not_ready_reason_name: null,
    state_since: null,
    status_duration_sec: 3600,
    assigned_groups_count: 1,
    assigned_groups: [{ id: 13, name: 'Acme Social Care', agent_ready: true }],
    pending: 0,
    active: 0,
    longest_handle_sec: 0,
    longest_handle_since: null,
    longest_wait_sec: 0,
    longest_wait_since: null,
  },
];

const DEMO_INTERACTIONS = [
  {
    id: 501,
    display_id: 4012,
    monitor_status: 'active',
    chatwoot_status: 'open',
    contact: {
      id: 701,
      name: 'Layla Hassan',
      email: 'layla.hassan@example.test',
      phone_number: '+15550101001',
      initials: 'LH',
    },
    channel: { id: 31, inbox_id: 301, name: 'Acme Webchat', kind: 'webchat' },
    workgroup: { id: 12, name: 'Acme Online Support' },
    assignee: { id: 201, name: 'Nadia Hassan', initials: 'NH' },
    labels: [
      { slug: 'order_inquiry', title: 'Order Inquiry', color: '#0C646E' },
      { slug: 'vip_customer', title: 'VIP Customer', color: '#1AB296' },
    ],
    created_at: '2026-12-18T11:12:00Z',
    last_activity_at: '2026-12-18T11:58:00Z',
    waiting_since: null,
    can_open_live: false,
  },
  {
    id: 502,
    display_id: 4013,
    monitor_status: 'pending',
    chatwoot_status: 'open',
    contact: {
      id: 702,
      name: 'Omar Nabil',
      email: 'omar.nabil@example.test',
      phone_number: '+15550101002',
      initials: 'ON',
    },
    channel: { id: 32, inbox_id: 302, name: 'Acme WhatsApp', kind: 'whatsapp_cloud' },
    workgroup: { id: 11, name: 'Acme Campaign WhatsApp' },
    assignee: { id: 201, name: 'Nadia Hassan', initials: 'NH' },
    labels: [{ slug: 'shipping_delay', title: 'Shipping Delay', color: '#FE7312' }],
    created_at: '2026-12-18T11:35:00Z',
    last_activity_at: '2026-12-18T11:56:00Z',
    waiting_since: '2026-12-18T11:56:00Z',
    can_open_live: false,
  },
  {
    id: 503,
    display_id: 4014,
    monitor_status: 'queued',
    chatwoot_status: 'open',
    contact: {
      id: 703,
      name: 'Heba Adel',
      email: 'heba.adel@example.test',
      phone_number: '+15550101003',
      initials: 'HA',
    },
    channel: { id: 33, inbox_id: 303, name: 'Acme Facebook Page', kind: 'facebook_comments' },
    workgroup: { id: 13, name: 'Acme Social Care' },
    assignee: null,
    labels: [{ slug: 'escalated', title: 'Escalated', color: '#DC3545' }],
    created_at: '2026-12-18T11:48:00Z',
    last_activity_at: '2026-12-18T11:59:00Z',
    waiting_since: '2026-12-18T11:48:00Z',
    can_open_live: false,
  },
];

async function setupMonitorSession(
  page: Page,
  opts: { role?: 'admin' | 'supervisor' | 'agent'; locale?: 'en' | 'ar' } = {}
) {
  const role = opts.role ?? 'admin';
  const locale = opts.locale ?? 'en';
  const mePayload = buildDemoMe(role, locale);
  const membersState = structuredClone(DEMO_MEMBERS);
  const interactionsState = structuredClone(DEMO_INTERACTIONS);

  await page.addInitScript(
    ({ loc, email, name }) => {
      const origin = window.location.origin;
      const authority = `${origin}/auth/realms/fonex-omni`;
      const storageKey = `oidc.user:${authority}:omni-web`;
      window.sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          access_token: 'e2e-phase4-token',
          token_type: 'Bearer',
          scope: 'openid profile email',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          profile: { sub: 'e2e-sub-p4', email, name },
        })
      );
      window.localStorage.setItem('fonex_omni_locale', loc);

      // Deterministic mock WebSocket so MonitorChannel reports Live Updated and
      // tests can inject immediate RoomChannel omni.agent_state.changed pushes (🟠 5).
      const sockets: Array<{
        url: string;
        readyState: number;
        onopen: (() => void) | null;
        onmessage: ((ev: { data: string }) => void) | null;
        onclose: (() => void) | null;
        send: (data: string) => void;
        close: () => void;
      }> = [];
      (window as unknown as { __omniSockets: typeof sockets }).__omniSockets = sockets;

      class MockCableWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((ev: { data: string }) => void) | null = null;
        onclose: (() => void) | null = null;
        constructor(public url: string) {
          sockets.push(this);
          setTimeout(() => this.onopen?.(), 15);
        }
        // Like ActionCable: a subscribe command is answered with
        // confirm_subscription for the same identifier; the monitor shows
        // Live only after it (review of phases 4-6, Must fix 1).
        send(data: string): void {
          let frame: { command?: string; identifier?: string };
          try {
            frame = JSON.parse(data) as { command?: string; identifier?: string };
          } catch {
            return;
          }
          if (frame.command !== 'subscribe') return;
          setTimeout(() => {
            this.onmessage?.({
              data: JSON.stringify({ identifier: frame.identifier, type: 'confirm_subscription' }),
            });
          }, 5);
        }
        close(): void {
          this.readyState = 3;
          this.onclose?.();
        }
      }
      window.WebSocket = MockCableWebSocket as unknown as typeof WebSocket;
    },
    { loc: locale, email: mePayload.user.email, name: mePayload.user.name }
  );

  await page.route('**/api/omni/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path.endsWith('/me')) {
      await route.fulfill({ json: mePayload });
      return;
    }
    if (path.endsWith('/agent-state') && req.method() === 'GET') {
      await route.fulfill({
        json: {
          agent_state: {
            user_id: mePayload.user.chatwoot_user_id,
            state: 'ready',
            not_ready_reason_id: null,
            not_ready_reason_name: null,
            since: NOW_ISO,
            duration_sec: 120,
            last_heartbeat_at: NOW_ISO,
            disconnected_at: null,
          },
          not_ready_reasons: [{ id: 1, name: 'Break', position: 1 }],
          workgroups: [],
        },
      });
      return;
    }
    if (path.endsWith('/agent-state/heartbeat')) {
      await route.fulfill({
        json: {
          agent_state: {
            user_id: mePayload.user.chatwoot_user_id,
            state: 'ready',
            not_ready_reason_id: null,
            not_ready_reason_name: null,
            since: NOW_ISO,
            duration_sec: 135,
            last_heartbeat_at: NOW_ISO,
            disconnected_at: null,
          },
          server_time: NOW_ISO,
        },
      });
      return;
    }
    if (path.endsWith('/monitor/overview')) {
      await route.fulfill({ json: DEMO_OVERVIEW });
      return;
    }
    if (path.endsWith('/monitor/workgroups')) {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const rows = DEMO_WORKGROUPS.filter((w) => !q || w.name.toLowerCase().includes(q));
      await route.fulfill({
        json: { workgroups: rows, meta: { total: rows.length, computed_at: NOW_ISO, filtered_by_assigned: false } },
      });
      return;
    }
    if (path.endsWith('/monitor/members')) {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const wgId = url.searchParams.get('workgroup_id');
      const rows = membersState.filter((m) => {
        if (q && !m.name.toLowerCase().includes(q)) return false;
        if (wgId && !m.assigned_groups.some((g) => String(g.id) === wgId)) return false;
        return true;
      });
      await route.fulfill({
        json: { members: rows, meta: { total: rows.length, computed_at: NOW_ISO, filtered_by_assigned: false } },
      });
      return;
    }
    if (path.endsWith('/monitor/interactions')) {
      const status = url.searchParams.get('status') || '';
      const rows = interactionsState.filter((i) => !status || i.monitor_status === status);
      await route.fulfill({
        json: {
          interactions: rows,
          meta: { total: rows.length, page: 1, per_page: 25, computed_at: NOW_ISO, filtered_by_assigned: false },
        },
      });
      return;
    }
    if (/\/agent-states\/\d+\/set-offline$/.test(path)) {
      const uid = Number(path.split('/').slice(-2, -1)[0]);
      const target = membersState.find((m) => m.user_id === uid);
      if (target) target.state = 'offline';
      await route.fulfill({
        json: {
          agent_state: {
            user_id: uid,
            state: 'offline',
            not_ready_reason_id: null,
            not_ready_reason_name: null,
            since: NOW_ISO,
            duration_sec: 0,
            last_heartbeat_at: null,
            disconnected_at: null,
          },
        },
      });
      return;
    }
    if (path.endsWith('/agent-state-logs')) {
      await route.fulfill({
        json: {
          logs: [
            {
              id: 10,
              user_id: 201,
              user_name: 'Nadia Hassan',
              previous_state: 'offline',
              state: 'ready',
              not_ready_reason_id: null,
              reason_name: null,
              source: 'user',
              changed_by_user_id: 201,
              started_at: '2026-12-18T10:30:00Z',
              ended_at: null,
              duration_sec: 5400,
            },
          ],
        },
      });
      return;
    }
    if (/\/monitor\/interactions\/\d+\/resolve$/.test(path)) {
      const cid = Number(path.split('/').slice(-2, -1)[0]);
      const target = interactionsState.find((i) => i.id === cid);
      if (target) target.monitor_status = 'resolved';
      await route.fulfill({ json: { interaction: target || interactionsState[0] } });
      return;
    }
    if (/\/monitor\/interactions\/\d+\/transfer$/.test(path)) {
      const cid = Number(path.split('/').slice(-2, -1)[0]);
      const target = interactionsState.find((i) => i.id === cid);
      await route.fulfill({ json: { interaction: target || interactionsState[0] } });
      return;
    }
    if (path.endsWith('/channels')) {
      await route.fulfill({
        json: {
          channels: [
            { id: 31, inbox_id: 301, channel_kind: 'webchat', name: 'Acme Webchat', tag: 'web', brand_label: 'Acme', enabled: true, status: 'connected', reauth_required: false, created_at: NOW_ISO, updated_at: NOW_ISO },
            { id: 32, inbox_id: 302, channel_kind: 'whatsapp_cloud', name: 'Acme WhatsApp', tag: 'wa', brand_label: 'Acme', enabled: true, status: 'connected', reauth_required: false, created_at: NOW_ISO, updated_at: NOW_ISO },
          ],
          meta: { total: 2, page: 1, per_page: 100, limits: {} },
        },
      });
      return;
    }
    if (path.endsWith('/livechat-settings')) {
      await route.fulfill({
        json: {
          settings: { agent_disconnect_timeout_sec: 120, chat_history_retention_days: 90, filter_by_assigned_workgroup: false, show_all_filters: true, show_metadata: true, show_aggregated_sessions: true, auto_assign_on_reply: true },
          not_ready_reasons: [{ id: 1, name: 'Break', position: 1 }],
          labels: [
            { id: 1, title: 'Order Inquiry', slug: 'order_inquiry', color: '#0C646E', position: 1 },
            { id: 2, title: 'VIP Customer', slug: 'vip_customer', color: '#1AB296', position: 2 },
          ],
        },
      });
      return;
    }
    if (path.endsWith('/workgroups')) {
      await route.fulfill({
        json: {
          workgroups: DEMO_WORKGROUPS.map((w) => ({
            id: w.id,
            name: w.name,
            description: '',
            priority: w.priority,
            allow_agent_readiness: true,
            routing_strategy: 'least_busy',
            max_concurrent_conversations: 5,
            handover_timeout_sec: 60,
            member_count: w.total_members,
            channel_count: 1,
            skill_tags: [],
            created_at: NOW_ISO,
            updated_at: NOW_ISO,
          })),
          total: DEMO_WORKGROUPS.length,
          filtered_by_assigned: false,
        },
      });
      return;
    }
    if (path.endsWith('/workspace-members')) {
      await route.fulfill({
        json: {
          members: DEMO_MEMBERS.map((m) => ({ user_id: m.user_id, name: m.name, email: m.email, role: m.role })),
        },
      });
      return;
    }
    await route.fulfill({ json: { ok: true } });
  });
}

async function maybeCapture(page: Page, filename: string) {
  if (!CAPTURE) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(SHOTS_DIR, filename), fullPage: false });
}

test.describe('Phase 4 — Realtime Monitor ([01], [02], [37]) & Immediate Offline Push (🟠 5)', () => {
  test('renders Workgroups [01], Members [02], Interactions [37] in EN LTR and executes supervisor actions', async ({
    page,
  }) => {
    await setupMonitorSession(page, { role: 'admin', locale: 'en' });
    await page.goto('supervisor/realtime-monitor');

    await expect(page.getByTestId('realtime-monitor-view')).toBeVisible();
    await expect(page.getByTestId('monitor-live-indicator')).toContainText('Live Updated');
    await expect(page.getByTestId('overview-count-all')).toHaveText('2726');
    await expect(page.getByTestId('monitor-wg-row-11')).toBeVisible();
    await maybeCapture(page, '01-realtime-monitor-workgroups-en.png');

    // Switch to Tab 2: Members [02]
    await page.getByTestId('monitor-tab-members').click();
    await expect(page.getByTestId('monitor-member-row-201')).toBeVisible();
    await maybeCapture(page, '02-realtime-monitor-members-en.png');

    // Open Member Details drawer & verify state logs
    await page.getByTestId('member-action-details-201').click();
    await expect(page.getByTestId('member-details-drawer')).toBeVisible();
    await expect(page.getByTestId('state-log-row-10')).toBeVisible();
    await page.getByTestId('drawer-close-btn').click();

    // Set Nadia offline via confirmation dialog
    await page.getByTestId('member-action-offline-201').click();
    await expect(page.getByTestId('set-offline-confirm-modal')).toBeVisible();
    await page.getByTestId('btn-confirm-set-offline').click();
    await expect(page.getByTestId('member-status-dot-201')).toHaveAttribute('data-state', 'offline');

    // Switch to Tab 3: Interactions [37]
    await page.getByTestId('monitor-tab-interactions').click();
    await expect(page.getByTestId('monitor-int-row-501')).toBeVisible();
    // Dismiss toast and clear hover before screenshot
    const toasts = page.locator('[aria-live="polite"] button');
    while ((await toasts.count()) > 0) await toasts.first().click();
    await page.mouse.move(10, 10);
    await maybeCapture(page, '37-realtime-monitor-interactions-en.png');

    // Click Overview card 'Pending' -> filters interactions
    await page.getByTestId('overview-link-pending').click();
    await expect(page.getByTestId('monitor-int-row-502')).toBeVisible();
    await expect(page.getByTestId('monitor-int-row-501')).toHaveCount(0);

    // Supervisor Resolve action
    await page.getByTestId('int-action-resolve-502').click();
    await expect(page.getByTestId('monitor-resolve-confirm-modal')).toBeVisible();
    await page.getByTestId('btn-confirm-monitor-resolve').click();
    await expect(page.getByTestId('monitor-resolve-confirm-modal')).toHaveCount(0);
  });

  test('renders Workgroups [01], Members [02], Interactions [37] in Arabic RTL', async ({ page }) => {
    await setupMonitorSession(page, { role: 'admin', locale: 'ar' });
    await page.goto('supervisor/realtime-monitor');

    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('realtime-monitor-view')).toBeVisible();
    await expect(page.getByTestId('monitor-wg-row-11')).toBeVisible();
    await maybeCapture(page, '01-realtime-monitor-workgroups-ar-rtl.png');

    await page.getByTestId('monitor-tab-members').click();
    await expect(page.getByTestId('monitor-member-row-201')).toBeVisible();
    await maybeCapture(page, '02-realtime-monitor-members-ar-rtl.png');

    await page.getByTestId('monitor-tab-interactions').click();
    await expect(page.getByTestId('monitor-int-row-501')).toBeVisible();
    await maybeCapture(page, '37-realtime-monitor-interactions-ar-rtl.png');
  });

  test('blocks agent role from Realtime Monitor and pushes supervisor set-offline to agent UI in < 2s (🟠 5)', async ({
    page,
  }) => {
    await setupMonitorSession(page, { role: 'agent', locale: 'en' });
    await page.goto('supervisor/realtime-monitor');
    await expect(page).toHaveURL(/access-denied/);

    // Agent on Home shows Ready status dot initially
    await page.goto('home');
    const dot = page.getByTestId('agent-status-dot');
    await expect(dot).toHaveAttribute('data-state', 'ready');

    // Simulate server RoomChannel push from supervisor clicking ⏏ Set member offline
    const startedAt = Date.now();
    await page.evaluate(() => {
      const socks = (window as unknown as {
        __omniSockets?: Array<{ onmessage?: ((ev: { data: string }) => void) | null }>;
      }).__omniSockets || [];
      for (const s of socks) {
        s.onmessage?.({
          data: JSON.stringify({
            message: {
              event: 'omni.agent_state.changed',
              data: {
                user_id: 201,
                state: 'offline',
                not_ready_reason_id: null,
                not_ready_reason_name: null,
                since: '2026-12-18T12:05:00Z',
              },
            },
          }),
        });
      }
    });

    await expect(dot).toHaveAttribute('data-state', 'offline', { timeout: 2000 });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});
