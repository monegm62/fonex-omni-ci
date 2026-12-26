import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initWidget, type PublicWidgetConfig } from '../src/index';

const CONFIG: PublicWidgetConfig = {
  website_token: 'wt-csat',
  channel_name: 'Acme Support',
  banner_url: null,
  hmac_mandatory: false,
  appearance: {
    primary_color: '#0C646E',
    bubble_color: '#0C646E',
    header_title: 'Acme Support',
    welcome_tagline: '',
    welcome_message: '',
    launcher_style: 'circle',
    show_powered_by: false,
    show_banner: false,
  },
  position: { side: 'right', side_spacing: 24, bottom_spacing: 24, z_index: 9999 },
  advanced: {
    enable_attachments: false,
    enable_emoji_picker: false,
    enable_pre_chat_form: false,
    pre_chat_fields: [],
    enable_language_selector: false,
    enable_sound: false,
    allow_mobile_webview: true,
    auto_open_delay_sec: 0,
  },
  languages: {
    supported_locales: ['en'],
    default_locale: 'en',
    allow_user_language_choice: false,
    auto_reply_texts: {},
  },
};

const SURVEY = {
  id: 7,
  content: 'Rate your conversation',
  message_type: 3,
  sender_name: 'Support',
  created_at: '2026-01-01T00:00:00Z',
  content_type: 'input_csat',
  csat: { open: true, rating: null },
};

function mockApi(agent = false) {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/sessions')) {
      return new Response(
        JSON.stringify({ session_token: 't', pubsub_token: '', contact: { id: 1, name: 'V' }, messages: [SURVEY] }),
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    posts.push({ url, body });
    if (url.endsWith('/agent')) {
      const asked = { id: 8, content: 'Talk to a person', message_type: 'incoming', sender_name: 'V', created_at: '2026-01-01T00:01:00Z' };
      return new Response(
        JSON.stringify({ messages: [{ ...SURVEY, csat: { open: true, rating: 'not_satisfied', agent: false } }, asked] }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        message: { ...SURVEY, csat: { open: true, rating: body.rating, comment: body.comment ?? null, agent } },
      }),
      { status: 200 },
    );
  });
  return posts;
}

describe('satisfaction survey in the web chat', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('records the choice, thanks the visitor and asks one optional question after Not satisfied', async () => {
    const posts = mockApi();
    const widget = await initWidget({
      websiteToken: 'wt-csat',
      baseUrl: 'https://chat.demo.local',
      staticConfig: CONFIG,
      initialOpen: true,
    });
    const root = widget.getShadowRoot()!;
    const find = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    await vi.waitFor(() => expect(find('omni-widget-csat-satisfied')).not.toBeNull());
    expect(find('omni-widget-csat-satisfied')!.textContent).toBe('😍 Satisfied');
    expect(find('omni-widget-csat-not_satisfied')!.textContent).toBe('😡 Not satisfied');
    expect(root.querySelector('textarea[data-el="csat-comment"]')).toBeNull();

    find('omni-widget-csat-not_satisfied')!.click();
    await vi.waitFor(() => expect(find('omni-widget-csat-thanks')).not.toBeNull());
    expect(posts[0]).toEqual({
      url: 'https://chat.demo.local/api/omni/v1/widget/wt-csat/csat/7',
      body: { rating: 'not_satisfied' },
    });

    const box = root.querySelector<HTMLTextAreaElement>('textarea[data-el="csat-comment"]')!;
    box.value = 'Too slow';
    box.dispatchEvent(new Event('input'));
    root.querySelector<HTMLElement>('[data-action="csat-submit"]')!.click();
    await vi.waitFor(() => expect(root.querySelector('textarea[data-el="csat-comment"]')).toBeNull());
    expect(posts[1].body).toEqual({ rating: 'not_satisfied', comment: 'Too slow' });
    expect(find('omni-widget-csat-agent')).toBeNull();
  });

  it('lets an unsatisfied visitor ask for an agent, once, when the company allows it', async () => {
    const posts = mockApi(true);
    const widget = await initWidget({
      websiteToken: 'wt-csat',
      baseUrl: 'https://chat.demo.local',
      staticConfig: CONFIG,
      initialOpen: true,
    });
    const root = widget.getShadowRoot()!;
    const find = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await vi.waitFor(() => expect(find('omni-widget-csat-not_satisfied')).not.toBeNull());
    expect(find('omni-widget-csat-agent')).toBeNull();
    find('omni-widget-csat-not_satisfied')!.click();
    await vi.waitFor(() => expect(find('omni-widget-csat-agent')).not.toBeNull());
    expect(find('omni-widget-csat-agent')!.textContent).toBe('Talk to a person');

    find('omni-widget-csat-agent')!.click();
    await vi.waitFor(() => expect(find('omni-widget-csat-agent')).toBeNull());
    expect(posts[1].url).toBe('https://chat.demo.local/api/omni/v1/widget/wt-csat/csat/7/agent');
    const shown = Array.from(root.querySelectorAll('[data-testid="omni-widget-msg"] .text'), (m) => m.textContent);
    expect(shown).toContain('Talk to a person');
  });
});
