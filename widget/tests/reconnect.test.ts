import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FonexOmniShadowWidget } from '../src/index';
import { bubbles, connectedFor, fakeServer, FakeSocket, input, message, openChat, send, type } from './support';

describe('the web chat after a lost connection', () => {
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

  async function start(messages = [message(1, 'Hello')]) {
    const server = fakeServer(messages);
    const chat = await openChat();
    widget = chat.widget;
    FakeSocket.last.subscribed();
    await vi.advanceTimersByTimeAsync(0);
    return { server, root: chat.root };
  }

  function show(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('connects again, reads what it missed once, and keeps the text being written', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { server, root } = await start();
    type(root, 'half a senten');
    FakeSocket.last.emit('close');
    server.messages = [message(1, 'Hello'), message(2, 'Your order left today')];

    await vi.advanceTimersByTimeAsync(11_000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.last.subscribed();
    FakeSocket.last.arrives(message(2, 'Your order left today'));
    await vi.advanceTimersByTimeAsync(0);

    expect(bubbles(root)).toEqual(['Hello', 'Your order left today']);
    expect(input(root).value).toBe('half a senten');
  });

  it('waits longer after each failure, never more than about a minute', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    await start();
    const waits: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const before = FakeSocket.all.length;
      FakeSocket.last.emit('close');
      let waited = 0;
      while (FakeSocket.all.length === before && waited < 100_000) {
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([21_000, 41_000, 61_000, 61_000, 61_000, 61_000, 61_000]);
  });

  it('replaces a socket that went silent without closing', async () => {
    await start();
    await vi.advanceTimersByTimeAsync(10_000);
    FakeSocket.last.emit('message', { type: 'ping' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeSocket.all[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it('reads the messages when the page is shown again, and connects at once', async () => {
    const { server, root } = await start();
    server.messages = [...server.messages, message(2, 'Are you there?')];
    show('hidden');
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbles(root)).toEqual(['Hello']);
    show('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbles(root)).toEqual(['Hello', 'Are you there?']);

    FakeSocket.last.emit('close');
    show('visible');
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('connects at once when the device is online again', async () => {
    await start();
    FakeSocket.last.emit('close');
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('does not read again on the first connection, but does when that one came late', async () => {
    const { server } = await start();
    expect(server.reads).toBe(0);
    widget!.destroy();

    widget = (await openChat()).widget;
    FakeSocket.last.emit('close');
    window.dispatchEvent(new Event('online'));
    FakeSocket.last.subscribed();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.reads).toBe(1);
  });

  it('tries a failed read again, a few times', async () => {
    const { server, root } = await start();
    server.messages = [...server.messages, message(2, 'Late but here')];
    server.lostReads = 2;
    show('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbles(root)).toEqual(['Hello']);
    await connectedFor(20_000);
    expect(bubbles(root)).toEqual(['Hello', 'Late but here']);

    server.reads = 0;
    server.lostReads = 100;
    show('visible');
    await connectedFor(200_000);
    expect(server.reads).toBeGreaterThan(2);
    expect(server.reads).toBeLessThan(8);
  });

  it('puts a late message in its place and keeps older ones the server no longer sends', async () => {
    const { server, root } = await start([message(5, 'five')]);
    FakeSocket.last.arrives(message(9, 'nine'));
    server.messages = [message(7, 'seven'), message(9, 'nine, corrected')];
    show('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(bubbles(root)).toEqual(['five', 'seven', 'nine, corrected']);
  });

  it('draws nothing again when nothing changed, so files are not loaded twice', async () => {
    const file = (address: string) => [{ id: 1, file_type: 'image', data_url: address, file_name: 'a.png' }];
    const { server, root } = await start([message(1, '', { attachments: file('https://chat.demo.local/a?signed=1') })]);
    const drawn = root.querySelector('[data-testid="omni-widget-msg"]');
    server.messages = [message(1, '', { attachments: file('https://chat.demo.local/a?signed=2') })];
    show('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(root.querySelector('[data-testid="omni-widget-msg"]')).toBe(drawn);
  });

  it('keeps the cursor in the box when a message arrives', async () => {
    const { root } = await start();
    type(root, 'typing').focus();
    input(root).setSelectionRange(3, 3);
    FakeSocket.last.arrives(message(2, 'Hi'));
    expect(root.activeElement).toBe(input(root));
    expect(input(root).selectionStart).toBe(3);
  });

  it('shows the end of the conversation, unless the visitor is reading further up', async () => {
    const { root } = await start();
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1_000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    const list = () => root.querySelector<HTMLElement>('[data-testid="omni-widget-messages"]')!;
    list().scrollTop = 700;
    FakeSocket.last.arrives(message(2, 'Hi'));
    expect(list().scrollTop).toBe(1_000);
    list().scrollTop = 120;
    FakeSocket.last.arrives(message(3, 'Hi again'));
    expect(list().scrollTop).toBe(120);

    // After the visitor's own message the end is in view again.
    type(root, 'Thanks');
    send(root);
    expect(list().scrollTop).toBe(1_000);
  });

  it('keeps the focus on the link of a file', async () => {
    const attachments = [
      { id: 4, file_type: 'file', data_url: 'https://chat.demo.local/a.pdf', file_name: 'a.pdf' },
      { id: 5, file_type: 'file', data_url: 'https://chat.demo.local/b.pdf', file_name: 'b.pdf' },
    ];
    const { root } = await start([message(1, '', { attachments })]);
    root.querySelectorAll<HTMLAnchorElement>('a.file')[1].focus();
    FakeSocket.last.arrives(message(2, 'Hi'));
    expect(root.activeElement?.textContent).toBe('b.pdf');
  });

  it('reads out what arrives, and not what the visitor wrote', async () => {
    const { root } = await start();
    const live = root.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe('');
    FakeSocket.last.arrives(message(2, 'Your order left today'));
    expect(live.textContent).toBe('Your order left today');
    FakeSocket.last.arrives(message(3, 'Hello?', { message_type: 0 }));
    expect(live.textContent).toBe('Your order left today');
    expect(root.querySelector('[aria-live="polite"]')).toBe(live);
  });

  it('stops for good when it is removed from the page', async () => {
    const { server } = await start();
    widget!.destroy();
    const reads = server.reads;
    FakeSocket.last.emit('close');
    show('visible');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(server.reads).toBe(reads);
  });
});
