import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-2/raw');

const DEMO_ME = {
  user: {
    id: 1,
    chatwoot_user_id: 101,
    name: 'Admin Demo',
    email: 'admin@demo.local',
    initials: 'AD',
    role: 'admin',
    preferred_locale: 'en',
  },
  role: 'admin',
  permissions: { home: true, service_desk: true, supervisor_hub: true, agentic_ai: true, setup: true, organization: true },
  active_workspace: { id: 100, name: 'Acme Demo', logo_url: null, website: 'https://acme.demo.local', default_locale: 'en', timezone: 'UTC' },
  workspaces: [{ id: 100, name: 'Acme Demo', role: 'admin', users_count: 8, logo_url: null, website: 'https://acme.demo.local' }],
  branding: { product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296' },
};

const DEMO_WORKGROUPS = [
  { id: 1, name: 'Acme Web Sales', description: 'Online sales queue', priority: 1, allow_agent_readiness: true, routing_strategy: 'least_busy', max_concurrent_conversations: 5, handover_timeout_sec: 60, chatwoot_team_id: 11, members_count: 4, inbox_ids: [104] },
  { id: 2, name: 'Northstar WhatsApp', description: 'WhatsApp Cloud queue', priority: 1, allow_agent_readiness: true, routing_strategy: 'least_busy', max_concurrent_conversations: 5, handover_timeout_sec: 60, chatwoot_team_id: 12, members_count: 5, inbox_ids: [105] },
  { id: 3, name: 'Acme Instagram DM', description: 'Instagram DMs team', priority: 5, allow_agent_readiness: false, routing_strategy: 'round_robin', max_concurrent_conversations: 4, handover_timeout_sec: 90, chatwoot_team_id: 13, members_count: 13, inbox_ids: [] },
  { id: 4, name: 'Acme Web Support', description: 'General website support', priority: 1, allow_agent_readiness: true, routing_strategy: 'least_busy', max_concurrent_conversations: 5, handover_timeout_sec: 60, chatwoot_team_id: 14, members_count: 5, inbox_ids: [] },
  { id: 5, name: 'Delta WhatsApp Sales', description: 'Regional sales desk', priority: 1, allow_agent_readiness: false, routing_strategy: 'skill', max_concurrent_conversations: 4, handover_timeout_sec: 60, chatwoot_team_id: 15, members_count: 7, inbox_ids: [] },
  { id: 6, name: 'Acme Social Comments', description: 'FB & IG comment care', priority: 7, allow_agent_readiness: false, routing_strategy: 'round_robin', max_concurrent_conversations: 6, handover_timeout_sec: 120, chatwoot_team_id: 16, members_count: 7, inbox_ids: [106] },
];

const DEMO_MEMBERS = [
  { user_id: 1, name: 'Admin Demo', email: 'admin@demo.local', role: 'admin', initials: 'AD' },
  { user_id: 2, name: 'Supervisor Demo', email: 'supervisor@demo.local', role: 'supervisor', initials: 'SD' },
  { user_id: 3, name: 'Agent Demo', email: 'agent@demo.local', role: 'agent', initials: 'AG' },
];

const DEMO_REASONS = [
  { id: 1, name: 'Break', position: 1 },
  { id: 2, name: 'Lunch', position: 2 },
  { id: 3, name: 'Training', position: 3 },
  { id: 4, name: 'Follow Order', position: 4 },
  { id: 5, name: 'Technical Check', position: 5 },
  { id: 6, name: 'Pre-Break', position: 6 },
];

const DEMO_LABELS = [
  { id: 1, title: 'Order Inquiry', slug: 'order-inquiry', color: '#0C646E', position: 1 },
  { id: 2, title: 'Part Booked', slug: 'part-booked', color: '#1AB296', position: 2 },
  { id: 3, title: 'Inquiry Only', slug: 'inquiry-only', color: '#3B82F6', position: 3 },
  { id: 4, title: 'Price Issue', slug: 'price-issue', color: '#FE7312', position: 4 },
  { id: 5, title: 'Out of Stock', slug: 'out-of-stock', color: '#DC3545', position: 5 },
];

async function seedAdminSession(page: Page) {
  const state = {
    agentState: 'ready',
    notReadyReasonId: null as number | null,
    notReadyReasonName: null as string | null,
    livechat: {
      agent_disconnect_timeout_sec: 0,
      livechat_history_duration_min: 1440,
      show_metadata: false,
      show_aggregated_sessions: false,
      show_all_filters: true,
      filter_by_assigned_workgroup: false,
      default_handover_timeout_sec: 60,
    },
  };

  await page.addInitScript(() => {
    const origin = window.location.origin;
    const storageKey = `oidc.user:${origin}/auth/realms/fonex-omni:omni-web`;
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: 'e2e-p2-token',
        token_type: 'Bearer',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'e2e-p2-1', email: 'admin@demo.local', name: 'Admin Demo' },
      })
    );
    window.localStorage.setItem('fonex_omni_locale', 'en');
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'denied' },
    });
  });

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    if (url.endsWith('/me')) {
      await route.fulfill({ json: DEMO_ME });
      return;
    }
    if (url.endsWith('/me/preferences')) {
      const body = route.request().postDataJSON() as { preferred_locale: string };
      await route.fulfill({ json: { user: { ...DEMO_ME.user, preferred_locale: body.preferred_locale } } });
      return;
    }
    if (url.includes('/workspace-members')) {
      await route.fulfill({ json: { members: DEMO_MEMBERS } });
      return;
    }
    if (url.includes('/channels') && method === 'GET') {
      await route.fulfill({
        json: {
          channels: [
            { id: 4, inbox_id: 104, name: 'Acme Online Support', channel_kind: 'webchat' },
            { id: 5, inbox_id: 105, name: 'Acme WhatsApp Cloud', channel_kind: 'whatsapp_cloud' },
          ],
          meta: { total: 2, page: 1, per_page: 10 },
          limits: {},
        },
      });
      return;
    }
    if (url.includes('/workgroups') && method === 'GET') {
      await route.fulfill({ json: { workgroups: DEMO_WORKGROUPS, total: DEMO_WORKGROUPS.length, filtered_by_assigned: false } });
      return;
    }
    if (url.includes('/workgroups') && method === 'POST') {
      await route.fulfill({ status: 201, json: { workgroup: DEMO_WORKGROUPS[0] } });
      return;
    }
    if (url.includes('/livechat-settings') && method === 'GET') {
      await route.fulfill({ json: { livechat_settings: state.livechat, not_ready_reasons: DEMO_REASONS, labels: DEMO_LABELS } });
      return;
    }
    if (url.includes('/livechat-settings') && method === 'PATCH') {
      Object.assign(state.livechat, route.request().postDataJSON());
      await route.fulfill({ json: { livechat_settings: state.livechat, not_ready_reasons: DEMO_REASONS, labels: DEMO_LABELS } });
      return;
    }
    if (url.endsWith('/agent-state') && method === 'GET') {
      await route.fulfill({
        json: {
          agent_state: {
            user_id: 1,
            state: state.agentState,
            not_ready_reason_id: state.notReadyReasonId,
            not_ready_reason_name: state.notReadyReasonName,
            since: '2026-12-15T10:00:00Z',
            duration_sec: 10,
            last_heartbeat_at: '2026-12-15T10:00:00Z',
            disconnected_at: null,
          },
          not_ready_reasons: DEMO_REASONS,
          workgroups: [{ workgroup_id: 1, workgroup_name: 'Acme Web Sales', allow_agent_readiness: true, agent_ready: true }],
        },
      });
      return;
    }
    if (url.endsWith('/agent-state') && method === 'PATCH') {
      const body = route.request().postDataJSON() as { state?: string; not_ready_reason_id?: number | null };
      if (body.state) state.agentState = body.state;
      state.notReadyReasonId = body.not_ready_reason_id ?? null;
      state.notReadyReasonName = DEMO_REASONS.find((r) => r.id === state.notReadyReasonId)?.name ?? null;
      await route.fulfill({
        json: {
          agent_state: {
            user_id: 1,
            state: state.agentState,
            not_ready_reason_id: state.notReadyReasonId,
            not_ready_reason_name: state.notReadyReasonName,
            since: '2026-12-15T10:00:00Z',
            duration_sec: 0,
            last_heartbeat_at: '2026-12-15T10:00:00Z',
            disconnected_at: null,
          },
          workgroups: [{ workgroup_id: 1, workgroup_name: 'Acme Web Sales', allow_agent_readiness: true, agent_ready: true }],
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
  await page.waitForTimeout(220);
  await page.screenshot({ path: resolve(SHOTS_DIR, filename), fullPage: false });
}

test.describe('Phase 2 — Workgroups [05][39], Livechat Settings [06][49] & Agent Presence', () => {
  test('verifies Workgroups list, 2-step Wizard, Livechat Settings top/bottom, Agent status, and Arabic RTL', async ({
    page,
  }) => {
    await seedAdminSession(page);

    // 1. Workgroups List [05] EN
    await page.goto('supervisor/workgroups');
    await expect(page.getByTestId('workgroups-page')).toBeVisible();
    await expect(page.getByTestId('workgroups-count')).toHaveText('6');
    await maybeCapture(page, '05-supervisor-workgroups-en.png');

    // Switch to AR RTL for Workgroups [05] RTL capture
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.waitForTimeout(150);
    const toasts = page.locator('[aria-live="polite"] button');
    while ((await toasts.count()) > 0) await toasts.first().click();
    await maybeCapture(page, '05-supervisor-workgroups-ar-rtl.png');

    // Switch back to EN & test Agent Status Not Ready -> Ready
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await page.waitForTimeout(150);
    while ((await toasts.count()) > 0) await toasts.first().click();

    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('status-btn-not-ready').click();
    await page.getByTestId('select-reason-1').click();
    await expect(page.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'not_ready');
    await page.getByTestId('status-btn-ready').click();
    await expect(page.getByTestId('agent-status-dot')).toHaveAttribute('data-state', 'ready');
    await page.getByTestId('user-menu-trigger').click();
    while ((await toasts.count()) > 0) await toasts.first().click();

    // 2. Workgroup Create Wizard [39]
    await page.getByTestId('create-workgroup-btn').click();
    await expect(page.getByTestId('workgroup-wizard-page')).toBeVisible();
    await expect(page.getByTestId('wizard-step-1-panel')).toBeVisible();
    await maybeCapture(page, '39-workgroup-create-wizard-en.png');

    await page.getByTestId('wg-name-input').fill('Acme Enterprise Support');
    await page.getByTestId('wg-priority-select').selectOption('1');
    await page.getByTestId('wg-next-btn').click();
    await expect(page.getByTestId('wizard-step-2-panel')).toBeVisible();

    // 3. Livechat Settings Top [06] & Visibility/Metadata Bottom [49]
    await page.goto('setup/livechat-settings');
    await expect(page.getByTestId('livechat-settings-page')).toBeVisible();
    await expect(page.getByTestId('reasons-count-badge')).toContainText('6');
    await expect(page.getByTestId('labels-count-badge')).toContainText('5');
    await expect(page.getByTestId('save-livechat-settings-btn')).toBeDisabled();
    await maybeCapture(page, '06-setup-livechat-settings-en.png');

    // Scroll down to Save Changes so Visibility & Metadata + Save Changes button both match [49]
    await page.getByTestId('save-livechat-settings-btn').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    await maybeCapture(page, '49-livechat-settings-visibility-en.png');

    // Toggle Filter by assigned workgroup -> Save Changes becomes enabled
    await page.getByTestId('toggle-filter-by-assigned-workgroup').click();
    await expect(page.getByTestId('save-livechat-settings-btn')).toBeEnabled();
    await page.getByTestId('save-livechat-settings-btn').click();
    await expect(page.getByTestId('save-livechat-settings-btn')).toBeDisabled();

    // Switch to AR RTL for Livechat Settings [06] RTL capture
    await page.getByTestId('omni-main').evaluate((el) => el.scrollTo(0, 0));
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.waitForTimeout(150);
    while ((await toasts.count()) > 0) await toasts.first().click();
    await maybeCapture(page, '06-setup-livechat-settings-ar-rtl.png');
  });
});
