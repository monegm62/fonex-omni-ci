import { test, expect, type Page } from '@playwright/test';

/** Phase 8 S2: one spec per Automation Studio screen, against mocked omni-core and omni-flows APIs. */
const NOW = '2026-12-22T09:00:00Z';
const list = (items: unknown[]) => ({ items, total: items.length, page: 1, per_page: 20 });
const FLOW = {
  id: 11,
  category_id: 1,
  name: 'Welcome Flow',
  type: 'web_chat',
  version_label: '1.0',
  active: false,
  created_at: NOW,
  draft_revision: 1,
  draft_configurations: {},
  draft_configuration_schema: [{ key: 'prices', type: 'table', columns: [{ name: 'Plan', key: 'plan', type: 'text' }] }],
  draft_translations: {},
};

const IMPORT_FILE = {
  format: 'fonex-flow',
  format_version: 1,
  flow: { name: 'Imported', type: 'web_chat', category: 'Support', draft: { steps: [], edges: [] } },
};

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

async function seed(page: Page, role: 'admin' | 'supervisor' = 'admin', locale: 'en' | 'ar' = 'en'): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('omni.locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-demo', email: 'demo@demo.local', name: 'Demo User' },
      }),
    );
  }, locale);

  await page.route('**/api/omni/v1/**', (route) => {
    if (!route.request().url().includes('/me')) return route.fulfill({ json: {} });
    const workspace = { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: locale, timezone: 'UTC' };
    return route.fulfill({
      json: {
        user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role, preferred_locale: locale },
        role,
        permissions: { home: true, setup: true },
        active_workspace: workspace,
        workspaces: [{ ...workspace, role }],
        branding: {
          product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296',
          logo_url: null, workspace_logo_url: null, workspace_website: null,
        },
      },
    });
  });

  // Only the service path: the page URL /setup/automation/flows must not match.
  await page.route('**/flows/v1/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/flows/v1', '');
    const method = request.method();
    if (method !== 'GET') sent.push({ method, path, body: request.postDataJSON() as unknown });
    if (path === '/categories') return route.fulfill({ json: list([{ id: 1, name: 'Support', flow_count: 1 }]) });
    if (path === '/flows') return route.fulfill({ json: method === 'POST' ? { ...FLOW, id: 11 } : list([FLOW]) });
    if (path === '/flows/11/triggers') return route.fulfill({ json: { items: [], draft_revision: 1 } });
    if (path === '/flows/11') return route.fulfill({ json: FLOW });
    if (path === '/flows/11/tables/prices/rows') {
      return route.fulfill({ json: method === 'GET' ? list([{ id: 7, data: { plan: 'Basic' } }]) : { id: 8, data: {} } });
    }
    if (path === '/settings') {
      return route.fulfill({
        json:
          method === 'PUT'
            ? (request.postDataJSON() as object)
            : { intent_confidence_threshold: 40, handover_timeout_sec: 120, language_detection: true },
      });
    }
    if (path === '/api-keys') {
      return method === 'POST'
        ? route.fulfill({ status: 201, json: { id: 3, key: 'fxk_demo_secret', key_prefix: 'fxk_demo', created_at: NOW } })
        : route.fulfill({ json: { items: [], total: 0 } });
    }
    return route.fulfill({ json: {} });
  });
  return sent;
}

