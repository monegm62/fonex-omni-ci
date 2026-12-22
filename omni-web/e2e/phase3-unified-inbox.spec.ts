import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-3/raw');

const DEMO_ME = {
  user: {
    id: 1,
    chatwoot_user_id: 101,
    name: 'Admin Demo',
    email: 'admin@demo.local',
    initials: 'AD',
    role: 'admin',
    preferred_locale: 'en',
    pubsub_token: 'e2e-pubsub-token',
  },
  role: 'admin',
  permissions: {
    home: true,
    service_desk: true,
    supervisor_hub: true,
    agentic_ai: true,
    setup: true,
    organization: true,
  },
  active_workspace: {
    id: 100,
    name: 'Acme Demo',
    logo_url: null,
    website: 'https://acme.demo.local',
    default_locale: 'en',
    timezone: 'UTC',
  },
  workspaces: [{ id: 100, name: 'Acme Demo', role: 'admin', users_count: 8, logo_url: null }],
  branding: {
    product_name: 'Fonex Omni',
    primary_color: '#0C646E',
    primary_dark_color: '#0B464B',
    accent_color: '#1AB296',
  },
};

const DEMO_LABELS = [
  { id: 1, title: 'Order Inquiry', slug: 'order-inquiry', color: '#0C646E', position: 1 },
  { id: 2, title: 'VIP Customer', slug: 'vip-customer', color: '#1AB296', position: 2 },
  { id: 3, title: 'Shipping Delay', slug: 'shipping-delay', color: '#FE7312', position: 3 },
  { id: 4, title: 'Billing Support', slug: 'billing-support', color: '#3B82F6', position: 4 },
  { id: 5, title: 'Escalated', slug: 'escalated', color: '#DC3545', position: 5 },
  { id: 6, title: 'Returns', slug: 'returns', color: '#8B5CF6', position: 6 },
  { id: 7, title: 'Technical', slug: 'technical', color: '#0EA5E9', position: 7 },
  { id: 8, title: 'Feedback', slug: 'feedback', color: '#10B981', position: 8 },
  { id: 9, title: 'Enterprise', slug: 'enterprise', color: '#6366F1', position: 9 },
  { id: 10, title: 'Follow-Up', slug: 'follow-up', color: '#F59E0B', position: 10 },
];

