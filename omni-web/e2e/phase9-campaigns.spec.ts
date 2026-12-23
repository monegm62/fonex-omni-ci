import { test, expect, type Page } from '@playwright/test';

/** Phase 9 S4: campaign list and create, against a mocked omni-core. All data is made up. */
const SHOTS = process.env.P9_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const campaign = (id: number, extra: Record<string, unknown>) => ({
  id, name: `Demo campaign ${id}`, channel: { id: 1, name: 'Acme Demo', phone_masked: '+20 10 •••• 0000' },
  status: 'completed', pause_reason: null, created_at: '2026-12-22T09:00:00Z', template_name: 'spring_offer', language: 'en_US',
  counters: { total: 1200, sent: 800, delivered: 700, read: 300, failed: 4, replied: 12, skipped: 6 }, ...extra,
});
const ROWS = [
  campaign(3, { status: 'running' }),
  campaign(2, { status: 'paused', pause_reason: 'account_restricted', restriction: { reason: 'account_restricted', until: null, active: true, confirmable: true } }),
  campaign(1, {}),
  campaign(0, { status: 'scheduled', scheduled_at: '2027-01-05T09:00:00Z' }),
];
const CHANNELS = [
  { id: 1, inbox_id: 1, phone_masked: '+20 10 •••• 0001', name: 'Acme Demo', channel_kind: 'whatsapp_cloud', connection_status: 'connected', enabled: true },
  { id: 2, inbox_id: 2, phone_masked: '+20 10 •••• 0002', name: 'Acme Offers', channel_kind: 'whatsapp_cloud', connection_status: 'connected', enabled: true },
  { id: 3, inbox_id: 3, phone_masked: '+20 10 •••• 0003', name: 'Old line', channel_kind: 'whatsapp_cloud', connection_status: 'disconnected', enabled: true },
];
const BODY = 'Hi {{1}}, our spring offer starts today. Your code is {{2}}.';
const TEMPLATE = {
  name: 'spring_offer', language: 'en_US', category: 'MARKETING', status: 'APPROVED', body_text: BODY, variable_count: 2,
  parameter_format: 'positional', header: { format: 'TEXT', has_variable: false }, body_variables: ['1', '2'],
  buttons: [{ type: 'QUICK_REPLY', url_has_variable: false, text: 'Stop' }],
  components: [{ type: 'HEADER', format: 'TEXT', text: 'Spring offer' }, { type: 'BODY', text: BODY }, { type: 'FOOTER', text: 'Acme Demo' }],
};
const UPLOAD = {
  id: 7, file_name: 'demo-list.csv', columns: ['phone', 'first_name', 'code'], row_count: 120, valid_count: 112,
  skipped: { invalid: 3, duplicate: 2, opted_out: 1, no_consent: 2 },
  first_row: { phone_masked: '+20 10 •••• 0000', values: ['Nadia', 'SPRING10'] },
};

interface Options {
  locale?: 'en' | 'ar';
  rows?: unknown[];
  create?: () => { status: number; body: unknown };
  uploadError?: string;
  channels?: unknown[];
}

async function seed(page: Page, { locale = 'en', rows = ROWS, create, uploadError, channels = CHANNELS }: Options = {}) {
  const sent: Array<{ path: string; body: string }> = [];
  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('fonex_omni_locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token', token_type: 'Bearer', scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-demo', email: 'demo@demo.local', name: 'Demo User' },
      }),
    );
  }, locale);

  await page.route('**/api/omni/v1/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/omni/v1', '');
    const method = request.method();
    if (method !== 'GET') sent.push({ path, body: request.postData() ?? '' });
    if (path === '/me') {
      const workspace = { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: locale, timezone: 'UTC' };
      return route.fulfill({
        json: {
          user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role: 'admin', preferred_locale: locale },
          role: 'admin', permissions: { home: true, setup: true }, active_workspace: workspace,
          workspaces: [{ ...workspace, role: 'admin' }],
          branding: {
            product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296',
            logo_url: null, workspace_logo_url: null, workspace_website: null,
          },
        },
      });
    }
    if (path === '/channels') return route.fulfill({ json: { channels, meta: { total: 3, page: 1, per_page: 50 }, limits: {} } });
    if (path.endsWith('/messaging-limit')) {
      return route.fulfill({ json: { tier: 'TIER_2K', unique_contacts_per_24h: 2000, template_sent_24h: 1940, quality_rating: 'GREEN', checked_at: null } });
    }
    if (path.endsWith('/templates')) return route.fulfill({ json: { templates: [TEMPLATE] } });
    if (path === '/campaigns/audience-uploads') {
      return uploadError
        ? route.fulfill({ status: 422, json: { error: uploadError, message: 'server words' } })
        : route.fulfill({ status: 201, json: UPLOAD });
    }
    if (path === '/campaigns' && method === 'POST') {
      const answer = create?.() ?? {
        status: 201,
        body: campaign(4, {
          status: 'running', counters: { total: 110, sent: 0, delivered: 0, read: 0, failed: 0, replied: 0, skipped: 10 },
          skipped: { invalid: 3, duplicate: 2, opted_out: 3, no_consent: 2 },
        }),
      };
      return route.fulfill({ status: answer.status, json: answer.body as object });
    }
    if (path === '/campaigns') {
      return route.fulfill({ json: { data: rows, pagination: { total: rows.length, limit: 20, page: 1, totalPages: rows.length ? 1 : 0 } } });
    }
    if (path.endsWith('/resume')) return route.fulfill({ json: campaign(2, { status: 'running' }) });
    return route.fulfill({ json: {} });
  });
  return sent;
}

