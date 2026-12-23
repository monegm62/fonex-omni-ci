import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-5/raw');

function buildDemoMe(role: 'admin' | 'supervisor' | 'agent' = 'admin', locale: 'en' | 'ar' = 'en') {
  return {
    user: {
      id: role === 'agent' ? 201 : 1,
      chatwoot_user_id: role === 'agent' ? 201 : 101,
      name: role === 'agent' ? 'Rami Agent' : 'Admin Demo',
      email: role === 'agent' ? 'rami@demo.local' : 'admin@demo.local',
      initials: role === 'agent' ? 'RA' : 'AD',
      role,
      preferred_locale: locale,
      pubsub_token: 'pubsub-demo-ph5',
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
      { id: 100, name: 'Acme Demo', role, users_count: 14, logo_url: null, website: 'https://acme.demo.local' },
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

const DEMO_TICKETS = [
  {
    id: 404,
    ticket_number: 1004,
    display_number: 'TKT-1004',
    subject: 'Courier delivery schedule delay',
    description_html: '<p>Customer requested courier update.</p>',
    ticket_type: 'problem',
    status: 'open',
    priority: 'urgent',
    category: null,
    tags: [],
    custom_attributes: {},
    inbox_id: 1,
    inbox_name: 'Acme Webchat',
    conversation_id: null,
    contact_id: 1,
    contact_name: 'Layla Hassan',
    assignee_id: 1,
    assignee_name: 'Salma Adel',
    workgroup_id: 1,
    workgroup_name: 'Acme Web Support',
    created_by_user_id: 1,
    created_by_name: 'Salma Adel',
    created_by_initials: 'SA',
    due_at: null,
    overdue: false,
    attachments: [],
    created_at: '2026-10-13T16:45:00Z',
    updated_at: '2026-10-13T16:45:00Z',
  },
  {
    id: 403,
    ticket_number: 1003,
    display_number: 'TKT-1003',
    subject: 'طلب متابعة فاتورة إلكترونية',
    description_html: '<p>طلب نسخة من الفاتورة.</p>',
    ticket_type: 'problem',
    status: 'resolved',
    priority: 'high',
    category: null,
    tags: [],
    custom_attributes: {},
    inbox_id: 2,
    inbox_name: 'Acme Support Email',
    conversation_id: null,
    contact_id: 2,
    contact_name: 'Tariq Mansour',
    assignee_id: 2,
    assignee_name: 'Admin Demo',
    workgroup_id: 1,
    workgroup_name: 'Acme Web Support',
    created_by_user_id: 2,
    created_by_name: 'Support Desk',
    created_by_initials: 'SD',
    due_at: null,
    overdue: false,
    attachments: [],
    created_at: '2026-05-05T10:50:00Z',
    updated_at: '2026-05-05T11:20:00Z',
  },
  {
    id: 402,
    ticket_number: 1002,
    display_number: 'TKT-1002',
    subject: 'Invoice reconciliation',
    description_html: '<p>Verify corporate invoice total.</p>',
    ticket_type: 'task',
    status: 'in_progress',
    priority: 'high',
    category: null,
    tags: [],
    custom_attributes: {},
    inbox_id: 2,
    inbox_name: 'Acme Support Email',
    conversation_id: null,
    contact_id: 3,
    contact_name: 'Karim Nabil',
    assignee_id: null,
    assignee_name: null,
    workgroup_id: 2,
    workgroup_name: 'Acme Billing Desk',
    created_by_user_id: 3,
    created_by_name: 'Omar Fathy',
    created_by_initials: 'OF',
    due_at: null,
    overdue: false,
    attachments: [],
    created_at: '2026-08-06T15:34:00Z',
    updated_at: '2026-08-06T15:34:00Z',
  },
];

const DEMO_CONTACTS = [
  {
    id: 1,
    name: 'Layla Hassan',
    initials: 'LH',
    email: 'layla.hassan@example.test',
    phone_number: '+15550101001',
    location: 'Cairo',
    country: 'Egypt',
    gender: 'Female',
    age: 31,
    preferred_language: 'ar',
    tags: ['vip', 'retail'],
    custom_attributes: {},
    last_activity_at: '2026-12-15T14:20:00Z',
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-12-15T14:20:00Z',
  },
  {
    id: 2,
    name: 'Tariq Mansour',
    initials: 'TM',
    email: 'tariq.mansour@example.test',
    phone_number: '+15550101002',
    location: 'Alexandria',
    country: 'Egypt',
    gender: 'Male',
    age: 36,
    preferred_language: 'en',
    tags: ['enterprise'],
    custom_attributes: {},
    last_activity_at: '2026-12-14T09:15:00Z',
    created_at: '2026-09-12T10:00:00Z',
    updated_at: '2026-12-14T09:15:00Z',
  },
  {
    id: 3,
    name: 'Nadia Karim',
    initials: 'NK',
    email: 'nadia.karim@example.test',
    phone_number: '+15550101003',
    location: 'Giza',
    country: 'Egypt',
    gender: 'Female',
    age: 28,
    preferred_language: 'ar',
    tags: ['vip'],
    custom_attributes: {},
    last_activity_at: '2026-12-12T16:40:00Z',
    created_at: '2026-08-22T10:00:00Z',
    updated_at: '2026-12-12T16:40:00Z',
  },
];

const DEMO_FAQS = [
  {
    id: 1,
    language: 'en',
    title: 'Store Hours',
    answer: 'Our support desks are open Sunday through Thursday from 9:00 AM to 6:00 PM local time.',
    category: 'General',
    position: 0,
    active: true,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 2,
    language: 'en',
    title: 'Return Policy',
    answer: 'Unopened items may be returned within 14 days of delivery with your order invoice.',
    category: 'Orders',
    position: 1,
    active: true,
    created_at: '2026-12-02T10:00:00Z',
    updated_at: '2026-12-02T10:00:00Z',
  },
  {
    id: 3,
    language: 'ar',
    title: 'مواعيد الفروع',
    answer: 'تعمل الفروع ومكاتب الخدمة يومياً من الساعة 10 صباحاً حتى 10 مساءً لخدمة العملاء.',
    category: 'عام',
    position: 0,
    active: true,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
  },
  {
    id: 4,
    language: 'ar',
    title: 'مركز الصيانة',
    answer: 'يمكنكم زيارة أقرب مركز صيانة معتمد خلال ساعات العمل من 10 صباحاً حتى 6 مساءً مع فاتورة الشراء.',
    category: 'صيانة',
    position: 1,
    active: true,
    created_at: '2026-12-02T10:00:00Z',
    updated_at: '2026-12-02T10:00:00Z',
  },
  {
    id: 5,
    language: 'ar',
    title: 'تتبع الشحنة',
    answer: 'يمكن متابعة حالة الشحنة باستخدام رقم الطلب المرسل عبر البريد الإلكتروني أو رسائل الدعم.',
    category: 'شحن',
    position: 2,
    active: true,
    created_at: '2026-12-03T10:00:00Z',
    updated_at: '2026-12-03T10:00:00Z',
  },
];

async function mockPhase5Apis(page: Page, role: 'admin' | 'supervisor' | 'agent' = 'admin', locale: 'en' | 'ar' = 'en') {
  const tickets = [...DEMO_TICKETS];
  const contacts = [...DEMO_CONTACTS];
  const faqs = [...DEMO_FAQS];
  const templates: Array<Record<string, unknown>> = [];

  await page.addInitScript(
    ({ loc, r }) => {
      const origin = window.location.origin;
      const authority = `${origin}/auth/realms/fonex-omni`;
      const storageKey = `oidc.user:${authority}:omni-web`;
      const fakeOidcUser = {
        access_token: 'e2e-oidc-access-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: {
          sub: r === 'agent' ? 'e2e-sub-agent-ph5' : 'e2e-sub-admin-ph5',
          email: r === 'agent' ? 'rami@demo.local' : 'admin@demo.local',
          name: r === 'agent' ? 'Rami Agent' : 'Admin Demo',
        },
      };
      window.sessionStorage.setItem(storageKey, JSON.stringify(fakeOidcUser));
      window.localStorage.setItem('fonex_omni_locale', loc);
    },
    { loc: locale, r: role }
  );

  await page.route('**/api/omni/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^.*\/api\/omni\/v1/, '');

    if (path === '/me') {
      return route.fulfill({ json: buildDemoMe(role, locale) });
    }
    if (path === '/agent-state') {
      return route.fulfill({
        json: {
          agent_state: { state: 'ready', since: '2026-12-15T10:00:00Z', not_ready_reason_id: null },
          workgroups: [],
          not_ready_reasons: [],
        },
      });
    }
    if (path === '/agent-state/heartbeat') {
      return route.fulfill({ json: { agent_state: { state: 'ready' }, server_time: new Date().toISOString() } });
    }
    if (path === '/tickets/options') {
      return route.fulfill({
        json: {
          types: ['problem', 'task', 'question', 'inquiry', 'complaint', 'request', 'incident'],
          priorities: ['low', 'medium', 'high', 'urgent'],
          statuses: ['open', 'in_progress', 'pending', 'resolved', 'closed'],
          channels: [
            { inbox_id: 1, name: 'Acme Webchat', channel_kind: 'webchat' },
            { inbox_id: 2, name: 'Acme Support Email', channel_kind: 'email' },
          ],
          workgroups: [
            { id: 1, name: 'Acme Web Support', member_user_ids: [1, 2] },
            { id: 2, name: 'Acme Billing Desk', member_user_ids: [1] },
          ],
          assignees: [
            { id: 1, name: 'Salma Adel', initials: 'SA', workgroup_ids: [1, 2], inbox_ids: [1, 2] },
            { id: 2, name: 'Admin Demo', initials: 'AD', workgroup_ids: [1], inbox_ids: [1, 2] },
          ],
          custom_field_templates: templates.filter((t) => t.entity_type === 'ticket' && t.active),
        },
      });
    }
    if (path === '/tickets/saved-filters') {
      return route.fulfill({
        json: {
          presets: [
            { key: 'my_assigned', filters: { assigned_to_me: true } },
            { key: 'overdue', filters: { overdue: true } },
          ],
          saved_filters: [
            {
              id: 1,
              name: 'Urgent Queue',
              is_shared: true,
              filters: { priority: 'urgent' },
              created_by_user_id: 1,
              can_edit: true,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
        },
      });
    }
    if (path === '/tickets' && req.method() === 'GET') {
      const status = url.searchParams.get('status');
      const filtered = status ? tickets.filter((t) => t.status === status) : tickets;
      return route.fulfill({ json: { tickets: filtered, meta: { total: filtered.length, page: 1, per_page: 25 } } });
    }
    if (path === '/tickets' && req.method() === 'POST') {
      const body = req.postDataJSON() || {};
      const created = {
        ...DEMO_TICKETS[0],
        id: 500 + tickets.length,
        display_number: `TKT-${1005 + tickets.length}`,
        subject: body.subject || 'New Ticket',
        status: body.status || 'open',
      };
      tickets.unshift(created);
      return route.fulfill({ status: 201, json: { ticket: created } });
    }
    if (path === '/contacts' && req.method() === 'GET') {
      return route.fulfill({ json: { contacts, meta: { total: contacts.length, page: 1, per_page: 25 } } });
    }
    if (path.match(/^\/contacts\/\d+$/) && req.method() === 'GET') {
      const c = contacts[0];
      return route.fulfill({
        json: {
          contact: {
            ...c,
            delete_preview: {
              conversations_count: 1,
              messages_count: 4,
              tickets_count: 1,
              is_online: false,
              has_open_conversations: false,
              has_open_tickets: false,
            },
          },
          conversations: [],
          tickets: [tickets[0]],
          notes: [],
        },
      });
    }
    if (path === '/contact-tags' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          tags: [
            { id: 1, name: 'vip', title: 'vip', slug: 'vip', color: '#0C646E', description: 'VIP accounts', contacts_count: 2 },
            { id: 2, name: 'enterprise', title: 'enterprise', slug: 'enterprise', color: '#1AB296', description: '', contacts_count: 1 },
          ],
        },
      });
    }
    if (path === '/faqs' && req.method() === 'GET') {
      const lang = url.searchParams.get('language') || 'en';
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const filtered = faqs.filter((f) => f.language === lang && (!q || f.title.toLowerCase().includes(q)));
      return route.fulfill({
        json: {
          faqs: filtered,
          languages: ['en', 'ar'],
          counts_by_language: { en: 2, ar: 3 },
          meta: { total: filtered.length, page: 1, per_page: 25 },
        },
      });
    }
    if (path === '/custom-field-templates' && req.method() === 'GET') {
      return route.fulfill({ json: { templates } });
    }
    if (path === '/custom-field-templates' && req.method() === 'POST') {
      const body = req.postDataJSON() || {};
      const created = {
        id: templates.length + 1,
        name: body.name,
        description: body.description || '',
        entity_type: body.entity_type || 'contact',
        active: true,
        fields_count: (body.fields || []).length,
        fields: body.fields || [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      templates.push(created);
      return route.fulfill({ status: 201, json: { template: created } });
    }
    return route.fulfill({ json: {} });
  });
}

test.describe('Phase 5 — Ticketing, Contacts, FAQ & Custom Fields (1536x864)', () => {
  test.use({ viewport: { width: 1536, height: 864 } });

  test('renders [08] Ticketing, [40] New Ticket, [09] Contacts, [10] FAQ, and [11] Custom Fields in EN LTR', async ({ page }) => {
    if (CAPTURE) mkdirSync(SHOTS_DIR, { recursive: true });
    await mockPhase5Apis(page, 'admin', 'en');

    await page.goto('service-desk/ticketing');
    await expect(page.getByTestId('tickets-list-view')).toBeVisible();
    await expect(page.getByText('Courier delivery schedule delay')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '08-service-desk-ticketing-en.png') });

    await page.goto('service-desk/ticketing/new');
    await expect(page.getByTestId('ticket-form-view')).toBeVisible();
    await expect(page.getByTestId('ticket-properties-sidebar')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '40-ticket-create-form-en.png') });

    await page.goto('service-desk/contacts');
    await expect(page.getByTestId('contacts-list-view')).toBeVisible();
    await expect(page.getByText('Layla Hassan')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '09-service-desk-contacts-en.png') });

    await page.getByTestId('btn-contact-tags').click();
    await expect(page.getByTestId('contact-tags-modal')).toBeVisible();

    await page.goto('service-desk/faq');
    await expect(page.getByTestId('faq-list-view')).toBeVisible();
    await page.getByTestId('faq-lang-tab-ar').click();
    await expect(page.getByText('مواعيد الفروع')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '10-service-desk-faq-en.png') });

    await page.goto('setup/custom-fields');
    await expect(page.getByTestId('custom-fields-empty')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '11-setup-custom-fields-en.png') });
  });

  test('renders [08] Ticketing, [40] New Ticket, [09] Contacts, [10] FAQ, and [11] Custom Fields in AR RTL', async ({ page }) => {
    if (CAPTURE) mkdirSync(SHOTS_DIR, { recursive: true });
    await mockPhase5Apis(page, 'admin', 'ar');

    await page.goto('service-desk/ticketing');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByTestId('tickets-list-view')).toBeVisible();
    await expect(page.getByText('Courier delivery schedule delay')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '08-service-desk-ticketing-ar-rtl.png') });

    await page.goto('service-desk/ticketing/new');
    await expect(page.getByTestId('ticket-form-view')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '40-ticket-create-form-ar-rtl.png') });

    await page.goto('service-desk/contacts');
    await expect(page.getByTestId('contacts-list-view')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '09-service-desk-contacts-ar-rtl.png') });

    await page.goto('service-desk/faq');
    await expect(page.getByTestId('faq-list-view')).toBeVisible();
    await page.getByTestId('faq-lang-tab-ar').click();
    await expect(page.getByText('مواعيد الفروع')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '10-service-desk-faq-ar-rtl.png') });

    await page.goto('setup/custom-fields');
    await expect(page.getByTestId('custom-fields-empty')).toBeVisible();
    await page.mouse.move(10, 10);
    await page.waitForTimeout(180);
    if (CAPTURE) await page.screenshot({ path: resolve(SHOTS_DIR, '11-setup-custom-fields-ar-rtl.png') });
  });

  test('blocks agent role from /setup/custom-fields', async ({ page }) => {
    await mockPhase5Apis(page, 'agent', 'en');
    await page.goto('setup/custom-fields');
    await expect(page).toHaveURL(/\/access-denied/);
  });

  test('allows Custom Field template creation for admin', async ({ page }) => {
    await mockPhase5Apis(page, 'admin', 'en');
    await page.goto('setup/custom-fields');
    await page.getByTestId('btn-create-cft').click();
    await page.getByTestId('cft-name-input').fill('VIP Contact Fields');
    await page.getByTestId('cft-field-label-0').fill('Membership Tier');
    await page.getByTestId('cft-field-key-0').fill('membership_tier');
    await page.getByTestId('btn-save-cft').click();
    await expect(page.getByText('VIP Contact Fields')).toBeVisible();
  });
});
