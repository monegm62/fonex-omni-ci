import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initWidget, type FonexOmniShadowWidget } from '../src/index';
import { bubbles, CONFIG, connectedFor, error, fakeServer, FakeSocket, input, message, openChat, send, sending, type } from './support';

describe('sending in the web chat', () => {
  let widget: FonexOmniShadowWidget | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    widget?.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  function held() {
    let release = () => {};
    const promise = new Promise<void>((resolve) => (release = resolve));
    return { promise, release };
  }

  it('shows a message at once, and makes it a normal one when it is saved', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    const wait = held();
    server.pending = wait.promise;
    type(chat.root, 'Hello');
    send(chat.root);
    await settle();
    expect(bubbles(chat.root)).toEqual(['Hello']);
    expect(sending(chat.root)).toBe(1);

    // The cable may be faster than the answer.
    FakeSocket.last.arrives(message(900, 'Hello', { message_type: 0, echo_id: server.sends[0].echo_id }));
    expect(bubbles(chat.root)).toEqual(['Hello']);
    expect(sending(chat.root)).toBe(0);
    wait.release();
    await settle();
    expect(bubbles(chat.root)).toEqual(['Hello']);
  });

  it('sends again with the same id when the answer is lost', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    server.lost = 2;
    type(chat.root, 'Hello');
    send(chat.root);
    await settle(30_000);
    expect(new Set(server.sends.map((s) => s.echo_id)).size).toBe(1);
    expect(server.sends).toHaveLength(3);
    expect(server.messages).toHaveLength(1);
    expect(bubbles(chat.root)).toEqual(['Hello']);
    expect(error(chat.root)).toBeUndefined();
  });

  it('keeps the id for the visitor who sends the same text once more', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    server.lost = 100;
    type(chat.root, 'Hello');
    send(chat.root);
    await settle(60_000);
    expect(error(chat.root)).toContain('Could not send');
    expect(sending(chat.root)).toBe(0);
    expect(input(chat.root).value).toBe('Hello');

    server.lost = 0;
    send(chat.root);
    await settle();
    expect(server.messages).toHaveLength(1);
    expect(bubbles(chat.root)).toEqual(['Hello']);

    type(chat.root, 'Hello');
    send(chat.root);
    await settle();
    expect(server.messages).toHaveLength(2);
  });

  it('empties the box when the message turns out to be there', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    server.lost = 100;
    type(chat.root, 'Hello');
    send(chat.root);
    await connectedFor(60_000);
    FakeSocket.last.arrives(server.messages[0]);
    expect(input(chat.root).value).toBe('');
    expect(error(chat.root)).toBeUndefined();
  });

  it('gives up on a request that never answers', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    vi.mocked(fetch).mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    type(chat.root, 'Hello');
    send(chat.root);
    await settle(180_000);
    expect(error(chat.root)).toContain('Could not send');
    expect(input(chat.root).value).toBe('Hello');
    expect(server.messages).toHaveLength(0);
  });

  it('moves the cursor by the text that is put back', async () => {
    const server = fakeServer();
    const chat = await openChat();
    widget = chat.widget;
    const wait = held();
    server.pending = wait.promise;
    server.refuse = true;
    type(chat.root, 'Hello');
    send(chat.root);
    const box = type(chat.root, 'Number 17');
    box.focus();
    box.setSelectionRange(6, 6);
    wait.release();
    await settle();
    expect(input(chat.root).value).toBe('Hello\nNumber 17');
    expect(input(chat.root).selectionStart).toBe('Hello\nNumber'.length);
  });

  it('makes one visitor of a message sent before the chat is ready', async () => {
    const server = fakeServer();
    const wait = held();
    server.sessionPending = wait.promise;
    widget = await initWidget({ websiteToken: 'wt-live', baseUrl: 'https://chat.demo.local', staticConfig: CONFIG });
    const root = widget.getShadowRoot()!;
    widget.open();
    type(root, 'Hello');
    send(root);
    await settle();
    expect(bubbles(root)).toEqual(['Hello']);
    server.messages = [message(1, 'Welcome back')];
    wait.release();
    await settle();
    expect(server.sessions).toHaveLength(1);
    expect(FakeSocket.all).toHaveLength(1);
    expect(bubbles(root)).toEqual(['Welcome back', 'Hello']);
  });

  it('says that the chat could not start, and keeps what the form was told', async () => {
    const server = fakeServer();
    server.refuseSession = true;
    const chat = await openChat({ enable_pre_chat_form: true, pre_chat_fields: ['name', 'email'] });
    widget = chat.widget;
    const form = chat.root.querySelector<HTMLFormElement>('[data-el="prechat-form"]')!;
    form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Mona Demo';
    form.querySelector<HTMLInputElement>('input[name="email"]')!.value = 'mona@demo.example';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(error(chat.root)).toContain('Could not send');

    server.refuseSession = false;
    type(chat.root, 'Hello');
    send(chat.root);
    await settle();
    expect(server.sessions).toHaveLength(2);
    expect(server.sessions[1]).toMatchObject({ name: 'Mona Demo', email: 'mona@demo.example' });
    expect(bubbles(chat.root)).toEqual(['Hello']);
    expect(error(chat.root)).toBeUndefined();
  });

  it('opens with an error, not with a failed start, when the first session is refused', async () => {
    fakeServer().refuseSession = true;
    const chat = await openChat();
    widget = chat.widget;
    await settle();
    expect(error(chat.root)).toContain('Could not send');
  });

  it('is on the page once after two quick starts', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(CONFIG)));
    const start = () => initWidget({ websiteToken: 'wt-live', baseUrl: 'https://chat.demo.local' });
    const [, second] = await Promise.all([start(), start()]);
    widget = second;
    expect(document.querySelectorAll('[data-fonex-omni-widget]')).toHaveLength(1);
    expect(second.getShadowRoot()).not.toBeNull();
  });
});