const CSV = { name: 'demo-list.csv', mimeType: 'text/csv', buffer: Buffer.from('phone,first_name,code\n+201200000000,Nadia,SPRING10') };

async function fill(page: Page, names: { name: string; consent: RegExp; source: string; number: RegExp }) {
  await page.getByLabel(names.name, { exact: true }).fill('Spring offer');
  await page.getByRole('radio', { name: names.number }).check();
  await page.getByRole('radio', { name: /spring_offer/ }).check();
  await page.getByRole('checkbox', { name: names.consent }).check();
  await page.getByLabel(names.source, { exact: true }).fill('Shop form');
  await page.getByTestId('campaign-file').setInputFiles(CSV);
  await expect(page.getByText('demo-list.csv')).toBeVisible();
}
const EN = { name: 'Campaign name', consent: /agreed to receive/, source: 'Consent source', number: /Acme Demo/ };

test('list: empty state, then rows with a paused campaign and its serious confirmation', async ({ page }) => {
  await seed(page, { rows: [] });
  await page.goto('setup/campaigns');
  await expect(page.getByText('No campaigns yet')).toBeVisible();
  await shot(page, 'list-empty-en');

  await page.unrouteAll();
  const sent = await seed(page);
  await page.reload();
  await expect(page.getByText('800 of 1,200 sent')).toBeVisible();
  await expect(page.getByText(/^Sends .*2027/)).toBeVisible();
  const help = page.getByRole('button', { name: /Open Meta Business Support/ });
  await help.hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await shot(page, 'list-en');

  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  const confirm = page.getByRole('button', { name: 'Confirm and resume' });
  await expect(confirm).toBeDisabled();
  await shot(page, 'restriction-en');
  await page.getByRole('checkbox').check();
  await confirm.click();
  await expect(page.getByText('Campaign resumed')).toBeVisible();
  expect(sent.at(-1)).toEqual({ path: '/campaigns/2/resume', body: '{"confirm_restriction_lifted":true}' });
});

test('create and send', async ({ page }) => {
  const sent = await seed(page);
  await page.goto('setup/campaigns/new');
  await expect(page.getByRole('radio', { name: /Old line/ })).toBeDisabled();
  await shot(page, 'create-start-en');
  await page.getByRole('button', { name: /Fill in the highlighted fields/ }).hover();
  await expect(page.getByRole('tooltip')).toBeInViewport({ ratio: 1 });
  await shot(page, 'send-hint-en');
  await fill(page, EN);
  await expect(page.getByTestId('campaign-preview')).toContainText('Hi Nadia');
  await shot(page, 'create-filled-en');
  await page.getByText('Left today').scrollIntoViewIfNeeded();
  await shot(page, 'create-health-en');
  await page.getByTestId('campaign-mapping').scrollIntoViewIfNeeded();
  await shot(page, 'create-results-en');
  await page.getByRole('button', { name: 'Send Campaign' }).click();
  await expect(page.getByRole('dialog')).toContainText('People receiving it: up to 112');
  await shot(page, 'confirm-en');
  await page.getByRole('button', { name: 'Send now' }).dblclick();
  await expect(page.getByText('Campaign is running')).toBeVisible();
  await shot(page, 'running-en');
  const creates = sent.filter((s) => s.path === '/campaigns');
  expect(creates).toHaveLength(1);
  expect(JSON.parse(creates[0].body)).toMatchObject({ channel_id: 1, template_name: 'spring_offer', audience_upload_id: 7 });
});

test('failures are told in our words', async ({ page }) => {
  await seed(page, { uploadError: 'not_plain_csv' });
  await page.goto('setup/campaigns/new');
  await page.getByRole('radio', { name: /Acme Demo/ }).check();
  await page.getByTestId('campaign-file').setInputFiles(CSV);
  await expect(page.getByRole('alert')).toContainText("This file isn't a plain-text CSV");
  await shot(page, 'upload-error-en');

  await page.unrouteAll();
  await seed(page, { create: () => ({ status: 422, body: { error: 'unprocessable_entity', code: 'channel_disconnected', message: 'Channel is not connected' } }) });
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await fill(page, EN);
  await page.getByRole('button', { name: 'Send Campaign' }).click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not start your campaign');
  await expect(page.getByRole('alert')).toContainText('The number is disconnected.');
  await shot(page, 'send-error-en');
});

