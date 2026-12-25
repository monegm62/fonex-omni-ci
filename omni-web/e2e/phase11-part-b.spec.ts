import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 11 Part B E2E & screenshot spec:
 * Business Info & Workgroup Hours (B1), Capacity Settings (B2),
 * System Health & Channel Health (B3), Audit Log (B4) —
 * EN & AR, RTL, 1536 px & 375 px zero horizontal overflow, plus empty/error/no-permission states.
 */
const SHOTS = process.env.P11B_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function collapseSidebarForMobile(page: Page) {
  await page.setViewportSize({ width: 375, height: 812 });
  const collapseBtn = page.getByTestId('sidebar-collapse-btn');
  if ((await collapseBtn.getAttribute('aria-expanded')) === 'true') {
    await collapseBtn.click();
    await page.waitForTimeout(200);
  }
  await noHorizontalScroll(page);
}

async function seedSession(
  page: Page,
  {
    locale = 'en',
    role = 'admin',
    emptyAudit = false,
    errorAudit = false,
  }: {
    locale?: 'en' | 'ar';
    role?: 'admin' | 'supervisor' | 'agent';
    emptyAudit?: boolean;
    errorAudit?: boolean;
  }
) {
  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('fonex_omni_locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-p11b', email: 'admin@demo.local', name: 'Nour Admin' },
      })
    );
  }, locale);

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/omni\/v1/, '');

    if (path === '/me') {
      return route.fulfill({
        json: {
          user: {
            id: 10,
            chatwoot_user_id: 10,
            name: locale === 'ar' ? 'نور الأدمن' : 'Nour Admin',
            email: 'admin@demo.local',
            initials: 'NA',
            role,
            preferred_locale: locale,
          },
          role,
          installation_owner: true,
          permissions: {},
          active_workspace: { id: 1, name: locale === 'ar' ? 'شركة النيل' : 'Nile Demo' },
          workspaces: [{ id: 1, name: locale === 'ar' ? 'شركة النيل' : 'Nile Demo' }],
          branding: {
            product_name: 'Fonex Omni',
            primary_color: '#0C646E',
            primary_dark_color: '#0B464B',
            accent_color: '#1AB296',
          },
        },
      });
    }
    if (path === '/livechat-settings') {
      return route.fulfill({
        json: { livechat_settings: { ai_evaluation_enabled: false }, not_ready_reasons: [], labels: [] },
      });
    }
    if (path === '/agent-state') {
      return route.fulfill({ json: { state: 'ready', since: '2026-12-23T08:00:00Z' } });
    }
    if (path === '/business-info') {
      return route.fulfill({
        json: {
          workspace_id: 1,
          timezone: 'Africa/Cairo',
          business_profile: {
            business_name: locale === 'ar' ? 'دعم النيل التجريبي' : 'Nile Demo Support',
            website: 'https://nile-demo.example',
            phone: '22001100',
            phone_country: '+20',
            country: 'Egypt',
            address: '10 Tahrir Square',
            instagram: 'https://instagram.com/nile-demo',
            facebook: null,
            x_twitter: null,
            whatsapp: null,
            contact_email: 'admin@demo.local',
          },
          logo_url: null,
          work_availability: {
            mode: 'different',
            days: {
              sun: null,
              mon: { open: '09:00', close: '17:00' },
              tue: { open: '09:00', close: '17:00' },
              wed: { open: '09:00', close: '17:00' },
              thu: { open: '09:00', close: '17:00' },
              fri: { open: '22:00', close: '06:00' },
              sat: null,
            },
          },
        },
      });
    }
    if (path === '/workgroups/99/hours') {
      return route.fulfill({
        status: 403,
        json: { error: 'forbidden', message: 'Only a supervisor of this workgroup or an admin can manage its hours' },
      });
    }
    if (path === '/capacity-settings') {
      return route.fulfill({
        json: { capacity_settings: { check_on_agents_capacity: true, agents_capacity: 5 } },
      });
    }
    if (path === '/members') {
      const members = Array.from({ length: 26 }, (_, idx) => ({
        user_id: 301 + idx,
        name: locale === 'ar' ? `وكيل تجريبي ${idx + 1}` : `Demo Agent ${idx + 1}`,
        email: `agent${idx + 1}@demo.local`,
        role: 'agent',
        initials: `A${(idx + 1) % 10}`,
        last_activity_at: null,
        capacity: { chat: idx % 3 === 0 ? 3 : null, email: idx % 4 === 0 ? 2 : null },
      }));
      return route.fulfill({ json: { members } });
    }
    if (path === '/health') {
      return route.fulfill({
        json: {
          status: 'ok',
          service: 'omni-core',
          version: '0.1.0',
          timestamp: '2026-12-23T12:00:00Z',
          services:
            role === 'admin'
              ? [
                  { name: 'omni-core', status: 'ok', version: '0.1.0', last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'omni-core-worker', status: 'ok', version: '7.3.0', queue_latency_sec: 0.3, last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'omni-ai', status: 'ok', version: '0.2.0', last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'omni-ai-worker', status: 'ok', version: '0.2.0', queue_latency_sec: 0.1, last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'omni-flows', status: 'ok', version: '0.1.0', last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'omni-voice', status: 'not_installed', version: null, last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'keycloak', status: 'ok', version: null, last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'postgres', status: 'ok', version: '16.2', last_checked_at: '2026-12-23T12:00:00Z' },
                  { name: 'redis', status: 'ok', version: '7.2.4', last_checked_at: '2026-12-23T12:00:00Z' },
                ]
              : undefined,
        },
      });
    }
    if (path === '/channels/health') {
      return route.fulfill({
        json: {
          channels: [
            {
              id: 11,
              inbox_id: 21,
              name: locale === 'ar' ? 'واتساب الدعم' : 'Support WhatsApp',
              channel_kind: 'whatsapp_cloud',
              connection_status: 'disconnected',
              status: 'disconnected',
              enabled: true,
              last_inbound_at: '2026-12-23T09:00:00Z',
              edit_path: '/setup/channels/11/edit',
            },
            {
              id: 12,
              inbox_id: 22,
              name: locale === 'ar' ? 'دردشة الموقع' : 'Main Webchat',
              channel_kind: 'webchat',
              connection_status: 'connected',
              status: 'ok',
              enabled: true,
              last_inbound_at: '2026-12-23T11:55:00Z',
              edit_path: '/setup/channels/12/edit',
            },
          ],
        },
      });
    }
    if (path === '/audit-logs') {
      if (url.searchParams.get('alerts') === 'true') {
        return route.fulfill({ json: { audit_logs: [] } });
      }
      if (errorAudit) {
        return route.fulfill({ status: 500, json: { error: 'internal_error' } });
      }
      if (emptyAudit) {
        return route.fulfill({ json: { audit_logs: [], total: 0, page: 1, per_page: 20, actions: [] } });
      }
      const sampleActions = [
        'member.role_changed',
        'flows.flow.published',
        'workspace.business_info_updated',
        'workspace.capacity_settings_updated',
        'channel.updated',
      ];
      const auditLogs = Array.from({ length: 26 }, (_, idx) => ({
        id: 501 + idx,
        action: sampleActions[idx % sampleActions.length],
        actor_user_id: 10,
        actor_name: locale === 'ar' ? 'نور الأدمن' : 'Nour Admin',
        actor_email: 'admin@demo.local',
        target_type: idx % 2 === 0 ? 'Omni::WorkspaceMembership' : 'flows.flow',
        target_id: String(20 + idx),
        metadata: { name: idx % 2 === 0 ? `Agent ${idx + 1}` : `Flow ${idx + 1}`, from: 'agent', to: 'supervisor' },
        ip_address: '10.0.0.5',
        user_agent: 'Mozilla/5.0',
        created_at: new Date(Date.UTC(2026, 11, 23, 10, 15 - (idx % 15))).toISOString(),
      }));
      return route.fulfill({
        json: {
          audit_logs: auditLogs,
          total: 26,
          page: 1,
          per_page: 20,
          timezone: 'Africa/Cairo',
          actions: sampleActions,
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

for (const locale of ['en', 'ar'] as const) {
  test(`Part B screens (${locale}) — 1536px & 375px with zero horizontal scroll`, async ({ page }) => {
    await seedSession(page, { locale, role: 'admin' });
    await page.setViewportSize({ width: 1536, height: 864 });

    // B1 Business Info
    await page.goto('/app/organization/business-info');
    await expect(page.getByTestId('business-info-view')).toBeVisible();
    await expect(page.getByTestId('next-day-badge-fri')).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `b1-business-info-1536-${locale}`);
    await collapseSidebarForMobile(page);
    await shot(page, `b1-business-info-375-${locale}`);

    // B2 Capacity
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/organization/capacity');
    await expect(page.getByTestId('capacity-settings-view')).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `b2-capacity-1536-${locale}`);
    await collapseSidebarForMobile(page);
    await shot(page, `b2-capacity-375-${locale}`);

    // B3 System Health (Admin)
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/system-health');
    await expect(page.getByTestId('backend-services-card')).toBeVisible();
    await expect(page.getByTestId('channel-health-card')).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `b3-system-health-1536-${locale}`);
    await collapseSidebarForMobile(page);
    await shot(page, `b3-system-health-375-${locale}`);

    // B4 Audit Log
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/organization/audit-log');
    await expect(page.getByTestId('audit-log-view')).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, `b4-audit-log-1536-${locale}`);
    await collapseSidebarForMobile(page);
    await shot(page, `b4-audit-log-375-${locale}`);
  });
}

test('Part B empty, error, and no-permission states', async ({ page }) => {
  await seedSession(page, { locale: 'en', role: 'admin', emptyAudit: true });
  await page.setViewportSize({ width: 1536, height: 864 });
  await page.goto('/app/organization/audit-log');
  await expect(page.getByTestId('audit-empty-state')).toBeVisible();
  await shot(page, 'b4-audit-empty-1536-en');

  await seedSession(page, { locale: 'en', role: 'admin', errorAudit: true });
  await page.goto('/app/organization/audit-log');
  await expect(page.getByTestId('audit-load-error')).toBeVisible();
  await shot(page, 'b4-audit-error-1536-en');

  await seedSession(page, { locale: 'en', role: 'supervisor' });
  await page.goto('/app/supervisor/workgroups/99/hours');
  await expect(page.getByTestId('workgroup-hours-forbidden')).toBeVisible();
  await shot(page, 'b1-workgroup-hours-forbidden-1536-en');
});
