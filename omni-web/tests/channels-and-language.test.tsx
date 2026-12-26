import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { defaultWebchatSettings } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

function seedAdmin() {
  useAuthStore.setState({
    accessToken: 'jwt-admin',
    initialized: true,
    isAuthenticated: true,
    role: 'admin',
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role: 'admin',
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 1, name: 'Acme Demo' },
  });
}

const WEBCHAT_DETAIL = {
  id: 10,
  inbox_id: 100,
  name: 'Acme Online Support',
  channel_kind: 'webchat',
  tag: 'Acme_Webchat',
  brand_label: 'Acme Demo',
  enabled: true,
  connection_status: 'connected',
  last_error: null,
  banner_url: null,
  website_token: 'wt-10',
  external_account_id: null,
  webhook_verify_token: 'vt-10',
  webhook_url: null,
  masked_credentials: {},
  channel_details: {
    website_url: 'https://acme.demo.local',
    website_token: 'wt-10',
    hmac_mandatory: false,
    hmac_token_masked: '****1234',
    allowed_domains: '',
  },
  widget_settings: defaultWebchatSettings('Acme Online Support'),
  deploy: {
    website_token: 'wt-10',
    widget_script_url: 'https://acme.demo.local/widget/fonex-omni-widget.iife.js',
    preview_url: 'https://acme.demo.local/app/setup/channels/10/preview',
    web_snippet:
      '<script src="https://acme.demo.local/widget/fonex-omni-widget.iife.js" data-website-token="wt-10"></script>',
    mobile_sdk: {
      webview_url: 'https://acme.demo.local/widget/mobile.html?token=wt-10',
      ios_swift_hint: 'WKWebView hint',
      android_kotlin_hint: 'Android hint',
    },
  },
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
};

const FB_COMMENTS_DETAIL = {
  ...WEBCHAT_DETAIL,
  id: 11,
  name: 'Acme FB Comments',
  channel_kind: 'facebook_comments',
  tag: 'Acme_FB_Comments',
  website_token: null,
  webhook_url: 'https://acme.demo.local/api/omni/v1/webhooks/meta/comments',
  masked_credentials: { page_access_token: { configured: true, last4: '9876' } },
  widget_settings: null,
  deploy: null,
};