const DEMO_CONVERSATIONS = [
  {
    id: 501,
    display_id: 1042,
    status: 'open',
    snoozed_until: null,
    priority: 'high',
    last_activity_at: '2026-12-15T11:58:00Z',
    created_at: '2026-12-15T10:15:00Z',
    unread_count: 2,
    can_reply: true,
    is_bot_handled: false,
    channel: { id: 10, inbox_id: 101, name: 'Acme WhatsApp', kind: 'whatsapp_cloud' },
    workgroup: { id: 1, name: 'Acme VIP Support', priority: 1 },
    assignee: { id: 101, name: 'Admin Demo', initials: 'AD' },
    contact: {
      id: 701,
      name: 'Layla Hassan',
      email: 'layla.hassan@example.test',
      phone_number: '+15550101001',
      initials: 'LH',
      tags: ['vip', 'cairo'],
      gender: 'Female',
      age: 31,
      preferred_language: 'ar',
      country: 'Egypt',
      location: 'Cairo',
      custom_attributes: {},
      metadata: { order_tier: 'Gold', channel_ref: 'WA-Cloud' },
    },
    labels: [
      { id: 1, slug: 'order-inquiry', title: 'Order Inquiry', color: '#0C646E' },
      { id: 2, slug: 'vip-customer', title: 'VIP Customer', color: '#1AB296' },
    ],
    last_message: {
      id: 9002,
      content: 'Can you confirm the courier delivery window for #AC-4012?',
      has_attachment: true,
      message_type: 'incoming',
      created_at: '2026-12-15T11:58:00Z',
    },
    read_only: false,
    investigate_mode: false,
    is_assignee: true,
    requires_join: false,
    can_join: false,
    can_whisper: true,
    can_write: true,
    queue_entry: null,
    social_comments: [],
  },
  {
    id: 502,
    display_id: 1043,
    status: 'open',
    snoozed_until: null,
    priority: 'medium',
    last_activity_at: '2026-12-15T11:40:00Z',
    created_at: '2026-12-15T09:30:00Z',
    unread_count: 0,
    can_reply: true,
    is_bot_handled: false,
    channel: { id: 11, inbox_id: 102, name: 'Acme Webchat', kind: 'webchat' },
    workgroup: { id: 2, name: 'Acme Web Support', priority: 2 },
    assignee: null,
    contact: {
      id: 702,
      name: 'Karim Mansour',
      email: 'karim.mansour@example.test',
      phone_number: '+15550101002',
      initials: 'KM',
      tags: ['retail'],
      gender: 'Male',
      age: 28,
      preferred_language: 'en',
      country: 'Egypt',
      location: 'Alexandria',
      custom_attributes: {},
      metadata: {},
    },
    labels: [{ id: 3, slug: 'shipping-delay', title: 'Shipping Delay', color: '#FE7312' }],
    last_message: {
      id: 9010,
      content: 'Hello, my package tracking has not updated since yesterday.',
      has_attachment: false,
      message_type: 'incoming',
      created_at: '2026-12-15T11:40:00Z',
    },
    read_only: true,
    investigate_mode: false,
    is_assignee: false,
    requires_join: true,
    can_join: true,
    can_whisper: true,
    can_write: false,
    queue_entry: null,
    social_comments: [],
  },
  {
    id: 503,
    display_id: 1044,
    status: 'pending',
    snoozed_until: null,
    priority: 'low',
    last_activity_at: '2026-12-15T11:20:00Z',
    created_at: '2026-12-15T11:10:00Z',
    unread_count: 1,
    can_reply: true,
    is_bot_handled: true,
    channel: { id: 11, inbox_id: 102, name: 'Acme Webchat', kind: 'webchat' },
    workgroup: { id: 2, name: 'Acme Web Support', priority: 2 },
    assignee: null,
    contact: {
      id: 703,
      name: 'Nadia Youssef',
      email: 'nadia.youssef@example.test',
      phone_number: null,
      initials: 'NY',
      tags: [],
      gender: 'Female',
      age: null,
      preferred_language: 'en',
      country: 'UAE',
      location: 'Dubai',
      custom_attributes: {},
      metadata: {},
    },
    labels: [],
    last_message: {
      id: 9020,
      content: 'I would like to speak with a human agent about returns.',
      has_attachment: false,
      message_type: 'incoming',
      created_at: '2026-12-15T11:20:00Z',
    },
    read_only: true,
    investigate_mode: false,
    is_assignee: false,
    requires_join: true,
    can_join: true,
    can_whisper: true,
    can_write: false,
    queue_entry: null,
    social_comments: [],
  },
];

