import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';

/**
 * Review of phases 4-6, Must fix 1: the monitor socket must follow the
 * renewed login token, say "not live" until the server confirms the
 * subscription, keep reconnecting, and poll while it is not live.
 */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  sent: Array<{ command: string; identifier: string }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as { command: string; identifier: string });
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
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  /** Server drops the connection (not a client close). */
  drop(): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }
}

function tokenOf(identifier: string): string {
  return (JSON.parse(identifier) as { token: string }).token;
}

function lastSocket(): FakeSocket {
  const sock = FakeSocket.instances[FakeSocket.instances.length - 1];
  if (!sock) throw new Error('no socket');
  return sock;
}

describe('Realtime Monitor live state (review 4-6, Must fix 1)', () => {
  let refreshSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    useAuthStore.setState({
      accessToken: 'tok-1',
      activeWorkspace: {
        id: 100,
        name: 'Acme Demo',
        logo_url: null,
        website: null,
        default_locale: 'en',
        timezone: 'UTC',
      },
    });
    refreshSpy = vi.fn().mockResolvedValue(undefined);
    useMonitorStore.setState({ refreshAll: refreshSpy });
  });

  afterEach(() => {
    useMonitorStore.getState().disconnectMonitorCable();
    useMonitorStore.getState().reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is live only after the server confirms the subscription', () => {
    useMonitorStore.getState().connectMonitorCable();
    const sock = lastSocket();
    sock.open();
    expect(useMonitorStore.getState().wsConnected).toBe(false);
    expect(sock.sent[0]?.command).toBe('subscribe');
    sock.receive({ type: 'confirm_subscription', identifier: sock.sent[0]?.identifier });
    expect(useMonitorStore.getState().wsConnected).toBe(true);
  });

  it('subscribes again with the renewed token when the login token changes', () => {
    useMonitorStore.getState().connectMonitorCable();
    const sock = lastSocket();
    sock.open();
    sock.receive({ type: 'confirm_subscription' });

    useAuthStore.setState({ accessToken: 'tok-2' });

    const [first, unsub, resub] = sock.sent;
    expect(unsub?.command).toBe('unsubscribe');
    expect(unsub?.identifier).toBe(first?.identifier);
    expect(resub?.command).toBe('subscribe');
    expect(tokenOf(resub?.identifier ?? '{}')).toBe('tok-2');
    expect(useMonitorStore.getState().wsConnected).toBe(false);
    sock.receive({ type: 'confirm_subscription' });
    expect(useMonitorStore.getState().wsConnected).toBe(true);
  });

  it('shows not live and re-subscribes when the server says the token expired', () => {
    useMonitorStore.getState().connectMonitorCable();
    const sock = lastSocket();
    sock.open();
    sock.receive({ type: 'confirm_subscription' });
    useAuthStore.setState({ accessToken: 'tok-3' }, false);
    sock.sent = [];

    sock.receive({ message: { event: 'monitor.reauth_required', data: {} } });

    expect(useMonitorStore.getState().wsConnected).toBe(false);
    expect(sock.sent.map((frame) => frame.command)).toEqual(['unsubscribe', 'subscribe']);
    expect(tokenOf(sock.sent[1]?.identifier ?? '{}')).toBe('tok-3');
  });

  it('keeps reconnecting after many failures, at most every 30 seconds', async () => {
    useMonitorStore.getState().connectMonitorCable();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      lastSocket().drop();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(FakeSocket.instances).toHaveLength(9);
  });

  it('polls every 30 seconds while not live and stops polling once live', async () => {
    useMonitorStore.getState().connectMonitorCable();
    const sock = lastSocket();
    sock.open();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    sock.receive({ type: 'confirm_subscription' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    useMonitorStore.getState().disconnectMonitorCable();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('refetches the rows when the server changes the stream scope (Must fix 2)', async () => {
    useMonitorStore.getState().handleCableEvent('monitor.scope_changed', { restricted: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('refetches the rows when a reconnect is confirmed after an outage', () => {
    useMonitorStore.getState().connectMonitorCable();
    const first = lastSocket();
    first.open();
    first.receive({ type: 'confirm_subscription' });
    expect(refreshSpy).not.toHaveBeenCalled();

    first.drop();
    vi.advanceTimersByTime(1500);
    const second = lastSocket();
    expect(second).not.toBe(first);
    second.open();
    second.receive({ type: 'confirm_subscription' });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });
});
