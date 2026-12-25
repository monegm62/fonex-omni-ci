import { vi } from 'vitest';
import { initWidget, type FonexOmniShadowWidget, type PublicWidgetConfig, type WidgetMessage } from '../src/index';

export const CONFIG: PublicWidgetConfig = {
  website_token: 'wt-live',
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
    enable_attachments: true,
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

export function message(id: number, content: string | null, more: Partial<WidgetMessage> = {}): WidgetMessage {
  return { id, content, message_type: 'outgoing', sender_name: 'Mona', created_at: '2026-01-01T00:00:00Z', ...more };
}

export class FakeSocket {
  static all: FakeSocket[] = [];
  static get last(): FakeSocket {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
  sent: string[] = [];
  closed = false;
  private readonly listeners: Record<string, (event: { data?: string }) => void> = {};

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(name: string, listener: (event: { data?: string }) => void) {
    this.listeners[name] = listener;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, frame?: unknown) {
    this.listeners[name]?.({ data: JSON.stringify(frame) });
  }
  subscribed() {
    this.emit('open');
    this.emit('message', { type: 'confirm_subscription' });
  }
  arrives(data: WidgetMessage | Record<string, unknown>) {
    this.emit('message', { message: { event: 'message.created', data } });
  }
}

/** Time goes by on a connection that works: the server sends its pings. */
export async function connectedFor(ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += 3_000) {
    FakeSocket.last.emit('message', { type: 'ping' });
    await vi.advanceTimersByTimeAsync(3_000);
  }
}

/** What the server holds: a test changes `messages`, and `refuse` makes the next sends fail. */
export function fakeServer(messages: WidgetMessage[] = []) {
  const server = {
    messages,
    reads: 0,
    refuse: false,
    pending: null as Promise<void> | null,
    /** How many of the next answers get lost on the way: sends are saved all the same. */
    lost: 0,
    lostReads: 0,
    refuseSession: false,
    sessions: [] as Array<Record<string, unknown>>,
    sessionPending: null as Promise<void> | null,
    sends: [] as Array<{ content: string; echo_id: string }>,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/sessions')) {
      server.sessions.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (server.sessionPending) await server.sessionPending;
      if (server.refuseSession) return json({ error: 'too_many' }, 429);
      return json({ session_token: 't', pubsub_token: 'p', contact: { id: 1, name: 'V' }, messages: server.messages });
    }
    if (init?.method !== 'POST') {
      server.reads += 1;
      if (server.lostReads > 0) {
        server.lostReads -= 1;
        throw new TypeError('Failed to fetch');
      }
      return json({ messages: server.messages });
    }
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as { content: string; echo_id: string })
        : { content: '', echo_id: String((init.body as FormData).get('echo_id')) };
    server.sends.push(body);
    if (server.pending) await server.pending;
    if (server.refuse) return json({ error: 'too_many' }, 429);
    let saved = server.messages.find((m) => m.echo_id === body.echo_id);
    if (!saved) {
      saved = message(900 + server.messages.length, body.content, { message_type: 'incoming', echo_id: body.echo_id });
      server.messages = [...server.messages, saved];
    }
    if (server.lost > 0) {
      server.lost -= 1;
      throw new TypeError('Failed to fetch');
    }
    return json({ message: saved }, 201);
  });
  return server;
}

export async function openChat(
  advanced: Partial<PublicWidgetConfig['advanced']> = {},
): Promise<{ widget: FonexOmniShadowWidget; root: ShadowRoot }> {
  const widget = await initWidget({
    websiteToken: 'wt-live',
    baseUrl: 'https://chat.demo.local',
    staticConfig: { ...CONFIG, advanced: { ...CONFIG.advanced, ...advanced } },
    initialOpen: true,
  });
  return { widget, root: widget.getShadowRoot()! };
}

export const bubbles = (root: ShadowRoot) =>
  Array.from(root.querySelectorAll('[data-testid="omni-widget-msg"]')).map((el) => el.textContent?.trim());

export function type(root: ShadowRoot, text: string): HTMLTextAreaElement {
  const box = input(root);
  box.value = text;
  box.dispatchEvent(new Event('input'));
  return box;
}

export const send = (root: ShadowRoot) => root.querySelector<HTMLElement>('[data-testid="omni-widget-send"]')!.click();
export const sending = (root: ShadowRoot) => root.querySelectorAll('.msg.sending').length;
export const error = (root: ShadowRoot) => root.querySelector('[data-testid="omni-widget-error"]')?.textContent;

export const input = (root: ShadowRoot) => root.querySelector<HTMLTextAreaElement>('[data-testid="omni-widget-input"]')!;
