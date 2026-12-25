import { expect, test, type Page } from '@playwright/test';

/** Phase 11 quality (Q1, Q2, Q3): EN/AR, RTL, 1536 px & 375 px overflow checks, mocked APIs. */
const SHOTS = process.env.Q11_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function noHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - doc.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

interface SeedOptions {
  locale?: 'en' | 'ar';
  webSearchEnabled?: boolean;
  sentimentEnabled?: boolean;
  assistEnabled?: boolean;
  webSearchSupported?: boolean;
}

async function seed(
  page: Page,
  {
    locale = 'en',
    webSearchEnabled = true,
    sentimentEnabled = true,
    assistEnabled = true,
    webSearchSupported = true,
  }: SeedOptions = {}
) {
  const settingsState = {
    agent_disconnect_timeout_sec: 0,
    livechat_history_duration_min: 1440,
    show_metadata: false,
    show_aggregated_sessions: false,
    show_all_filters: true,
    filter_by_assigned_workgroup: false,
    default_handover_timeout_sec: 60,
    agent_assist_enabled: assistEnabled,
    voice_note_transcription_enabled: false,
    mask_personal_data_enabled: true,
    mask_card_numbers_enabled: true,
    web_search_enabled: webSearchEnabled,
    web_search_allowed_domains: ['docs.example.com'],
    customer_sentiment_enabled: sentimentEnabled,
  };

  await page.addInitScript((lang) => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('fonex_omni_locale', lang);
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-demo', email: 'demo@demo.test', name: 'Demo Admin' },
      })
    );
  }, locale);

  await page.route('**/api/omni/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/omni/v1', '');
    const method = route.request().method();

    if (path === '/me') {
      const workspace = {
        id: 1,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: locale,
        timezone: 'UTC',
      };
      return route.fulfill({
        json: {
          user: {
            id: 1,
            chatwoot_user_id: 1,
            name: 'Demo Admin',
            email: 'demo@demo.test',
            initials: 'DA',
            role: 'admin',
            preferred_locale: locale,
          },
          role: 'admin',
          permissions: { home: true, setup: true },
          active_workspace: workspace,
          workspaces: [{ ...workspace, role: 'admin' }],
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

    if (path === '/livechat-settings') {
      if (method === 'PATCH') {
        const patch = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
        Object.assign(settingsState, patch);
      }
      return route.fulfill({
        json: { livechat_settings: settingsState, not_ready_reasons: [], labels: [] },
      });
    }

    if (path === '/inbox/conversations' && method === 'GET') {
      const conv = {
        id: 501,
        display_id: 10501,
        status: 'open',
        snoozed_until: null,
        priority: null,
        last_activity_at: '2026-12-23T12:00:00Z',
        created_at: '2026-12-23T11:30:00Z',
        unread_count: 1,
        can_reply: true,
        is_bot_handled: false,
        channel: { id: 1, inbox_id: 10, name: 'Support Chat', kind: 'webchat' },
        workgroup: { id: 1, name: 'Support', priority: 1 },
        assignee: { id: 1, name: 'Demo Admin', initials: 'DA' },
        contact: {
          id: 90,
          name: locale === 'ar' ? 'عميل تجريبي' : 'Demo Customer',
          email: 'customer@demo.test',
          phone_number: '+201200000000',
          initials: 'DC',
        },
        labels: [],
        last_message: {
          id: 700,
          content:
            locale === 'ar'
              ? 'الطلب اتأخر جدا ومفيش حد بيرد عليا'
              : 'My order is very late and nobody replied to me.',
          has_attachment: false,
          message_type: 'incoming',
          created_at: '2026-12-23T12:00:00Z',
        },
        sentiment: {
          value: 'negative',
          source: 'ai',
          ai_sentiment: 'negative',
          human_sentiment: null,
          message_id: 700,
          evidence_message_ids: [700],
          evidence: [
            {
              id: 700,
              content:
                locale === 'ar'
                  ? 'الطلب اتأخر جدا ومفيش حد بيرد عليا'
                  : 'My order is very late and nobody replied to me.',
            },
          ],
        },
      };
      return route.fulfill({
        json: {
          conversations: [conv],
          meta: {
            total: 1,
            page: 1,
            per_page: 25,
            scope: 'my_assigned',
            scope_counts: {
              my_assigned: 1,
              all_assigned: 1,
              my_snoozed: 0,
              all_snoozed: 0,
              unassigned: 0,
              my_resolved: 0,
              all_resolved: 0,
              with_bot: 0,
              all: 1,
            },
            history_cutoff_at: null,
            show_all_filters: true,
            show_metadata: false,
            show_aggregated_sessions: false,
          },
        },
      });
    }

    if (path === '/inbox/conversations/501' && method === 'GET') {
      return route.fulfill({
        json: {
          conversation: {
            id: 501,
            display_id: 10501,
            status: 'open',
            snoozed_until: null,
            priority: null,
            last_activity_at: '2026-12-23T12:00:00Z',
            created_at: '2026-12-23T11:30:00Z',
            unread_count: 0,
            can_reply: true,
            is_bot_handled: false,
            channel: { id: 1, inbox_id: 10, name: 'Support Chat', kind: 'webchat' },
            workgroup: { id: 1, name: 'Support', priority: 1 },
            assignee: { id: 1, name: 'Demo Admin', initials: 'DA' },
            contact: {
              id: 90,
              name: locale === 'ar' ? 'عميل تجريبي' : 'Demo Customer',
              email: 'customer@demo.test',
              phone_number: '+201200000000',
              initials: 'DC',
              additional_attributes: {},
              custom_attributes: {},
              tags: [],
              notes: [],
            },
            labels: [],
            last_message: null,
            read_only: false,
            is_assignee: true,
            requires_join: false,
            can_join: false,
            can_whisper: true,
            can_note: true,
            can_write: true,
            queue_entry: null,
            social_comments: [],
            sentiment: {
              value: 'negative',
              source: 'ai',
              ai_sentiment: 'negative',
              human_sentiment: null,
              message_id: 700,
              evidence_message_ids: [700],
              evidence: [
                {
                  id: 700,
                  content:
                    locale === 'ar'
                      ? 'الطلب اتأخر جدا ومفيش حد بيرد عليا'
                      : 'My order is very late and nobody replied to me.',
                },
              ],
            },
          },
          messages: [
            {
              id: 700,
              conversation_id: 501,
              content:
                locale === 'ar'
                  ? 'ما أقصى قدرة شحن لمنفذ USB-C PD 3.1؟'
                  : 'What is the maximum power of USB-C PD 3.1?',
              message_type: 'incoming',
              mode: 'message',
              private: false,
              status: 'sent',
              external_error: null,
              sender_type: 'Contact',
              sender_id: 90,
              sender_name: locale === 'ar' ? 'عميل تجريبي' : 'Demo Customer',
              sender_initials: 'DC',
              content_attributes: {},
              attachments: [],
              created_at: '2026-12-23T12:00:00Z',
            },
          ],
          events: [],
        },
      });
    }

    if (path === '/inbox/conversations/501/sentiment' && method === 'PUT') {
      const body = JSON.parse(route.request().postData() || '{}') as { sentiment: string };
      return route.fulfill({
        json: {
          sentiment: {
            value: body.sentiment,
            source: 'human',
            ai_sentiment: 'negative',
            human_sentiment: body.sentiment,
            message_id: 700,
            evidence_message_ids: [700],
            evidence: [{ id: 700, content: 'My order is very late and nobody replied to me.' }],
          },
        },
      });
    }

    if (path === '/channels') return route.fulfill({ json: { channels: [], meta: { total: 0 } } });
    if (path === '/workgroups') return route.fulfill({ json: { workgroups: [] } });
    if (path === '/canned-responses') return route.fulfill({ json: { canned_responses: [] } });
    if (path === '/workspace-members') return route.fulfill({ json: { members: [] } });
    if (path === '/agent-state') {
      return route.fulfill({
        json: { agent_state: { status: 'ready', reason_id: null, since: '2026-12-23T10:00:00Z' } },
      });
    }
    if (path === '/livechat-settings/labels' || path.includes('mark-read')) {
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });

  await page.route('**/ai/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/ai/v1', '');
    if (path === '/assist/status') return route.fulfill({ json: { enabled: assistEnabled } });
    if (path === '/assist/web-search/status') {
      return route.fulfill({
        json: {
          enabled: assistEnabled && webSearchEnabled,
          supported: webSearchSupported,
          allowed_domains_count: 1,
        },
      });
    }
    if (path === '/assist/conversations/501/auto') {
      return route.fulfill({ json: { enabled: false } });
    }
    if (path === '/assist/suggest') {
      return route.fulfill({
        json: { status: 'skipped', reason: 'no_kb_source' },
      });
    }
    if (path === '/assist/web-search/prepare') {
      return route.fulfill({
        json: {
          status: 'ready',
          query: locale === 'ar' ? 'قدرة شحن USB-C PD 3.1' : 'USB-C PD 3.1 maximum wattage',
        },
      });
    }
    if (path === '/assist/web-search') {
      return route.fulfill({
        json: {
          status: 'ready',
          result: {
            id: 1,
            query: 'USB-C PD 3.1 maximum wattage',
            answer:
              locale === 'ar'
                ? 'يدعم معيار USB-C PD 3.1 قدرة شحن تصل إلى 240 واط، وتُباع الكابلات عادة بسعر 25 دولارًا.'
                : 'USB-C PD 3.1 supports up to 240W Extended Power Range. Reference cables often retail around $25.',
            sources: [
              {
                url: 'https://docs.example.com/usb-c-pd-3-1',
                title: 'USB-C PD 3.1 Specification',
                domain: 'docs.example.com',
              },
            ],
            contains_price: true,
            created_at: '2026-12-23T12:01:00Z',
          },
        },
      });
    }
    if (path === '/kb/sources') {
      return route.fulfill({ json: { sources: [] } });
    }
    if (path === '/admin/llm-settings') {
      return route.fulfill({
        json: {
          chat_provider: 'anthropic',
          chat_model: 'claude-sonnet-5',
          chat_base_url: null,
          chat_api_key: { configured: true, last4: '1234' },
          embedding_provider: null,
          embedding_model: null,
          embedding_base_url: null,
          embedding_api_key: { configured: false, last4: null },
          per_conversation_cost_cap_cents: 50,
          monthly_cost_cap_cents: 5000,
        },
      });
    }
    if (path === '/admin/transcription-settings') {
      return route.fulfill({
        json: {
          engine: 'midad',
          cloud_model: 'gpt-4o-transcribe',
          cloud_api_key: { configured: false, last4: null },
          max_note_seconds: 300,
          monthly_cloud_minutes_cap: 300,
          cloud_minutes_this_month: 0,
          local_engine_installed: true,
          midad_engine_installed: true,
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

for (const locale of ['en', 'ar'] as const) {
  test(`Q1 Magento public store source form (${locale})`, async ({ page }) => {
    await seed(page, { locale });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/agentic-ai/knowledge-base/new/magento');
    await expect(page.getByTestId('store-url')).toBeVisible();
    await expect(page.getByTestId('store-view')).toBeVisible();
    await expect(page.getByTestId('store-token')).toBeVisible();
    await shot(page, `q1-magento-${locale}`);

    await page.setViewportSize({ width: 375, height: 812 });
    await noHorizontalScroll(page);
    await shot(page, `q1-magento-375-${locale}`);
  });

  test(`Q2/Q3 switches On and Off in Livechat settings (${locale})`, async ({ page }) => {
    await seed(page, { locale, webSearchEnabled: false, sentimentEnabled: false });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/setup/livechat-settings');
    await expect(page.getByTestId('workspace-switches-section')).toBeVisible();
    await page.getByTestId('workspace-switches-section').scrollIntoViewIfNeeded();
    await shot(page, `q2-q3-settings-off-${locale}`);

    await page.getByTestId('toggle-web-search').click();
    await page.getByTestId('toggle-customer-sentiment').click();
    await page.getByTestId('input-web-search-domains').fill('docs.example.com');
    await page.getByTestId('save-livechat-settings-btn').click();
    await shot(page, `q2-q3-settings-on-${locale}`);

    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByTestId('workspace-switches-section').scrollIntoViewIfNeeded();
    await noHorizontalScroll(page);
    await shot(page, `q2-q3-settings-375-${locale}`);
  });

  test(`V2b Transcription engine settings with Midad (${locale})`, async ({ page }) => {
    await seed(page, { locale });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/account-settings');
    const card = page.getByTestId('transcription-settings-card');
    await expect(card).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await expect(page.getByTestId('transcription-engine-select')).toHaveValue('midad');
    await shot(page, `v2b-transcription-1536-${locale}`);

    await page.setViewportSize({ width: 375, height: 812 });
    await card.scrollIntoViewIfNeeded();
    await noHorizontalScroll(page);
    await shot(page, `v2b-transcription-375-${locale}`);
  });

  test(`Q2 web search card and Q3 sentiment chip in Inbox (${locale})`, async ({ page }) => {
    await seed(page, { locale });
    await page.setViewportSize({ width: 1536, height: 864 });
    await page.goto('/app/service-desk/inbox');
    await page.getByTestId('conversation-item-501').click();
    await expect(page.getByTestId('inbox-conversation-header')).toBeVisible();
    await expect(
      page.getByTestId('inbox-conversation-header').getByTestId('sentiment-chip')
    ).toBeVisible();

    await page.getByTestId('inbox-conversation-header').getByTestId('sentiment-chip').click();
    await expect(page.getByTestId('sentiment-popover')).toBeVisible();
    await shot(page, `q3-sentiment-popover-${locale}`);
    await page.keyboard.press('Escape');

    const suggestBtn = page.getByRole('button', {
      name: locale === 'ar' ? 'اقتراح رد' : 'Suggest a reply',
    });
    if (await suggestBtn.isVisible()) {
      await suggestBtn.click();
      await expect(page.getByTestId('assist-web-search-btn')).toBeVisible();
      await page.getByTestId('assist-web-search-btn').click();
      await expect(page.getByTestId('web-search-query-input')).toBeVisible();
      await page.getByTestId('web-search-submit-btn').click();
      await expect(page.getByTestId('web-search-answer')).toBeVisible();
      await expect(page.getByTestId('web-search-price-warning')).toBeVisible();
      const link = page.getByTestId('web-search-source-link').first();
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(page.getByTestId('web-search-card').getByTestId('assist-insert')).toHaveCount(0);
    }
    await shot(page, `q2-q3-inbox-${locale}`);

    await page.setViewportSize({ width: 375, height: 812 });
    const collapseBtn = page.getByTestId('sidebar-collapse-btn');
    if ((await collapseBtn.getAttribute('aria-expanded')) === 'true') {
      await collapseBtn.click();
      await page.waitForTimeout(300);
    }
    await noHorizontalScroll(page);
    await shot(page, `q2-q3-inbox-375-${locale}`);
  });
}
