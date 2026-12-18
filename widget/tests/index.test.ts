import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  autoInitFromScriptTag,
  initWidget,
  normalizeWidgetConfig,
  WIDGET_VERSION,
  type PublicWidgetConfig,
} from '../src/index';

const MOCK_CONFIG: PublicWidgetConfig = {
  website_token: 'wt-demo-1',
  channel_name: 'Acme Online Support',
  banner_url: null,
  hmac_mandatory: false,
  appearance: {
    primary_color: '#0C646E',
    bubble_color: '#0C646E',
    header_title: 'Acme Online Support',
    welcome_tagline: 'We reply in minutes',
    welcome_message: 'Hello! How can we help?',
    launcher_style: 'circle',
    show_powered_by: true,
    show_banner: true,
  },
  position: { side: 'left', side_spacing: 24, bottom_spacing: 24, z_index: 9999 },
  advanced: {
    enable_attachments: true,
    enable_emoji_picker: true,
    enable_pre_chat_form: true,
    pre_chat_fields: ['name', 'email'],
    enable_language_selector: true,
    enable_sound: true,
    allow_mobile_webview: true,
    auto_open_delay_sec: 0,
  },
  languages: {
    supported_locales: ['en', 'ar'],
    default_locale: 'en',
    allow_user_language_choice: true,
    auto_reply_texts: {
      en: { welcome: 'Hello from Acme Support!' },
      ar: { welcome: 'أهلاً بك في دعم أكمي!' },
    },
  },
};