test('Arabic is mirrored, with numbers left to right', async ({ page }) => {
  await seed(page, { locale: 'ar' });
  await page.goto('setup/campaigns');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('columnheader', { name: 'الحملة' })).toBeVisible();
  await shot(page, 'list-ar');
  await page.getByRole('link', { name: 'إنشاء حملة جديدة' }).click();
  await expect(page.getByText('+20 10 •••• 0001')).toHaveAttribute('dir', 'ltr');
  await page.getByRole('button', { name: /أكمل الحقول/ }).hover();
  await expect(page.getByRole('tooltip')).toBeInViewport({ ratio: 1 });
  await shot(page, 'create-start-ar');
  await fill(page, { name: 'اسم الحملة', consent: /وافق هؤلاء/, source: 'مصدر الموافقة', number: /Acme Demo/ });
  await shot(page, 'create-ar');
  await page.getByText('المتبقي اليوم').scrollIntoViewIfNeeded();
  await shot(page, 'create-health-ar');
  await page.getByTestId('campaign-mapping').scrollIntoViewIfNeeded();
  await shot(page, 'create-results-ar');
  await page.getByRole('button', { name: 'إرسال الحملة' }).click();
  await shot(page, 'confirm-ar');
});

const HELD = (confirmable: boolean, until: string | null) => ({ reason: 'account_restricted', until, active: true, confirmable });

test('create on a restricted number: confirmed only when the server takes it', async ({ page }) => {
  await seed(page, { channels: [{ ...CHANNELS[0], restriction: HELD(false, '2027-01-05T09:00:00Z') }] });
  await page.goto('setup/campaigns/new');
  await fill(page, EN);
  await expect(page.getByRole('button', { name: 'Send Campaign' })).toBeDisabled();
  await page.getByText('Meta restricted your account').scrollIntoViewIfNeeded();
  await shot(page, 'restricted-dated-en');

  await page.unrouteAll();
  const sent = await seed(page, { channels: [{ ...CHANNELS[0], restriction: HELD(true, null) }] });
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await fill(page, EN);
  await page.getByRole('button', { name: 'Send Campaign' }).click();
  const now = page.getByRole('button', { name: 'Send now' });
  await expect(now).toBeDisabled();
  await page.getByRole('checkbox', { name: /Meta has lifted/ }).check();
  await shot(page, 'restriction-send-en');
  await now.click();
  await expect(page.getByText('Campaign is running')).toBeVisible();
  expect(JSON.parse(sent.at(-1)!.body)).toMatchObject({ confirm_restriction_lifted: true });
});

test('restriction states in Arabic', async ({ page }) => {
  const names = { name: 'اسم الحملة', consent: /وافق هؤلاء/, source: 'مصدر الموافقة', number: /Acme Demo/ };
  await seed(page, { locale: 'ar', channels: [{ ...CHANNELS[0], restriction: HELD(false, '2027-01-05T09:00:00Z') }] });
  await page.goto('setup/campaigns/new');
  await fill(page, names);
  await expect(page.getByRole('button', { name: 'إرسال الحملة' })).toBeDisabled();
  await page.getByText(/^· حتى/).scrollIntoViewIfNeeded();
  await shot(page, 'restricted-dated-ar');

  await page.unrouteAll();
  await seed(page, { locale: 'ar', channels: [{ ...CHANNELS[0], restriction: HELD(true, null) }] });
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await fill(page, names);
  await page.getByRole('button', { name: 'إرسال الحملة' }).click();
  await page.getByRole('dialog').getByRole('checkbox').check();
  await shot(page, 'restriction-send-ar');
});

test('result and lost answer in Arabic', async ({ page }) => {
  const names = { name: 'اسم الحملة', consent: /وافق هؤلاء/, source: 'مصدر الموافقة', number: /Acme Demo/ };
  await seed(page, { locale: 'ar' });
  await page.goto('setup/campaigns/new');
  await fill(page, names);
  await page.getByRole('button', { name: 'إرسال الحملة' }).click();
  await page.getByRole('button', { name: 'أرسل الآن' }).click();
  await expect(page.getByRole('dialog')).toContainText('110');
  await shot(page, 'result-ar');

  await page.unrouteAll();
  await seed(page, { locale: 'ar', create: () => ({ status: 502, body: {} }) });
  page.on('dialog', (d) => void d.accept());
  await page.reload();
  await fill(page, names);
  await page.getByRole('button', { name: 'إرسال الحملة' }).click();
  await page.getByRole('button', { name: 'أرسل الآن' }).click();
  await expect(page.getByRole('alert')).toContainText('لا نعرف');
  await shot(page, 'unknown-ar');
});
