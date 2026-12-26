import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserManager } from 'oidc-client-ts';
import { setOidcManagerForTest } from '@/app/oidc';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { usePresenceStore } from '@/stores/presence.store';

/** Review 2026-12-26, B20: the live stream of a person ends with the login token it was opened with. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  sent: Array<{ command: string; identifier: string; data?: string }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor() {
    FakeSocket.all.push(this);
  }

  static get last(): FakeSocket {
    return FakeSocket.all[FakeSocket.all.length - 1]!;
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as { command: string; identifier: string; data?: string });
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  }

  event(event: string): void {
    this.receive({ message: { event, data: { id: 7 } } });
  }

  confirm(): void {
    this.event('room.token_needed');
    this.receive({ type: 'confirm_subscription' });
  }

  get subscriptions(): number {
    return this.sent.filter((frame) => frame.command === 'subscribe').length;
  }

  get tokens(): string[] {
    return this.sent
      .filter((frame) => frame.command === 'message')
      .map((frame) => (JSON.parse(frame.data!) as { token: string }).token);
  }
}

const seen = vi.fn();
const readAgain = vi.fn().mockResolvedValue(undefined);
const readChat = vi.fn().mockResolvedValue(undefined);
const getUser = vi.fn();
const signinSilent = vi.fn();

const ended = { access_token: 'tok-1', expires_in: -5, expired: true };
const fresh = (token: string) => ({ access_token: token, expires_in: 900, expired: false });

describe.each([
  {
    store: 'inbox',
    name: 'message.created',
    connect: () => useInboxStore.getState().connectCable(),
    disconnect: () => useInboxStore.getState().disconnectCable(),
    connected: () => useInboxStore.getState().cableConnected,
  },
  {
    store: 'presence',
    name: 'omni.agent_state.changed',
    connect: () => usePresenceStore.getState().connectPresenceCable(),
    disconnect: () => usePresenceStore.getState().disconnectPresenceCable(),
    connected: () => usePresenceStore.getState().presenceCableConnected,
  },
])('live stream of the $store store', ({ store, name, connect, disconnect, connected }) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.all = [];
    [seen, readAgain, readChat, getUser, signinSilent].forEach((mock) => mock.mockClear());
    getUser.mockResolvedValue(fresh('tok-1'));
    signinSilent.mockReset();
    setOidcManagerForTest({ getUser, signinSilent } as unknown as UserManager);
    useAuthStore.setState({
      accessToken: 'tok-1',
      user: {
        id: 1,
        chatwoot_user_id: 11,
        name: 'Nadia Agent',
        email: 'nadia@demo.local',
        initials: 'NA',
        role: 'agent',
        preferred_locale: 'en',
        pubsub_token: 'pub-1',
      },
      activeWorkspace: {
        id: 100,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });
    useInboxStore.setState({
      handleCableEvent: seen,
      fetchConversations: readAgain,
      selectConversation: readChat,
      activeConversation: { id: 5 } as never,
    });
    usePresenceStore.setState({ applyRemoteStateEvent: seen, load: readAgain });
    connect();
    FakeSocket.last.open();
  });

  afterEach(() => {
    disconnect();
    setOidcManagerForTest(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives the login token as data when asked, and is connected only when the server confirms', () => {
    const sock = FakeSocket.last;
    expect(sock.tokens).toEqual([]);
    sock.event('room.token_needed');
    expect(sock.tokens).toEqual(['tok-1']);
    expect(sock.sent.map((frame) => frame.identifier).join()).not.toContain('tok-1');
    expect(connected()).toBe(false);

    sock.receive({ type: 'confirm_subscription' });
    expect(connected()).toBe(true);
    sock.event(name);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('gives each renewed token to the running stream, without a second subscription', () => {
    const sock = FakeSocket.last;
    sock.confirm();
    useAuthStore.setState({ accessToken: 'tok-2' });
    expect(sock.tokens).toEqual(['tok-1', 'tok-2']);
    expect(sock.subscriptions).toBe(1);
  });

  it('comes back after sleep: the token had ended, and two renewals fail before one works', async () => {
    FakeSocket.last.confirm();
    await vi.advanceTimersByTimeAsync(1_000);
    readAgain.mockClear();
    readChat.mockClear();
    FakeSocket.last.close();
    expect(connected()).toBe(false);

    getUser.mockResolvedValue(ended);
    signinSilent
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(fresh('tok-2'));
    await vi.advanceTimersByTimeAsync(2_000);
    const sock = FakeSocket.last;
    expect(FakeSocket.all).toHaveLength(2);
    sock.open();
    sock.event('room.token_needed');
    sock.receive({ type: 'reject_subscription' });
    expect(connected()).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(signinSilent).toHaveBeenCalledTimes(3);
    expect(sock.subscriptions).toBe(2);
    sock.confirm();
    expect(sock.tokens).toEqual(['tok-1', 'tok-2']);
    expect(connected()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readAgain).toHaveBeenCalledTimes(1);
    expect(readChat).toHaveBeenCalledTimes(store === 'inbox' ? 1 : 0);
  });

  it('keeps asking, more and more slowly, while the server cannot check a good token', async () => {
    const sock = FakeSocket.last;
    const waits: number[] = [];
    for (let refusal = 0; refusal < 9; refusal += 1) {
      sock.event('room.token_needed');
      sock.receive({ type: 'reject_subscription' });
      const asked = sock.subscriptions;
      let waited = 0;
      while (sock.subscriptions === asked && waited < 61_000) {
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      waits.push(waited);
    }
    expect(waits[0]).toBeLessThanOrEqual(1_000);
    expect(waits[3]).toBeGreaterThanOrEqual(4_000);
    expect(waits[8]).toBeGreaterThanOrEqual(30_000);
    expect(waits[8]).toBeLessThanOrEqual(60_000);
    expect(signinSilent).not.toHaveBeenCalled();
    sock.confirm();
    expect(connected()).toBe(true);
  });

  it('opens a new socket when the server gives no answer', async () => {
    await vi.advanceTimersByTimeAsync(22_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('stops when it is closed, and ignores broken frames', async () => {
    const sock = FakeSocket.last;
    sock.receive('{');
    sock.receive({ type: 'ping' });
    sock.receive({ type: 'reject_subscription' });
    disconnect();
    useAuthStore.setState({ accessToken: 'tok-3' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sock.subscriptions).toBe(1);
    expect(sock.tokens).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
  });
});
