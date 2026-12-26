import { growingDelay, renewSignIn } from '@/app/renewSignIn';
import { useAuthStore } from '@/stores/auth.store';

const ANSWER_EXPECTED_MS = 20_000;

interface Frame {
  type?: string;
  message?: { event?: string; data?: Record<string, unknown> };
}

interface RoomSubscription {
  open: () => void;
  /** Asks the server for something. Nothing is sent while the stream does not run. */
  say: (action: string, data: Record<string, unknown>) => void;
  receive: (raw: unknown) => void;
  stop: () => void;
}

function roomIdentifier(only?: 'state'): string | null {
  const { user, activeWorkspace, accessToken } = useAuthStore.getState();
  if (!user?.pubsub_token || !user.chatwoot_user_id || !activeWorkspace?.id || !accessToken) return null;
  return JSON.stringify({
    channel: 'RoomChannel',
    pubsub_token: user.pubsub_token,
    user_id: user.chatwoot_user_id,
    account_id: activeWorkspace.id,
    ...(only ? { only } : {}),
  });
}

/**
 * Keeps one RoomChannel subscription on an open socket. The server asks for the login token, confirms
 * when the stream runs, and rejects when the token ended or cannot be checked: then the login is renewed
 * and the subscription asked for again. The token is sent as data, never in the identifier: that is logged.
 * `onLive(true)`: events may have been missed before this moment, so read again.
 * `only: 'state'`: the person's own state and nothing about conversations.
 */
export function followRoom(
  ws: WebSocket,
  onEvent: (event: string, data: Record<string, unknown>) => void,
  onLive: (live: boolean) => void,
  only?: 'state'
): RoomSubscription {
  let identifier: string | null = null;
  let sentToken: string | null = null;
  let live = false;
  let failures = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const subscribe = (): void => {
    if (stopped || identifier || ws.readyState !== WebSocket.OPEN) return;
    identifier = roomIdentifier(only);
    if (!identifier) return;
    ws.send(JSON.stringify({ command: 'subscribe', identifier }));
    clearTimeout(timer);
    // No answer at all: the store opens a new socket when this one closes.
    timer = setTimeout(() => ws.close(), ANSWER_EXPECTED_MS);
  };

  const giveToken = (): void => {
    const token = useAuthStore.getState().accessToken;
    if (!identifier || !token || token === sentToken) return;
    sentToken = token;
    ws.send(JSON.stringify({ command: 'message', identifier, data: JSON.stringify({ action: 'sign_in', token }) }));
  };

  const tryAgainLater = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void renewSignIn().then((renewed) => {
        if (stopped || identifier) return;
        if (renewed) subscribe();
        else tryAgainLater();
      });
    }, growingDelay(failures));
    failures += 1;
  };

  const confirmed = (): void => {
    clearTimeout(timer);
    failures = 0;
    live = true;
    onLive(true);
    giveToken(); // Only when it was renewed since the server asked.
  };

  const rejected = (): void => {
    identifier = null;
    sentToken = null;
    live = false;
    onLive(false);
    tryAgainLater();
  };

  const stopWatch = useAuthStore.subscribe((state, prev) => {
    if (state.accessToken === prev.accessToken) return;
    if (live) giveToken();
    else subscribe();
  });

  return {
    open: subscribe,
    say: (action, data) => {
      if (live && identifier) ws.send(JSON.stringify({ command: 'message', identifier, data: JSON.stringify({ ...data, action }) }));
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      stopWatch();
    },
    receive: (raw) => {
      let frame: Frame;
      try {
        frame = JSON.parse(String(raw)) as Frame;
      } catch {
        return; // Ignore malformed ActionCable frame
      }
      if (frame.type === 'confirm_subscription') confirmed();
      else if (frame.type === 'reject_subscription') rejected();
      else if (frame.message?.event === 'room.token_needed') giveToken();
      else if (frame.message?.event) onEvent(frame.message.event, frame.message.data || {});
    },
  };
}
