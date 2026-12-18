import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const SHOTS_DIR = resolve(process.cwd(), '../docs/phase-1/raw');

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

const DEMO_CHANNELS = [
  {
    id: 1,
    inbox_id: 101,
    name: 'Acme Messenger',
    channel_kind: 'messenger',
    tag: 'Acme_Messenger',
    brand_label: 'Acme Retail',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
  {
    id: 2,
    inbox_id: 102,
    name: 'Northstar Messenger',
    channel_kind: 'messenger',
    tag: 'Northstar_Messenger',
    brand_label: 'Northstar Store',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
  {
    id: 3,
    inbox_id: 103,
    name: 'Delta Messenger',
    channel_kind: 'messenger',
    tag: 'Delta_Messenger',
    brand_label: 'Delta Shop',
    enabled: false,
    connection_status: 'disconnected',
    last_error: 'Page token expired',
    banner_url: null,
    website_token: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
  {
    id: 4,
    inbox_id: 104,
    name: 'Acme Online Support',
    channel_kind: 'webchat',
    tag: 'Acme_Webchat',
    brand_label: 'Acme Demo',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: 'wt-demo-acme',
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
  {
    id: 5,
    inbox_id: 105,
    name: 'Acme WhatsApp Cloud',
    channel_kind: 'whatsapp_cloud',
    tag: 'Acme_WhatsApp',
    brand_label: '+1 555 010 2020',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
  {
    id: 6,
    inbox_id: 106,
    name: 'Acme Facebook Comments',
    channel_kind: 'facebook_comments',
    tag: 'Acme_FB_Comments',
    brand_label: 'Acme Page Feed',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: null,
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z',
  },
];

const DEMO_LIMITS = {
  messenger: { used: 4, limit: 4, limited: true },
  facebook_comments: { used: 4, limit: 4, limited: true },
  instagram_dm: { used: 3, limit: 3, limited: true },
  instagram_comments: { used: 3, limit: 3, limited: true },
  whatsapp_cloud: { used: 3, limit: 3, limited: true },
  webchat: { used: 2, limit: 4, limited: false },
  email: { used: 0, limit: null, limited: false },
};

const DEMO_WEBCHAT_DETAIL = {
  ...DEMO_CHANNELS[3],
  external_account_id: null,
  webhook_verify_token: 'vt-acme',
  webhook_url: null,
  masked_credentials: {},
  channel_details: {
    website_url: 'https://acme.demo.local',
    website_token: 'wt-demo-acme',
    hmac_mandatory: false,
    hmac_token_masked: '****4321',
    allowed_domains: 'acme.demo.local',
  },
  widget_settings: {
    appearance: {
      primary_color: '#0C646E',
      bubble_color: '#0C646E',
      header_title: 'Acme Online Support',
      welcome_tagline: 'We typically reply in a few minutes.',
      welcome_message: 'Hello! Welcome to Acme Online Support. How can we help today?',
      launcher_style: 'circle',
      show_powered_by: true,
      show_banner: true,
    },
    position: { side: 'left', side_spacing: 24, bottom_spacing: 24, z_index: 9999 },
    security: { allowed_domains: 'acme.demo.local', hmac_mandatory: false },
    advanced: {
      enable_attachments: true,
      enable_emoji_picker: true,
      enable_pre_chat_form: false,
      pre_chat_fields: ['name', 'email'],
      enable_language_selector: false,
      enable_sound: true,
      allow_mobile_webview: true,
      auto_open_delay_sec: 0,
    },
  },
  deploy: {
    website_token: 'wt-demo-acme',
    widget_script_url: 'http://localhost:8088/widget/fonex-omni-widget.iife.js',
    preview_url: 'http://localhost:8088/app/setup/channels/4/preview',
    web_snippet: '<script src="http://localhost:8088/widget/fonex-omni-widget.iife.js" data-website-token="wt-demo-acme" async></script>',
    mobile_sdk: {
      webview_url: 'http://localhost:8088/widget/mobile.html?token=wt-demo-acme',
      ios_swift_hint: 'WKWebView load URL with websiteToken=wt-demo-acme',
      android_kotlin_hint: 'WebView loadUrl with JavaScriptInterface FonexOmniMobile',
    },
  },
};

const DEMO_LANG_SETTINGS = {
  supported_locales: ['en', 'ar'],
  default_locale: 'ar',
  allow_user_language_choice: true,
  auto_reply_texts: {
    en: {
      welcome: 'Hello! Welcome to Acme Support Desk. How can we help you today?',
      out_of_hours: 'We are currently outside business hours. Please leave a message.',
      queue_wait: 'All agents are currently busy. You will be connected shortly.',
      handover: 'Transferring your conversation to a support specialist.',
      resolved: 'This conversation has been marked as resolved.',
    },
    ar: {
      welcome: 'مرحباً بك في خدمة عملاء أكمي! كيف يمكننا مساعدتك اليوم؟',
      out_of_hours: 'نحن حالياً خارج ساعات العمل الرسمية. اترك رسالتك وسنرد عليك قريباً.',
      queue_wait: 'جميع الموظفين مشغولون حالياً. سيتم توصيلك بأقرب ممثل متاح.',
      handover: 'جاري تحويل محادثتك إلى أحد ممثلي خدمة العملاء.',
      resolved: 'تم إغلاق هذه المحادثة. يمكنك التواصل معنا في أي وقت.',
    },
  },
  available_locales: ['en', 'ar', 'fr', 'es', 'de', 'tr'],
};

async function seedAdminSession(page: Page) {
  await page.addInitScript(() => {
    const origin = window.location.origin;
    const storageKey = `oidc.user:${origin}/auth/realms/fonex-omni:omni-web`;
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        access_token: 'e2e-p1-token',
        token_type: 'Bearer',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'e2e-p1-1', email: 'admin@demo.local', name: 'Admin Demo' },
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
    if (url.includes('/language-settings')) {
      await route.fulfill({ json: { language_settings: DEMO_LANG_SETTINGS } });
      return;
    }
    if (url.includes('/channels/4') && method === 'GET') {
      await route.fulfill({ json: { channel: DEMO_WEBCHAT_DETAIL } });
      return;
    }
    if (url.includes('/channels/4') && method === 'PATCH') {
      await route.fulfill({ json: { channel: DEMO_WEBCHAT_DETAIL } });
      return;
    }
    if (url.includes('/channels') && method === 'GET') {
      await route.fulfill({
        json: {
          channels: DEMO_CHANNELS,
          meta: { total: DEMO_CHANNELS.length, page: 1, per_page: 10 },
          limits: DEMO_LIMITS,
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

test.describe('Phase 1 — Channels [13][47], Webchat Overview/Settings [34][35], Widget [50][51] & Language [24]', () => {
  test('verifies Channels list, Connect limits dropdown, Webchat Overview/Settings + live preview, Widget & Language Settings', async ({
    page,
  }) => {
    await seedAdminSession(page);

    // 1. Channels List [13]
    await page.goto('setup/channels');
    await expect(page.getByTestId('channels-list-view')).toBeVisible();
    await expect(page.getByTestId('channel-row')).toHaveCount(6);
    await expect(page.getByTestId('channel-web-chip-4')).toBeVisible();
    await expect(page.getByTestId('channel-mobile-chip-4')).toBeVisible();
    await expect(page.getByTestId('channel-preview-chip-4')).toBeVisible();
    await maybeCapture(page, '13-setup-channels-en.png');

    // 2. Connect New Channel Dropdown [47]
    await page.getByTestId('connect-new-channel-btn').click();
    await expect(page.getByTestId('connect-channel-dropdown')).toBeVisible();
    await expect(page.getByTestId('connect-type-messenger')).toBeDisabled();
    await expect(page.getByTestId('connect-type-email')).toBeEnabled();
    await maybeCapture(page, '47-channel-connect-type-menu-en.png');

    // Close dropdown & switch to Arabic RTL to verify [13] RTL
    await page.getByTestId('connect-new-channel-btn').click();
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.waitForTimeout(150);
    const toasts = page.locator('[aria-live="polite"] button');
    while ((await toasts.count()) > 0) await toasts.first().click();
    await maybeCapture(page, '13-setup-channels-ar-rtl.png');

    // Switch back to EN
    await page.getByTestId('user-menu-trigger').click();
    await page.getByTestId('menu-language-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await page.waitForTimeout(150);
    while ((await toasts.count()) > 0) await toasts.first().click();

    // 3. Edit Webchat — Overview [34]
    await page.getByTestId('channel-edit-4').click();
    await expect(page.getByTestId('webchat-overview-panel')).toBeVisible();
    await expect(page.getByTestId('edit-channel-name')).toHaveValue('Acme Online Support');
    await expect(page.getByTestId('edit-channel-tag')).toHaveValue('Acme_Webchat');
    await maybeCapture(page, '34-channel-webchat-overview-en.png');

    // 4. Edit Webchat — Settings (5 Accordion Sections + Live Interactive Shadow DOM Preview) [35]
    await page.getByTestId('webchat-tab-settings').click();
    await expect(page.getByTestId('webchat-settings-panel')).toBeVisible();
    await expect(page.getByTestId('accordion-appearance')).toBeVisible();
    await expect(page.getByTestId('accordion-position')).toBeVisible();
    await expect(page.getByTestId('accordion-security')).toBeVisible();
    await expect(page.getByTestId('accordion-advanced')).toBeVisible();
    await expect(page.getByTestId('accordion-deploy')).toBeVisible();
    await expect(page.getByTestId('webchat-live-preview')).toBeVisible();
    // Collapse appearance so all 5 accordion bars match [35] cleanly side-by-side with live Preview
    await page.getByTestId('accordion-appearance').click();
    await maybeCapture(page, '35-channel-webchat-settings-en.png');

    // 5. Standalone Website Widget Preview [50] (closed bubble) & [51] (open chat panel + live message)
    await page.getByTestId('preview-chat-widget-btn').click();
    await expect(page.getByTestId('webchat-preview-page')).toBeVisible();
    const launcher = page.locator('[data-testid="omni-widget-launcher"]');
    await expect(launcher).toBeVisible();
    await maybeCapture(page, '50-website-widget-bubble-en.png');

    await launcher.click();
    await expect(page.locator('[data-testid="omni-widget-panel"]')).toBeVisible();
    await page.locator('[data-testid="omni-widget-input"]').fill('Hi, is order tracking available?');
    await page.locator('[data-testid="omni-widget-send"]').click();
    await expect(page.locator('[data-testid="omni-widget-messages"]')).toContainText('Hi, is order tracking available?');
    await maybeCapture(page, '51-website-widget-open-en.png');

    // 6. Language Settings [24]
    await page.goto('setup/language');
    await expect(page.getByTestId('language-settings-view')).toBeVisible();
    await expect(page.getByTestId('supported-lang-chip-en')).toBeVisible();
    await expect(page.getByTestId('supported-lang-chip-ar')).toBeVisible();
    await expect(page.getByTestId('allow-user-language-checkbox')).toBeChecked();
    await maybeCapture(page, '24-setup-language-en.png');
  });
});
