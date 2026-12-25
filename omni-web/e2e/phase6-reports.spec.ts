import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const RAW_DIR = join(process.cwd(), '..', 'docs', 'phase-6', 'raw');

async function seedAuthAndReportMocks(page: Page, locale: 'en' | 'ar' = 'en') {
  await page.addInitScript((loc) => {
    const origin = window.location.origin;
    const authority = `${origin}/auth/realms/fonex-omni`;
    const storageKey = `oidc.user:${authority}:omni-web`;
    window.localStorage.setItem('omni.locale', loc);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-admin', email: 'admin@demo.local', name: 'Nour Admin' },
      })
    );
  }, locale);

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/me')) {
      return route.fulfill({
        json: {
          user: {
            id: 1,
            chatwoot_user_id: 1,
            name: 'Nour Admin',
            email: 'admin@demo.local',
            initials: 'NA',
            role: 'admin',
            preferred_locale: locale,
          },
          role: 'admin',
          permissions: {
            home: true,
            service_desk: true,
            supervisor_hub: true,
            agentic_ai: true,
            setup: true,
            organization: true,
            manage_branding: true,
            view_audit_logs: true,
          },
          active_workspace: {
            id: 1,
            name: 'Fonex Demo',
            logo_url: null,
            website: null,
            default_locale: 'en',
            timezone: 'Africa/Cairo',
          },
          workspaces: [
            { id: 1, name: 'Fonex Demo', role: 'admin', logo_url: null, website: null, default_locale: 'en', timezone: 'Africa/Cairo' },
          ],
          branding: {
            product_name: 'Fonex Omni',
            primary_color: '#0C646E',
            primary_dark_color: '#0B464B',
            accent_color: '#1AB296',
            logo_url: null,
            workspace_logo_url: null,
            workspace_website: null,
          },
        },
      });
    }
    if (url.includes('/agent-state')) {
      return route.fulfill({
        json: { agent_state: { state: 'ready', since: new Date().toISOString() }, reasons: [] },
      });
    }
    if (url.includes('/channels')) {
      return route.fulfill({
        json: { channels: [], limits: { webchat: { used: 2, limit: 4 } }, pagination: { page: 1, per_page: 1, total: 2, total_pages: 1 } },
      });
    }
    if (url.includes('/reports/home-summary')) {
      return route.fulfill({
        json: {
          timezone: 'Africa/Cairo',
          last_24h: { count: 1566, prev_count: 1437, delta_pct: 9.0 },
          this_week: { count: 11325, prev_count: 7260, delta_pct: 56.0 },
        },
      });
    }
    if (url.includes('/reports/catalog')) {
      return route.fulfill({
        json: {
          dashboards: [],
          options: {
            timezone: 'Africa/Cairo',
            restricted_scope: false,
            sales_api_key_prefix: null,
            workgroups: [{ id: 1, name: 'Support Tier 1' }, { id: 2, name: 'Billing Desk' }],
            channels: [{ id: 1, name: 'Website Chat', platform: 'Channel::WebWidget' }],
            platforms: ['Channel::WebWidget'],
            agents: [{ id: 2, name: 'Nadia Agent', email: 'nadia@demo.local' }],
            labels: [{ id: 1, title: 'vip_order', color: '#0C646E' }],
          },
        },
      });
    }
    if (url.includes('/reports/live-performance')) {
      return route.fulfill({
        json: {
          tab: 'overall',
          date: '2026-12-16',
          timezone: 'Africa/Cairo',
          notice: 'Today only (Midnight to Current Time, Africa/Cairo)',
          kpis: {
            total_conversations: 2561,
            routed_conversations: 1940,
            handled_conversations: 1812,
            abandoned_conversations: 74,
            misses_count: 19,
            transfers_count: 34,
            manual_joined_count: 11,
            avg_first_response_sec: 28.4,
            avg_resolution_sec: 245.0,
          },
          series: [
            { hour: 8, label: '08:00', total: 140, routed: 110, handled: 102, abandoned: 4 },
            { hour: 9, label: '09:00', total: 290, routed: 225, handled: 210, abandoned: 9 },
            { hour: 10, label: '10:00', total: 420, routed: 340, handled: 318, abandoned: 12 },
            { hour: 11, label: '11:00', total: 510, routed: 400, handled: 380, abandoned: 14 },
          ],
          rows: [
            {
              conversation_id: 101,
              session_id: 1042,
              contact_name: 'Salma Visitor',
              channel_name: 'Website Chat',
              platform: 'Channel::WebWidget',
              workgroup_name: 'Support Tier 1',
              agent_name: 'Nadia Agent',
              status: 1,
              first_response_sec: 22.0,
              resolution_time_sec: 195.0,
            },
          ],
          pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
        },
      });
    }
    if (url.includes('/reports/agents-adherence')) {
      return route.fulfill({
        json: {
          from: '2026-12-10',
          to: '2026-12-16',
          timezone: 'Africa/Cairo',
          kpis: {
            total_agents: 2,
            scheduled_agents: 1,
            unscheduled_agents: 1,
            avg_adherence_pct: 95.2,
            avg_conformance_pct: 99.1,
            total_late_logins: 1,
            total_early_logouts: 0,
            total_break_overuse_min: 8,
          },
          agents: [
            {
              user_id: 2,
              name: 'Nadia Agent',
              email: 'nadia@demo.local',
              shift_status: 'scheduled',
              shift_name: 'Morning Shift',
              scheduled_min: 480,
              ready_min: 457,
              adherence_pct: 95.2,
              conformance_pct: 99.1,
              late_login_min: 4,
              late_login_count: 1,
              early_logout_min: 0,
              early_logout_count: 0,
              break_min: 38,
              break_overuse_min: 8,
            },
            {
              user_id: 3,
              name: 'Karim Agent',
              email: 'karim@demo.local',
              shift_status: 'no_shift',
              shift_name: null,
              scheduled_min: 0,
              ready_min: 0,
              adherence_pct: null,
              conformance_pct: null,
              late_login_min: 0,
              late_login_count: 0,
              early_logout_min: 0,
              early_logout_count: 0,
              break_min: 0,
              break_overuse_min: 0,
            },
          ],
        },
      });
    }
    if (url.includes('/reports/text-search')) {
      return route.fulfill({
        json: {
          query: 'فاتوره',
          from: '2026-12-01',
          to: '2026-12-16',
          timezone: 'Africa/Cairo',
          include_private: false,
          kpis: { total_matches: 1, distinct_conversations: 1 },
          trend: [{ bucket: '2026-12-16', matches: 1 }],
          results: [
            {
              message_id: 1,
              conversation_id: 101,
              session_id: 1042,
              channel_name: 'Website Chat',
              platform: 'Channel::WebWidget',
              workgroup_name: 'Support Tier 1',
              contact_name: 'Salma Visitor',
              agent_name: 'Nadia Agent',
              message_type: 'incoming',
              private: false,
              content: 'مَرْحَبًا أريد متابعة الفَاتُورَة',
              snippet: 'مَرْحَبًا أريد متابعة <<الفَاتُورَة>>',
              created_at: '2026-12-16T09:00:00Z',
            },
          ],
          pagination: { page: 1, per_page: 25, total: 1, total_pages: 1 },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

test.describe('Phase 6 — Reports Hub [07], Live Performance [33], Home [03] & Arabic RTL', () => {
  test('renders Reports Hub [07], Live Performance [33], and Home [03] in EN at 1536x864', async ({ page }) => {
    if (CAPTURE) mkdirSync(RAW_DIR, { recursive: true });
    await page.setViewportSize({ width: 1536, height: 864 });
    await seedAuthAndReportMocks(page, 'en');

    await page.goto('/app/supervisor/reports');
    await expect(page.getByTestId('reports-hub-view')).toBeVisible();
    await expect(page.getByTestId('report-card-live-performance')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: join(RAW_DIR, '07-supervisor-reports-en.png') });
    }

    await page.getByTestId('report-card-live-performance').click();
    await expect(page.getByTestId('live-performance-report-view')).toBeVisible();
    await expect(page.getByTestId('kpi-live-total')).toContainText('2,561');
    if (CAPTURE) {
      await page.screenshot({ path: join(RAW_DIR, '33-report-live-performance-en.png') });
    }

    await page.goto('/app/home');
    await expect(page.getByTestId('home-live-count')).toContainText('1,566');
    await expect(page.getByTestId('home-week-count')).toContainText('11,325');
    if (CAPTURE) {
      await page.screenshot({ path: join(RAW_DIR, '03-home-dashboard-en.png') });
    }
  });

  test('renders Reports Hub [07] and Live Performance [33] in AR-RTL at 1536x864', async ({ page }) => {
    if (CAPTURE) mkdirSync(RAW_DIR, { recursive: true });
    await page.setViewportSize({ width: 1536, height: 864 });
    await seedAuthAndReportMocks(page, 'ar');

    await page.goto('/app/supervisor/reports');
    await expect(page.getByTestId('reports-hub-view')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    if (CAPTURE) {
      await page.screenshot({ path: join(RAW_DIR, '07-supervisor-reports-ar-rtl.png') });
    }

    await page.getByTestId('report-card-live-performance').click();
    await expect(page.getByTestId('live-performance-report-view')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: join(RAW_DIR, '33-report-live-performance-ar-rtl.png') });
    }
  });
});
