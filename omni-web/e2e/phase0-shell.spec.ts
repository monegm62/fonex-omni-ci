import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-0/raw');

const DEMO_ME_RESPONSE = {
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
      role: 'admin',
      users_count: 8,
      logo_url: null,
      website: 'https://acme.demo.local',
    },
    {
      id: 101,
      name: 'Northstar Retail Demo',
      role: 'admin',
      users_count: 12,
      logo_url: null,
      website: 'https://northstar.demo.local',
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

const DEMO_HEALTH_RESPONSE = {
  status: 'ok',
  service: 'omni-core',
  version: '0.1.0',
  timestamp: '2026-12-14T22:00:00Z',
  dependencies: {
    postgres: { status: 'ok' },
    redis: { status: 'ok' },
    keycloak: { status: 'ok' },
  },
  services: [
    { name: 'omni-core', version: '0.1.0', status: 'ok' },
    { name: 'chatwoot-base', version: '4.20.3-mit', status: 'ok' },
    { name: 'omni-ai', version: '0.1.0', status: 'ok' },
    { name: 'omni-flows', version: '0.1.0', status: 'ok' },
    { name: 'omni-voice', version: '0.1.0', status: 'ok' },
  ],
};

async function seedOidcSession(page: Page, locale: 'en' | 'ar' = 'en') {
  const mePayload = {
    ...DEMO_ME_RESPONSE,
    user: { ...DEMO_ME_RESPONSE.user, preferred_locale: locale },
  };

  await page.addInitScript(
    ({ loc }) => {
      const origin = window.location.origin;
      const authority = `${origin}/auth/realms/fonex-omni`;
      const storageKey = `oidc.user:${authority}:omni-web`;
      const fakeOidcUser = {
        access_token: 'e2e-oidc-access-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: {
          sub: 'e2e-sub-1',
          email: 'admin@demo.local',
          name: 'Admin Demo',
        },
      };
      window.sessionStorage.setItem(storageKey, JSON.stringify(fakeOidcUser));
      window.localStorage.setItem('fonex_omni_locale', loc);
      // Simulate denied notification permission to verify the topbar alert badge [02][38]
      Object.defineProperty(window, 'Notification', {
        configurable: true,
        value: { permission: 'denied' },
      });
    },
    { loc: locale }
  );

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/me')) {
      await route.fulfill({ json: mePayload });
      return;
    }
    if (url.endsWith('/me/preferences')) {
      const body = route.request().postDataJSON() as { preferred_locale: string };
      mePayload.user.preferred_locale = body.preferred_locale as 'en' | 'ar';
      await route.fulfill({ json: { user: mePayload.user } });
      return;
    }
    if (url.includes('/workspaces') && route.request().method() === 'GET') {
      await route.fulfill({ json: { workspaces: DEMO_ME_RESPONSE.workspaces } });
      return;
    }
    if (url.endsWith('/health')) {
      await route.fulfill({ json: DEMO_HEALTH_RESPONSE });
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

test.describe('Phase 0 — Login, App Shell, User Menu, RTL, System Health & Workspaces Hub', () => {
  // [00] is Keycloak's own login page: /auth/login has no form of its own, it sends the browser
  // straight to the authorization endpoint (PKCE) in the UI language.
  for (const locale of ['en', 'ar'] as const) {
    test(`sends /auth/login straight to Keycloak [00] with ui_locales=${locale}`, async ({ page }) => {
      await page.addInitScript((loc) => {
        window.localStorage.setItem('fonex_omni_locale', loc);
      }, locale);
      await page.route('**/auth/realms/fonex-omni/.well-known/openid-configuration', (route) => {
        const issuer = new URL(route.request().url()).href.replace(
          '/.well-known/openid-configuration',
          ''
        );
        return route.fulfill({
          json: {
            issuer,
            authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
            token_endpoint: `${issuer}/protocol/openid-connect/token`,
            end_session_endpoint: `${issuer}/protocol/openid-connect/logout`,
            jwks_uri: `${issuer}/protocol/openid-connect/certs`,
          },
        });
      });
      const authorizationRequests: URL[] = [];
      await page.route('**/auth/realms/fonex-omni/protocol/openid-connect/auth**', (route) => {
        authorizationRequests.push(new URL(route.request().url()));
        return route.fulfill({ contentType: 'text/html', body: '<h1>Keycloak login</h1>' });
      });

      await page.goto('auth/login');
      await expect(page.getByRole('heading', { name: 'Keycloak login' })).toBeVisible();

      expect(authorizationRequests).toHaveLength(1);
      const params = authorizationRequests[0].searchParams;
      expect(params.get('ui_locales')).toBe(locale);
      expect(params.get('response_type')).toBe('code');
      expect(params.get('code_challenge_method')).toBe('S256');
      await expect(page.locator('input[type="password"]')).toHaveCount(0);
    });
  }

  test('renders full App Shell [01], Accordion sidebar, Breadcrumb card, User Menu [38], and Arabic RTL', async ({
    page,
  }) => {
    await seedOidcSession(page, 'en');
    await page.goto('home');

    const sidebar = page.getByTestId('omni-sidebar');
    await expect(sidebar).toBeVisible();
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox?.width).toBeCloseTo(260, 0);

    await expect(page.getByTestId('workspace-name')).toHaveText('Acme Demo');
    await expect(page.getByTestId('notifications-blocked-badge')).toBeVisible();
    await expect(page.getByTestId('home-view')).toBeVisible();
    await expect(page.getByTestId('home-last-24h-card')).toBeVisible();
    await expect(page.getByTestId('home-setup-completion-card')).toBeVisible();
    await expect(page.getByTestId('home-channels-card')).toBeVisible();
    await expect(page.getByTestId('home-current-plan-card')).toBeVisible();
    await expect(page.getByTestId('home-team-members-card')).toBeVisible();
    await maybeCapture(page, '03-home-dashboard-en.png');

    // Open Supervisor Hub accordion & navigate to Reports (Breadcrumb card + plain sub-items check)
    await page.getByTestId('nav-section-supervisor-hub').click();
    await expect(page.getByTestId('nav-accordion-supervisor-hub')).toBeVisible();
    await page.getByTestId('nav-item-reports').click();
    // The Reports hub breadcrumb is exactly "Reports", as in the reference (work order R7 C5).
    await expect(page.getByTestId('omni-breadcrumb-card')).toHaveText(/^\s*Reports\s*$/);
    await expect(page.getByTestId('nav-section-supervisor-hub')).toHaveClass(/bg-white/);
    await maybeCapture(page, '05-shell-breadcrumb-en.png');

    // Close accordion so sidebar matches [01] top-level state for direct sizing comparison
    await page.getByTestId('nav-section-supervisor-hub').click();
    await expect(page.getByTestId('nav-accordion-supervisor-hub')).toHaveCount(0);
    await maybeCapture(page, '01-shell-sidebar-en.png');

    // Open User Menu [38]
    await page.getByTestId('user-menu-trigger').click();
    await expect(page.getByTestId('user-menu-dropdown')).toBeVisible();
    await expect(page.getByTestId('menu-workspaces-hub')).toBeVisible();
    await expect(page.getByTestId('menu-account-settings')).toBeVisible();
    await expect(page.getByTestId('menu-system-health')).toBeVisible();
    await expect(page.getByTestId('menu-logout')).toBeVisible();
    await maybeCapture(page, '38-shell-user-menu-en.png');

    // Switch to Arabic RTL via User Menu
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    const rtlSidebarBox = await sidebar.boundingBox();
    expect((rtlSidebarBox?.x ?? 0)).toBeGreaterThan(1200);
    // Dismiss transient toast for clean visual capture
    const dismissAr = page.locator('[aria-live="polite"] button');
    while ((await dismissAr.count()) > 0) {
      await dismissAr.first().click();
    }
    await maybeCapture(page, '01-shell-ar-rtl.png');

    // Collapse & expand sidebar (waits for 200ms CSS width transition)
    await page.getByTestId('sidebar-collapse-btn').click();
    await expect(sidebar).toHaveCSS('width', '76px');
    await page.getByTestId('sidebar-collapse-btn').click();
    await expect(sidebar).toHaveCSS('width', '260px');

    // Switch back to English and verify System Health [25] & Workspaces Hub [48]
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await page.waitForTimeout(150);
    const dismissEn = page.locator('[aria-live="polite"] button');
    while ((await dismissEn.count()) > 0) {
      await dismissEn.first().click();
    }

    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-system-health').click();
    await expect(page.getByTestId('system-health-view')).toBeVisible();
    await expect(page.getByText('Browser Status Analyzer')).toBeVisible();
    await expect(page.getByTestId('admin-diagnostics-section')).toBeVisible();
    const dismissHealth = page.locator('[aria-live="polite"] button');
    while ((await dismissHealth.count()) > 0) {
      await dismissHealth.first().click();
    }
    await maybeCapture(page, '25-system-health-en.png');

    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-workspaces-hub').click();
    await expect(page.getByTestId('workspaces-hub-view')).toBeVisible();
    await expect(page.getByTestId('omni-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('workspace-card')).toHaveCount(2);
    await maybeCapture(page, '48-workspaces-hub-en.png');
  });
});