describe('Fonex Omni Shadow DOM Webchat Widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('normalizes legacy widget config and exports version', () => {
    expect(WIDGET_VERSION).toBe('0.2.0');
    const cfg = normalizeWidgetConfig({ channelTag: ' Acme_Web ', baseUrl: 'https://chat.demo.local/' });
    expect(cfg.channelTag).toBe('Acme_Web');
    expect(cfg.baseUrl).toBe('https://chat.demo.local');
    expect(() => normalizeWidgetConfig({ channelTag: ' ', baseUrl: 'https://x.local' })).toThrow();
    expect(() => normalizeWidgetConfig({ channelTag: 'ok', baseUrl: '' })).toThrow();
  });

  it('mounts Shadow DOM launcher [50], opens panel [51], completes language + prechat, and sends messages', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/config')) {
        return new Response(JSON.stringify(MOCK_CONFIG), { status: 200 });
      }
      if (url.endsWith('/sessions')) {
        return new Response(
          JSON.stringify({
            session_token: 'vis-jwt-1',
            pubsub_token: '',
            contact: { id: 1, name: 'Mona Demo' },
            messages: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/messages') && init?.method === 'POST') {
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : { content: 'file.png' };
        return new Response(
          JSON.stringify({
            message: {
              id: 55,
              content: body.content,
              message_type: 'incoming',
              sender_name: 'Mona Demo',
              created_at: new Date().toISOString(),
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    });

    const widget = await initWidget({ websiteToken: 'wt-demo-1', baseUrl: 'https://acme.demo.local' });
    const shadow = widget.getShadowRoot()!;
    expect(shadow.querySelector('[data-testid="omni-widget-launcher"]')).not.toBeNull();
    expect(shadow.querySelector('[data-testid="omni-widget-panel"]')).toBeNull();

    // Open launcher [50] -> [51]
    (shadow.querySelector('[data-testid="omni-widget-launcher"]') as HTMLButtonElement).click();
    expect(shadow.querySelector('[data-testid="omni-widget-lang-gate"]')).not.toBeNull();

    // Pick Arabic RTL
    (shadow.querySelector('[data-select-lang="ar"]') as HTMLButtonElement).click();
    expect(shadow.innerHTML).toContain('direction: rtl');
    expect(shadow.querySelector('[data-testid="omni-widget-prechat-form"]')).not.toBeNull();

    // Submit pre-chat form
    const form = shadow.querySelector('[data-testid="omni-widget-prechat-form"]') as HTMLFormElement;
    (form.querySelector('input[name="name"]') as HTMLInputElement).value = 'Mona Demo';
    (form.querySelector('input[name="email"]') as HTMLInputElement).value = 'mona@demo.local';
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 15));

    // Open emoji picker & append emoji
    (shadow.querySelector('[data-action="toggle-emoji"]') as HTMLButtonElement).click();
    (shadow.querySelector('[data-emoji="👍"]') as HTMLButtonElement).click();

    // Type message and send
    const textarea = shadow.querySelector('[data-testid="omni-widget-input"]') as HTMLTextAreaElement;
    textarea.value = 'مرحباً بكم 👍';
    textarea.dispatchEvent(new Event('input'));
    (shadow.querySelector('[data-testid="omni-widget-send"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 15));

    expect(shadow.textContent).toContain('مرحباً بكم 👍');
    expect(fetchSpy).toHaveBeenCalled();

    // Cycle language & close
    (shadow.querySelector('[data-action="cycle-lang"]') as HTMLButtonElement).click();
    expect(shadow.innerHTML).toContain('direction: ltr');
    widget.close();
    expect(shadow.querySelector('[data-testid="omni-widget-panel"]')).toBeNull();
    widget.destroy();
  });

  it('supports inline preview mode, live config updates, and script-tag auto-init', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const preview = await initWidget({
      websiteToken: 'wt-preview',
      baseUrl: 'https://acme.demo.local',
      inlineContainer: container,
      initialOpen: true,
      previewMode: true,
      staticConfig: {
        ...MOCK_CONFIG,
        advanced: { ...MOCK_CONFIG.advanced, enable_language_selector: false, enable_pre_chat_form: false },
      },
    });

    const shadow = preview.getShadowRoot()!;
    const textarea = shadow.querySelector('[data-testid="omni-widget-input"]') as HTMLTextAreaElement;
    textarea.value = 'Preview hello';
    textarea.dispatchEvent(new Event('input'));
    (shadow.querySelector('[data-testid="omni-widget-send"]') as HTMLButtonElement).click();
    expect(shadow.textContent).toContain('Preview hello');

    preview.updateConfig({
      ...MOCK_CONFIG,
      appearance: { ...MOCK_CONFIG.appearance, header_title: 'Updated Support Title', show_powered_by: false },
      advanced: { ...MOCK_CONFIG.advanced, enable_language_selector: false, enable_pre_chat_form: false },
    });
    expect(shadow.textContent).toContain('Updated Support Title');
    expect(shadow.textContent).not.toContain('Powered by Fonex Omni');
    preview.destroy();

    // Script tag auto-init
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(MOCK_CONFIG), { status: 200 }));
    const script = document.createElement('script');
    script.setAttribute('data-website-token', 'wt-script-1');
    script.setAttribute('data-base-url', 'https://acme.demo.local');
    document.body.appendChild(script);
    const auto = await autoInitFromScriptTag(document);
    expect(auto).not.toBeNull();
    auto?.destroy();
  });

  it('handles fetchMessages, FormData attachments, HTTP errors, and ActionCable live frames', async () => {
    const { OmniWidgetClient } = await import('../src/client');
    const client = new OmniWidgetClient('https://acme.demo.local/', 'wt-1');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: 1, content: 'hi', message_type: 'outgoing', sender_name: 'Bot', created_at: '' }] }), { status: 200 }),
    );
    const list = await client.fetchMessages('tok-1');
    expect(list).toHaveLength(1);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: { id: 2, content: 'pic', message_type: 'incoming', sender_name: 'You', created_at: '' } }), { status: 201 }),
    );
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
    const sent = await client.sendMessage('tok-1', { content: 'pic', locale: 'en', attachment: file });
    expect(sent.id).toBe(2);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    await expect(client.fetchConfig()).rejects.toThrow(/403/);

    // Stub WebSocket for ActionCable subscription & incoming message.created frame
    const listeners: Record<string, (ev: { data?: string }) => void> = {};
    const sentFrames: string[] = [];
    const closeSpy = vi.fn();
    class FakeWS {
      addEventListener(ev: string, fn: (ev: { data?: string }) => void) {
        listeners[ev] = fn;
      }
      send(data: string) {
        sentFrames.push(data);
      }
      close() {
        closeSpy();
      }
    }
    vi.stubGlobal('WebSocket', FakeWS);
    const received: unknown[] = [];
    const disconnect = client.connectCable('pubsub-99', (msg) => received.push(msg));
    listeners['open']?.({});
    expect(sentFrames[0]).toContain('RoomChannel');
    listeners['message']?.({
      data: JSON.stringify({
        message: { event: 'message.created', data: { id: 77, content: 'Agent reply', message_type: 'outgoing', sender_name: 'Agent', created_at: '' } },
      }),
    });
    expect(received).toHaveLength(1);
    disconnect();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('resumes anonymous sessions using stored visitor JWT in Authorization header and never sends source_id', async () => {
    localStorage.setItem('fonex_omni_widget_jwt_wt-resume-1', 'stored-jwt-abc');
    let capturedAuth = '';
    let capturedBody = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/config')) {
        return new Response(
          JSON.stringify({
            ...MOCK_CONFIG,
            website_token: 'wt-resume-1',
            advanced: { ...MOCK_CONFIG.advanced, enable_language_selector: false, enable_pre_chat_form: false },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/sessions')) {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        capturedAuth = hdrs.Authorization ?? '';
        capturedBody = String(init?.body ?? '');
        return new Response(
          JSON.stringify({
            session_token: 'refreshed-jwt-def',
            pubsub_token: '',
            contact: { id: 9, name: 'Returning Visitor' },
            messages: [
              { id: 101, content: 'Previous message', message_type: 'incoming', sender_name: 'Returning Visitor', created_at: '' },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    });

    const widget = await initWidget({ websiteToken: 'wt-resume-1', baseUrl: 'https://acme.demo.local', initialOpen: true });
    expect(capturedAuth).toBe('Bearer stored-jwt-abc');
    expect(capturedBody).not.toContain('source_id');
    expect(localStorage.getItem('fonex_omni_widget_jwt_wt-resume-1')).toBe('refreshed-jwt-def');
    expect(widget.getShadowRoot()?.textContent).toContain('Previous message');
    widget.destroy();
  });
});