describe('Phase 1 — Channels [13][47][34][35], Preview [50][51], Comments & Language Settings [24]', () => {
  beforeEach(() => {
    setAppLocale('en');
    seedAdmin();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/language-settings') && method === 'GET') {
        return new Response(
          JSON.stringify({
            language_settings: {
              supported_locales: ['en', 'ar'],
              default_locale: 'en',
              allow_user_language_choice: true,
              auto_reply_texts: {
                en: {
                  welcome: 'Hello!',
                  out_of_hours: 'Away',
                  queue_wait: 'Wait',
                  handover: 'Transfer',
                  resolved: 'Closed',
                },
                ar: {
                  welcome: 'مرحباً!',
                  out_of_hours: 'مغلق',
                  queue_wait: 'انتظار',
                  handover: 'تحويل',
                  resolved: 'تم الإغلاق',
                },
              },
              available_locales: ['en', 'ar', 'fr', 'es', 'de', 'tr'],
            },
          }),
          { status: 200 }
        );
      }

      if (url.includes('/language-settings') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            language_settings: {
              supported_locales: body.supported_locales ?? ['en', 'ar'],
              default_locale: body.default_locale ?? 'ar',
              allow_user_language_choice: body.allow_user_language_choice ?? true,
              auto_reply_texts: body.auto_reply_texts ?? {},
              available_locales: ['en', 'ar', 'fr', 'es', 'de', 'tr'],
            },
          }),
          { status: 200 }
        );
      }

      if (url.includes('/channels/10/rotate-hmac')) {
        return new Response(
          JSON.stringify({ hmac_token: 'new-rotated-hmac-9999', channel: WEBCHAT_DETAIL }),
          { status: 200 }
        );
      }

      if (url.includes('/channels/11/comments')) {
        return new Response(
          JSON.stringify({
            comments: [
              {
                id: 501,
                platform: 'facebook',
                post_id: 'p-1',
                external_comment_id: 'cmt-1',
                parent_comment_id: null,
                commenter_name: 'Hana Demo',
                body: 'Is delivery available?',
                permalink_url: null,
                conversation_id: 90,
                is_hidden: false,
                is_deleted: false,
                dm_replied_at: null,
                created_at: '2026-12-15T00:00:00Z',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('/social-comments/501/toggle-hide')) {
        return new Response(JSON.stringify({ ok: true, is_hidden: true }), { status: 200 });
      }

      if (url.includes('/social-comments/501')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (url.includes('/channels/10') && method === 'GET') {
        return new Response(JSON.stringify({ channel: WEBCHAT_DETAIL }), { status: 200 });
      }
      if (url.includes('/channels/11') && method === 'GET') {
        return new Response(JSON.stringify({ channel: FB_COMMENTS_DETAIL }), { status: 200 });
      }
      if (url.includes('/channels/10') && method === 'PATCH') {
        return new Response(JSON.stringify({ channel: WEBCHAT_DETAIL }), { status: 200 });
      }
      if (url.includes('/channels') && method === 'POST') {
        return new Response(JSON.stringify({ channel: WEBCHAT_DETAIL }), { status: 201 });
      }
      if (url.includes('/channels') && method === 'GET') {
        return new Response(
          JSON.stringify({
            channels: [
              WEBCHAT_DETAIL,
              {
                ...FB_COMMENTS_DETAIL,
                connection_status: 'disconnected',
                last_error: 'Token expired',
              },
            ],
            meta: { total: 2, page: 1, per_page: 10 },
            limits: {
              messenger: { used: 4, limit: 4, limited: true },
              facebook_comments: { used: 1, limit: 4, limited: false },
              instagram_dm: { used: 0, limit: 3, limited: false },
              instagram_comments: { used: 0, limit: 3, limited: false },
              whatsapp_cloud: { used: 0, limit: 3, limited: false },
              webchat: { used: 1, limit: 4, limited: false },
              email: { used: 0, limit: null, limited: false },
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
  });

  it('renders Channels List [13], Connect dropdown [47] with Limited/Available limits, toggle & deploy modal', async () => {
    const user = userEvent.setup();
    const { router } = renderAppRouter(['/setup/channels']);

    await waitFor(() => {
      expect(screen.getAllByTestId('channel-row')).toHaveLength(2);
    });
    expect(screen.getByTestId('channel-warning-icon')).toBeInTheDocument();
    expect(screen.getByTestId('channel-disconnected-icon')).toBeInTheDocument();

    // Open Connect New Channel dropdown [47]
    await user.click(screen.getByTestId('connect-new-channel-btn'));
    expect(screen.getByTestId('connect-channel-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('connect-type-messenger')).toBeDisabled();
    expect(screen.getByTestId('connect-type-email')).not.toBeDisabled();

    // Search input & status toggle
    await user.type(screen.getByTestId('channels-search-input'), 'Acme');
    await user.click(screen.getByTestId('channel-toggle-10'));

    // Quick Deploy Modal (Web + Mobile chips + Escape close)
    await user.click(screen.getByTestId('channel-web-chip-10'));
    await waitFor(() => {
      expect(screen.getByTestId('channel-deploy-modal')).toHaveTextContent(
        'fonex-omni-widget.iife.js'
      );
    });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByTestId('channel-deploy-modal')).not.toBeInTheDocument();
    });

    // Connect dropdown navigation to Email create form
    await user.click(screen.getByTestId('connect-new-channel-btn'));
    await user.click(screen.getByTestId('connect-type-email'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/setup/channels/new/email');
    });
  });

  it('validates Tag no-spaces rule and creates a channel on ChannelCreateView', async () => {
    const user = userEvent.setup();
    const { router } = renderAppRouter(['/setup/channels/new/webchat']);

    await user.type(await screen.findByTestId('create-channel-name'), 'Store Webchat');
    await user.type(screen.getByTestId('create-channel-tag'), 'bad tag');
    expect(screen.getByTestId('create-channel-submit')).toBeDisabled();

    await user.clear(screen.getByTestId('create-channel-tag'));
    await user.type(screen.getByTestId('create-channel-tag'), 'Store_Webchat');
    await user.clear(screen.getByTestId('create-website-url'));
    await user.type(screen.getByTestId('create-website-url'), 'https://store.demo.local');
    await user.click(screen.getByTestId('create-channel-submit'));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/setup/channels/10/edit');
    });
  });

  it('exercises Webchat Overview [34], 5-section Settings + Live Preview [35], HMAC rotate & Social Comments moderation', async () => {
    const user = userEvent.setup();
    renderAppRouter(['/setup/channels/10/edit']);

    await waitFor(() => {
      expect(screen.getByTestId('edit-channel-name')).toBeInTheDocument();
    });

    await user.clear(screen.getByTestId('edit-channel-tag'));
    await user.type(screen.getByTestId('edit-channel-tag'), 'invalid tag');
    expect(screen.getByTestId('tag-error-msg')).toBeInTheDocument();

    await user.click(screen.getByTestId('channel-edit-discard'));

    await user.click(screen.getByTestId('webchat-tab-settings'));
    expect(screen.getByTestId('webchat-live-preview')).toBeInTheDocument();

    await user.type(screen.getByTestId('widget-header-title-input'), ' Help');
    await user.click(screen.getByTestId('accordion-position'));
    await user.click(screen.getByTestId('accordion-security'));
    await user.type(screen.getByTestId('widget-allowed-domains'), 'acme.demo.local');
    await user.click(screen.getByTestId('widget-hmac-toggle'));
    await user.click(screen.getByTestId('rotate-hmac-btn'));

    await waitFor(() => {
      expect(screen.getByText('new-rotated-hmac-9999')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('accordion-advanced'));
    await user.click(screen.getByTestId('accordion-deploy'));
    expect(screen.getByTestId('web-embed-snippet')).toHaveTextContent('fonex-omni-widget.iife.js');

    await user.click(screen.getByTestId('channel-edit-save'));
  });

  it('renders Social Comments edit screen, WebchatPreviewView [50][51], and LanguageSettingsView [24]', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAppRouter(['/setup/channels/11/edit']);

    await waitFor(() => {
      expect(screen.getByTestId('social-comments-panel')).toHaveTextContent('Hana Demo');
    });
    unmount();

    const preview = renderAppRouter(['/setup/channels/10/preview']);
    await waitFor(() => {
      expect(screen.getByTestId('webchat-preview-page')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('preview-locale-toggle'));
    preview.unmount();

    renderAppRouter(['/setup/language']);
    await waitFor(() => {
      expect(screen.getByTestId('supported-lang-chip-en')).toBeInTheDocument();
    });
    expect(screen.getByTestId('supported-lang-chip-ar')).toBeInTheDocument();

    await user.selectOptions(screen.getByTestId('add-language-select'), 'fr');
    expect(screen.getByTestId('supported-lang-chip-fr')).toBeInTheDocument();

    await user.click(screen.getByTestId('allow-user-language-checkbox'));
    await user.selectOptions(screen.getByTestId('default-language-select'), 'ar');
    await user.clear(screen.getByTestId('reply-input-en-welcome'));
    await user.type(screen.getByTestId('reply-input-en-welcome'), 'Custom English welcome');
    await user.click(screen.getByTestId('language-settings-save'));
  });
});