const DEMO_MESSAGES: Record<number, Array<Record<string, unknown>>> = {
  501: [
    {
      id: 9001,
      conversation_id: 501,
      content: 'Hello, I placed order #AC-4012 yesterday and requested express delivery.',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      sender_type: 'Contact',
      sender_id: 701,
      sender_name: 'Layla Hassan',
      sender_initials: 'LH',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T10:16:00Z',
    },
    {
      id: 9002,
      conversation_id: 501,
      content: 'Hello Layla! Welcome to Acme Support. Let me check the dispatch schedule for #AC-4012.',
      message_type: 'outgoing',
      mode: 'message',
      private: false,
      status: 'read',
      sender_type: 'User',
      sender_id: 101,
      sender_name: 'Admin Demo',
      sender_initials: 'AD',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T10:18:00Z',
    },
    {
      id: 9003,
      conversation_id: 501,
      content: 'VIP Gold tier — prioritize courier callback before 2:00 PM.',
      message_type: 'outgoing',
      mode: 'whisper',
      private: true,
      status: 'sent',
      sender_type: 'User',
      sender_id: 102,
      sender_name: 'Supervisor Demo',
      sender_initials: 'SD',
      content_attributes: { omni_kind: 'whisper' },
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T10:19:00Z',
    },
    {
      id: 9004,
      conversation_id: 501,
      content: 'Can you confirm the courier delivery window for #AC-4012?',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      sender_type: 'Contact',
      sender_id: 701,
      sender_name: 'Layla Hassan',
      sender_initials: 'LH',
      content_attributes: {},
      template_params: null,
      attachments: [
        {
          id: 801,
          message_id: 9004,
          file_type: 'file',
          filename: 'order-AC-4012-receipt.pdf',
          content_type: 'application/pdf',
          byte_size: 48200,
          data_url: 'https://acme.demo.local/files/order-AC-4012-receipt.pdf',
          created_at: '2026-12-15T11:58:00Z',
        },
      ],
      created_at: '2026-12-15T11:58:00Z',
    },
  ],
  502: [
    {
      id: 9010,
      conversation_id: 502,
      content: 'Hello, my package tracking has not updated since yesterday.',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      sender_type: 'Contact',
      sender_id: 702,
      sender_name: 'Karim Mansour',
      sender_initials: 'KM',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T11:40:00Z',
    },
  ],
  503: [
    {
      id: 9020,
      conversation_id: 503,
      content: 'I would like to speak with a human agent about returns.',
      message_type: 'incoming',
      mode: 'message',
      private: false,
      status: 'sent',
      sender_type: 'Contact',
      sender_id: 703,
      sender_name: 'Nadia Youssef',
      sender_initials: 'NY',
      content_attributes: {},
      template_params: null,
      attachments: [],
      created_at: '2026-12-15T11:20:00Z',
    },
  ],
};