test.describe('Phase 8 Automation Studio', () => {
  test('Studio Center: folders, header, create a flow, import a flow', async ({ page }) => {
    const sent = await seed(page);
    await page.goto('setup/automation');
    await expect(page.getByRole('heading', { name: 'Automation Studio Center' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Support/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Profile Settings' })).toBeVisible();

    await page.getByRole('button', { name: 'Create New' }).click();
    await page.getByRole('menuitem', { name: 'Import Flow' }).click();
    await page.getByLabel('Browse').setInputFiles({ name: 'flow.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(IMPORT_FILE)) });
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByText('Flow imported successfully')).toBeVisible();

    await page.getByRole('button', { name: 'Create New' }).click();
    await page.getByRole('menuitem', { name: 'New Flow' }).click();
    await page.getByRole('button', { name: 'WhatsApp' }).click();
    await page.getByLabel('Type Flow Name').fill('Order Flow');
    await page.getByRole('dialog').getByLabel('Select Category').selectOption('1');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Welcome Flow' })).toBeVisible();
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(['POST /flows/import', 'POST /flows']);
  });

  test('All Flows: filters, table, supervisor sees no admin actions', async ({ page }) => {
    await seed(page, 'supervisor');
    await page.goto('setup/automation/flows');
    await expect(page.getByRole('button', { name: 'Welcome Flow', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apply' })).toBeVisible();
    await expect(page.getByRole('switch')).toHaveCount(0);
    await page.getByRole('button', { name: 'More actions Welcome Flow' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Flow Details', 'Go to Canvas']);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  for (const locale of ['en', 'ar'] as const) {
    test(`${locale}: a row menu is never cut off by its table`, async ({ page }) => {
      await seed(page, 'admin', locale);
      await page.goto('setup/automation/flows');
      const trigger = page.locator('tbody [aria-haspopup="menu"]');
      await expect(trigger).toHaveCount(1);
      // The menu does not follow its button, so a font that arrives while it is open would move them apart.
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const menu = page.getByRole('menu');
      /** Every item is what a pointer would hit, where it is: nothing was scrolled to reach it. */
      const allHit = () =>
        menu.getByRole('menuitem').evaluateAll((items) =>
          items.every((item) => {
            const box = item.getBoundingClientRect();
            return item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          }),
        );
      const scroller = page.locator('div.overflow-x-auto', { has: page.locator('table') });
      const overflow = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight);

      await trigger.click();
      await expect(menu).toBeVisible();
      expect(await allHit()).toBe(true);
      expect(await overflow()).toBeLessThanOrEqual(0);
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${locale}-row-menu.png` });
      // Lined up with its button's end, on either side of the page.
      // Polled: once in CI the page moved between the two measurements.
      await expect(async () => {
        const [t, m] = [(await trigger.boundingBox())!, (await menu.boundingBox())!];
        expect(Math.abs(locale === 'ar' ? m.x - t.x : m.x + m.width - (t.x + t.width))).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 3000 });
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();

      // The keyboard reaches the last item.
      await page.keyboard.press('Enter');
      await page.keyboard.press('End');
      await expect(menu.getByRole('menuitem').last()).toBeFocused();
      await page.keyboard.press('Escape');

      // At the bottom of a short window it opens upwards.
      const rowBottom = (await trigger.boundingBox())!.y + 60;
      await page.setViewportSize({ width: 1536, height: Math.round(rowBottom) });
      await trigger.click();
      expect(await allHit()).toBe(true);
      const last = menu.getByRole('menuitem').last();
      await last.click();
      await expect(menu).toBeHidden();

      // Resizing the window closes an open menu, without an error.
      await page.keyboard.press('Escape');
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1536, height: 864 });
      await trigger.click();
      await expect(menu).toBeVisible();
      await page.setViewportSize({ width: 1400, height: 864 });
      await expect(menu).toBeHidden();
      expect(errors).toEqual([]);
    });
  }

  test('Flow Details: a trigger is added and saved', async ({ page }) => {
    const sent = await seed(page);
    await page.goto('setup/automation/flows/11');
    await page.getByRole('tab', { name: 'Triggers' }).click();
    await page.getByRole('button', { name: 'Create New Triggers' }).click();
    await page.getByLabel('Select Trigger').selectOption('NEW_MESSAGE');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Triggers saved successfully')).toBeVisible();
    expect(sent).toEqual([
      {
        method: 'PUT',
        path: '/flows/11/triggers',
        body: { triggers: [{ trigger_key: 'NEW_MESSAGE', trigger_value: '', priority: 1 }], draft_revision: 1 },
      },
    ]);
  });

  test('Table Data: a supervisor adds an entry', async ({ page }) => {
    const sent = await seed(page, 'supervisor');
    await page.goto('setup/automation/flows/11/tables/prices');
    await expect(page.getByRole('cell', { name: 'Basic', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add New Entry' }).click();
    await page.getByLabel('Plan').fill('Pro');
    await page.getByRole('button', { name: 'Save Entry' }).click();
    await expect(page.getByText('Entry added successfully!')).toBeVisible();
    expect(sent[0]).toEqual({ method: 'POST', path: '/flows/11/tables/prices/rows', body: { data: { plan: 'Pro' }, starts_at: null, ends_at: null } });
  });

  test('Profile Settings: four tabs, routing save, key shown once', async ({ page }) => {
    const sent = await seed(page);
    await page.goto('setup/automation/profile-settings');
    await expect(page.getByRole('tab')).toHaveText(['AI', 'Routing', 'Language Detection', 'Webhook API Key']);
    await page.getByRole('tab', { name: 'Routing' }).click();
    await page.getByLabel('Minutes').fill('5');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Settings saved successfully')).toBeVisible();
    expect(sent[0].body).toEqual({ intent_confidence_threshold: 40, handover_timeout_sec: 300, language_detection: true });
    await page.getByRole('tab', { name: 'Webhook API Key' }).click();
    await expect(page.getByText('No API Keys available')).toBeVisible();
    await page.getByRole('button', { name: 'Generate API Key' }).click();
    await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue('fxk_demo_secret');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Arabic: the studio is right-to-left', async ({ page }) => {
    await seed(page, 'admin', 'ar');
    await page.goto('setup/automation');
    await expect(page.getByRole('heading', { name: 'مركز استوديو الأتمتة' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  });
});
