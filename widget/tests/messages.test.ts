import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FonexOmniShadowWidget } from '../src/index';
import { bubbles, fakeServer, FakeSocket, input, message, openChat, type } from './support';

describe('messages of the web chat', () => {
  let widget: FonexOmniShadowWidget | null = null;

  beforeEach(() => {
    document.body.innerHTML = '';
    localStorage.clear();
    vi.restoreAllMocks();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    widget?.destroy();
    vi.unstubAllGlobals();
  });

  async function start(messages = [message(1, 'Hello')]) {
    const server = fakeServer(messages);
    const chat = await openChat();
    widget = chat.widget;
    return { server, root: chat.root };
  }
  const files = (root: ShadowRoot) => Array.from(root.querySelectorAll<HTMLAnchorElement>('a[data-testid="omni-widget-file"]'));

  it('shows a file as a link with its name, from the API and over the cable', async () => {
    const address = 'https://chat.demo.local/rails/active_storage/blobs/redirect/abc/invoice%20%D9%A1.pdf';
    const { root } = await start([
      message(1, '', { attachments: [{ id: 1, file_type: 'file', data_url: address, file_name: 'invoice.pdf' }] }),
    ]);
    // The cable brings no file name of its own, and no text at all.
    FakeSocket.last.arrives({ id: 2, content: null, message_type: 1, attachments: [{ id: 2, file_type: 'file', data_url: address }] });

    expect(files(root).map((a) => a.textContent?.trim())).toEqual(['invoice.pdf', 'invoice ١.pdf']);
    expect(files(root).map((a) => a.getAttribute('href'))).toEqual([address, address]);
    expect(files(root)[0].rel).toContain('noopener');
  });

  it('shows a picture inside its link', async () => {
    const data_url = 'https://files.example.com/photo.png';
    const { root } = await start([
      message(1, 'Look', { attachments: [{ id: 1, file_type: 'image', data_url, file_name: '"><b>photo.png' }] }),
    ]);
    const picture = files(root)[0].querySelector('img')!;
    expect(picture.getAttribute('src')).toBe(data_url);
    expect(picture.getAttribute('alt')).toBe('"><b>photo.png');
    expect(root.querySelector('b')).toBeNull();
    expect(bubbles(root)[0]).toContain('Look');
  });

  it('makes no link of an unsafe or broken address', async () => {
    const addresses = ['javascript:alert(1)', 'data:text/html,x', 'http://other.example.com/a.pdf', 'https://', null];
    const { root } = await start([
      message(1, '', {
        attachments: addresses.map((data_url, id) => ({ id, file_type: 'file', data_url, file_name: `f${id}.pdf` })),
      }),
    ]);
    expect(files(root)).toHaveLength(0);
    expect(bubbles(root)[0]).toContain('f0.pdf');
  });

  it('goes on working after a message without text', async () => {
    const { root } = await start([message(1, null, { content_type: 'cards' })]);
    FakeSocket.last.arrives(message(2, null));
    FakeSocket.last.arrives(message(3, '1. Blue Shirt\n2. Red Shirt'));
    expect(bubbles(root)).toEqual(['', '', '1. Blue Shirt\n2. Red Shirt']);
  });

  it('makes links of https addresses in a text, and of nothing else', async () => {
    const { root } = await start([
      message(1, '1. Shirt (https://shop.example.test/a?x=1&y=2)\n2. "https://shop.example.test/<b>", http://shop.example.test/c javascript:alert(1)'),
      message(2, 'انظر https://shop.example.test/d.'),
    ]);
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('.text a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      'https://shop.example.test/a?x=1&y=2',
      'https://shop.example.test/',
      'https://shop.example.test/d',
    ]);
    expect(links[0].rel).toContain('noopener');
    expect(root.querySelector('b')).toBeNull();
    expect(bubbles(root)[1]).toBe('انظر https://shop.example.test/d.');
    expect(root.querySelector('.text')!.getAttribute('dir')).toBe('auto');
  });

  it('keeps the text of a refused message, with what was typed meanwhile', async () => {
    const { server, root } = await start();
    server.refuse = true;
    let answer = () => {};
    server.pending = new Promise((resolve) => (answer = resolve));
    type(root, 'My order is late');
    root.querySelector<HTMLElement>('[data-testid="omni-widget-send"]')!.click();
    type(root, 'Number 17');
    answer();
    await vi.waitFor(() => expect(root.querySelector('[data-testid="omni-widget-error"]')).not.toBeNull());
    expect(input(root).value).toBe('My order is late\nNumber 17');

    server.refuse = false;
    root.querySelector<HTMLElement>('[data-testid="omni-widget-send"]')!.click();
    await vi.waitFor(() => expect(bubbles(root)).toContain('My order is late\nNumber 17'));
    expect(input(root).value).toBe('');
  });
});