async function seedInboxSession(page: Page, emptyMode = false) {
  await page.addInitScript(() => {
    const origin = window.location.origin;
    const storageKey = `oidc.user:${origin}/auth/realms/fonex-omni:omni-web`;
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: 'e2e-p3-token',
        token_type: 'Bearer',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'e2e-admin', email: 'admin@demo.local', name: 'Admin Demo' },
      })
    );
  });

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path.endsWith('/me')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DEMO_ME) });
    }
    if (path.endsWith('/me/preferences')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    if (path.endsWith('/agent-state')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          agent_state: { user_id: 101, state: 'ready', not_ready_reason_id: null, not_ready_reason_name: null, since: '2026-12-15T09:00:00Z', duration_sec: 1800 },
          not_ready_reasons: [],
          workgroups: [],
        }),
      });
    }
    if (path.endsWith('/livechat-settings')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          livechat_settings: { show_metadata: true, show_aggregated_sessions: true, show_all_filters: true },
          not_ready_reasons: [],
          labels: DEMO_LABELS,
        }),
      });
    }
    if (path.endsWith('/channels')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          channels: [
            { id: 10, inbox_id: 101, name: 'Acme WhatsApp', channel_kind: 'whatsapp_cloud', tag: 'wa', enabled: true },
            { id: 11, inbox_id: 102, name: 'Acme Webchat', channel_kind: 'webchat', tag: 'web', enabled: true },
            { id: 12, inbox_id: 103, name: 'Acme Support Mail', channel_kind: 'email', tag: 'mail', enabled: true },
          ],
          meta: { total: 3, page: 1, per_page: 100 },
          limits: {},
        }),
      });
    }
    if (path.includes('/channels/') && path.endsWith('/templates')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          templates: [
            {
              name: 'order_shipped',
              language: 'en_US',
              category: 'UTILITY',
              status: 'APPROVED',
              components: [{ type: 'BODY', text: 'Hi {{1}}, your order {{2}} is out for delivery!' }],
              body_text: 'Hi {{1}}, your order {{2}} is out for delivery!',
              variable_count: 2,
            },
          ],
        }),
      });
    }
    if (path.endsWith('/canned-responses')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          canned_responses: [
            { id: 1, short_code: 'greet', content: 'Hello! Thank you for contacting Acme Support.', created_at: '2026-12-15T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' },
            { id: 2, short_code: 'eta', content: 'Your shipment will arrive between 2:00 PM and 4:00 PM today.', created_at: '2026-12-15T00:00:00Z', updated_at: '2026-12-15T00:00:00Z' },
          ],
        }),
      });
    }
    if (path.endsWith('/workgroups')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          workgroups: [
            { id: 1, name: 'Acme VIP Support', priority: 1 },
            { id: 2, name: 'Acme Web Support', priority: 2 },
          ],
        }),
      });
    }
    if (path.endsWith('/workspace-members')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          members: [
            { user_id: 101, name: 'Admin Demo', email: 'admin@demo.local', role: 'admin', initials: 'AD' },
            { user_id: 102, name: 'Supervisor Demo', email: 'supervisor@demo.local', role: 'supervisor', initials: 'SD' },
            { user_id: 103, name: 'Agent Demo', email: 'agent@demo.local', role: 'agent', initials: 'AG' },
          ],
        }),
      });
    }
    if (path.endsWith('/tickets') && method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          tickets: [
            {
              id: 301,
              display_number: 1001,
              subject: 'Confirm same-day courier window for #AC-4012',
              description_html: '<p>VIP delivery follow-up.</p>',
              status: 'open',
              priority: 'high',
              category: 'Shipping',
              tags: ['vip', 'shipping'],
              conversation_id: 501,
              contact_id: 701,
              contact_name: 'Layla Hassan',
              assignee_id: 101,
              assignee_name: 'Admin Demo',
              workgroup_id: 1,
              attachments: [],
              created_at: '2026-12-15T10:30:00Z',
              updated_at: '2026-12-15T10:30:00Z',
            },
            {
              id: 302,
              display_number: 1002,
              subject: 'Invoice VAT copy request',
              description_html: '<p>Requested PDF invoice copy.</p>',
              status: 'resolved',
              priority: 'low',
              category: 'Billing',
              tags: ['billing'],
              conversation_id: 501,
              contact_id: 701,
              contact_name: 'Layla Hassan',
              assignee_id: 101,
              assignee_name: 'Admin Demo',
              workgroup_id: 1,
              attachments: [],
              created_at: '2026-12-12T14:20:00Z',
              updated_at: '2026-12-12T16:00:00Z',
            },
          ],
          meta: { total: 2, page: 1, per_page: 25 },
        }),
      });
    }
    if (path.endsWith('/tickets') && method === 'POST') {
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ticket: {
            id: 303,
            display_number: 1003,
            subject: 'Created from Inbox',
            description_html: '<p>Done</p>',
            status: 'open',
            priority: 'medium',
            category: 'General',
            tags: [],
            conversation_id: 501,
            contact_id: 701,
            contact_name: 'Layla Hassan',
            assignee_id: 101,
            assignee_name: 'Admin Demo',
            workgroup_id: 1,
            attachments: [],
            created_at: '2026-12-15T12:15:00Z',
            updated_at: '2026-12-15T12:15:00Z',
          },
        }),
      });
    }
    if (path.endsWith('/inbox/conversations')) {
      const modeParam = url.searchParams.get('mode');
      let list = emptyMode ? [] : DEMO_CONVERSATIONS;
      if (modeParam === 'ai_desktop') {
        list = list.filter((c) => c.is_bot_handled);
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          conversations: list,
          meta: {
            total: list.length,
            page: 1,
            per_page: 25,
            scope: modeParam === 'ai_desktop' ? 'with_bot' : 'my_assigned',
            scope_counts: {
              all: list.length,
              my_assigned: emptyMode ? 0 : 1,
              all_assigned: emptyMode ? 0 : 1,
              my_snoozed: 0,
              all_snoozed: 0,
              unassigned: emptyMode ? 0 : 1,
              my_resolved: 0,
              all_resolved: 0,
              with_bot: emptyMode ? 0 : 1,
            },
            history_cutoff_at: null,
            show_all_filters: true,
            show_metadata: true,
            show_aggregated_sessions: true,
            filtered_by_assigned: false,
          },
        }),
      });
    }
    const detailMatch = path.match(/\/inbox\/conversations\/(\d+)$/);
    if (detailMatch && method === 'GET') {
      const id = Number(detailMatch[1]);
      const base = DEMO_CONVERSATIONS.find((c) => c.id === id) || DEMO_CONVERSATIONS[0];
      const isInv = url.searchParams.get('mode') === 'investigate';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          conversation: isInv
            ? { ...base, read_only: true, investigate_mode: true, requires_join: false, can_write: false, can_whisper: false, can_join: false }
            : base,
          messages: DEMO_MESSAGES[id] || DEMO_MESSAGES[501],
          events: [
            {
              id: 11,
              event_type: 'manual_joined',
              summary: 'Admin Demo joined the conversation',
              actor_user_id: 101,
              actor_name: 'Admin Demo',
              metadata: {},
              occurred_at: '2026-12-15T10:17:00Z',
            },
          ],
        }),
      });
    }
    if (path.endsWith('/sessions')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sessions: [
            { conversation_id: 501, display_id: 1042, status: 'open', workgroup_name: 'Acme VIP Support', labels: [], started_at: '2026-12-15T10:15:00Z', ended_at: null, messages_count: 4 },
            { conversation_id: 488, display_id: 1019, status: 'resolved', workgroup_name: 'Acme Web Support', labels: [], started_at: '2026-12-10T09:00:00Z', ended_at: '2026-12-10T09:35:00Z', messages_count: 9 },
          ],
        }),
      });
    }
    if (path.endsWith('/attachments')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          attachments: [
            { id: 801, message_id: 9004, file_type: 'file', filename: 'order-AC-4012-receipt.pdf', content_type: 'application/pdf', byte_size: 48200, data_url: 'https://acme.demo.local/files/order-AC-4012-receipt.pdf', created_at: '2026-12-15T11:58:00Z' },
            { id: 802, message_id: 9004, file_type: 'image', filename: 'package-label-photo.png', content_type: 'image/png', byte_size: 215400, data_url: 'https://acme.demo.local/files/package-label-photo.png', created_at: '2026-12-15T11:50:00Z' },
          ],
        }),
      });
    }
    if (path.endsWith('/mark-read')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agent_last_seen_at: '2026-12-15T12:00:00Z' }) });
    }
    if (path.endsWith('/messages') && method === 'POST') {
      const payload = route.request().postDataJSON() as { mode: string; content: string };
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          message: {
            id: 9999,
            conversation_id: 501,
            content: payload.content,
            message_type: 'outgoing',
            mode: payload.mode,
            private: payload.mode !== 'message',
            status: 'sent',
            sender_type: 'User',
            sender_id: 101,
            sender_name: 'Admin Demo',
            sender_initials: 'AD',
            content_attributes: payload.mode !== 'message' ? { omni_kind: payload.mode } : {},
            template_params: null,
            attachments: [],
            created_at: '2026-12-15T12:05:00Z',
          },
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });
}

test.describe('Phase 3 — Unified Inbox [04], [52]-[58], Ticket [40], Investigate & AR RTL', () => {
  test.use({ viewport: { width: 1536, height: 864 } });

  test('renders Unified Inbox empty state [04] in EN and AR RTL', async ({ page }) => {
    if (CAPTURE) mkdirSync(SHOTS_DIR, { recursive: true });
    await seedInboxSession(page, true);
    await page.goto('/app/service-desk/inbox');
    await expect(page.getByTestId('inbox-list-empty')).toBeVisible();
    await expect(page.getByTestId('inbox-center-empty')).toBeVisible();
    await expect(page.getByTestId('inbox-list-footer')).toBeVisible();
    await expect(page.getByTestId('label-filter-others')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '04-service-desk-unified-inbox-en.png') });
    }

    // Switch to Arabic RTL
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '04-service-desk-unified-inbox-ar-rtl.png') });
    }
  });

  test('renders full 3-pane Unified Inbox [52]-[58], Ticket [40], Investigate & AR RTL', async ({ page }) => {
    if (CAPTURE) mkdirSync(SHOTS_DIR, { recursive: true });
    await seedInboxSession(page, false);
    await page.goto('/app/service-desk/inbox');

    await expect(page.getByTestId('inbox-conversation-header')).toBeVisible();
    await expect(page.getByTestId('inbox-message-timeline')).toContainText('Layla Hassan');
    await expect(page.getByTestId('inbox-customer360-panel')).toBeVisible();
    await expect(page.getByTestId('inbox-list-footer')).toBeVisible();
    await expect(page.getByTestId('composer-inline-labels')).toBeVisible();
    await expect(page.getByTestId('profile-readonly-view')).toBeVisible();
    await expect(page.getByTestId('btn-edit-contact')).toBeVisible();

    // [52] Active 3-pane conversation view (EN)
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '52-inbox-conversation-view-en.png') });
    }

    // [53] More actions menu + Whisper composer tab
    await page.getByTestId('composer-tab-whisper').click();
    await page.getByTestId('btn-conv-more').click();
    await expect(page.getByTestId('conv-more-menu')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '53-inbox-more-actions-menu-en.png') });
    }
    await page.getByTestId('btn-conv-more').click();
    await page.getByTestId('composer-tab-message').click();

    // [54] Resolve split dropdown (Resolve & Create Ticket)
    await page.getByTestId('btn-resolve-dropdown').click();
    await expect(page.getByTestId('resolve-dropdown-menu')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '54-inbox-resolve-dropdown-en.png') });
    }

    // [40] Open Resolve & Create Ticket modal
    await page.getByTestId('btn-resolve-and-ticket').click();
    await expect(page.getByTestId('create-ticket-modal')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '40-ticket-create-form-en.png') });
    }
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="create-ticket-modal"] button').first().click();

    // [55] Customer 360 Sessions tab
    await page.getByTestId('tab-360-sessions').click();
    await expect(page.getByTestId('panel-360-sessions')).toContainText('#1042');
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '55-inbox-panel-sessions-en.png') });
    }

    // [56] Customer 360 Attachments tab
    await page.getByTestId('tab-360-attachments').click();
    await expect(page.getByTestId('panel-360-attachments')).toContainText('order-AC-4012-receipt.pdf');
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '56-inbox-panel-attachments-en.png') });
    }

    // [57] Customer 360 Tickets tab
    await page.getByTestId('tab-360-tickets').click();
    await expect(page.getByTestId('ticket-card-1001')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '57-inbox-panel-tickets-en.png') });
    }

    // [58] Customer 360 collapsed rail
    await page.getByTestId('btn-collapse-360').click();
    await expect(page.getByTestId('btn-expand-360')).toBeVisible();
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '58-inbox-customer360-collapsed-en.png') });
    }
    await page.getByTestId('btn-expand-360').click();
    await page.getByTestId('tab-360-profile').click();

    // Send a live message in the thread & verify Customer 360 profile edit toggle
    await page.getByTestId('btn-edit-contact').click();
    await expect(page.getByTestId('profile-edit-form')).toBeVisible();
    await page.getByTestId('btn-cancel-edit-contact').click();
    await expect(page.getByTestId('profile-readonly-view')).toBeVisible();

    await page.getByTestId('composer-textarea').fill('Confirmed — courier arrives between 2 PM and 4 PM.');
    await page.getByTestId('composer-send-btn').click();
    await expect(page.getByTestId('inbox-message-timeline')).toContainText('Confirmed — courier arrives');

    // Investigate mode (separate route, read-only, 🟠 4)
    await page.goto('/app/service-desk/inbox/investigate');
    await expect(page.getByTestId('investigate-mode-banner')).toBeVisible();
    await expect(page.getByTestId('composer-investigate-lock')).toBeVisible();

    // AI Agent Desktop mode (separate route, With Bot, 🟠 4)
    await page.goto('/app/service-desk/inbox/ai-desktop');
    await expect(page.getByTestId('ai-desktop-mode-banner')).toBeVisible();
    await expect(page.getByTestId('conversation-item-503')).toBeVisible();

    // Switch back to Live Inbox & Arabic RTL [52]
    await page.goto('/app/service-desk/inbox');
    await expect(page.getByTestId('conversation-item-501')).toBeVisible();
    await page.getByTestId('conversation-item-501').click();
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    if (CAPTURE) {
      await page.screenshot({ path: resolve(SHOTS_DIR, '52-inbox-conversation-view-ar-rtl.png') });
    }
  });
});
