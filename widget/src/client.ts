import { growingDelay } from './delay';
import type { CsatChoice, PublicWidgetConfig, WidgetMessage, WidgetSessionResponse } from './types';

const ANSWER_LIMIT_MS = 20_000;
const FILE_LIMIT_MS = 180_000;
const SEND_RETRIES = 2;
const SILENCE_MS = 15_000;
// A connection that lasted this long was a good one: the next delay starts short again.
const STABLE_MS = 30_000;

class RefusedError extends Error {
  constructor(readonly status: number) {
    super(`Web chat request refused (${status})`);
  }
}

function post(body: unknown, sessionToken?: string): RequestInit {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  return { method: 'POST', headers, body: JSON.stringify(body) };
}

export class OmniWidgetClient {
  private readonly baseUrl: string;
  private readonly websiteToken: string;

  constructor(baseUrl: string, websiteToken: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.websiteToken = websiteToken;
  }

  fetchConfig(): Promise<PublicWidgetConfig> {
    return this.request('/config');
  }

  createSession(
    payload: {
      identifier?: string;
      identifier_hash?: string;
      name?: string;
      email?: string;
      phone_number?: string;
      locale?: string;
    },
    existingSessionToken?: string,
  ): Promise<WidgetSessionResponse> {
    return this.request('/sessions', post(payload, existingSessionToken));
  }

  async fetchMessages(sessionToken: string): Promise<WidgetMessage[]> {
    const body = await this.request<{ messages?: WidgetMessage[] }>('/messages', {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    return body.messages ?? [];
  }

  /** `echoId` is the visitor's own id of the message: sent twice, it is kept once. */
  async sendMessage(
    sessionToken: string,
    params: { content: string; locale?: string; attachment?: File | null; echoId?: string },
  ): Promise<WidgetMessage> {
    const fields = { content: params.content, locale: params.locale, echo_id: params.echoId };
    if (params.attachment) {
      const form = new FormData();
      Object.entries(fields).forEach(([name, value]) => value !== undefined && form.append(name, value));
      form.append('attachment', params.attachment);
      const init = { method: 'POST', headers: { Authorization: `Bearer ${sessionToken}` }, body: form };
      return (await this.request<{ message: WidgetMessage }>('/messages', init, FILE_LIMIT_MS)).message;
    }
    for (let failures = 0; ; failures += 1) {
      try {
        return (await this.request<{ message: WidgetMessage }>('/messages', post(fields, sessionToken))).message;
      } catch (error) {
        // Refused is refused. Without an answer nobody knows, and the id makes another try safe.
        if (!params.echoId || failures === SEND_RETRIES || (error instanceof RefusedError && error.status < 502)) throw error;
        await new Promise((resolve) => setTimeout(resolve, growingDelay(failures, 1_000, 4_000)));
      }
    }
  }

  async answerCsat(
    sessionToken: string,
    messageId: number | string,
    rating: CsatChoice,
    comment?: string,
  ): Promise<WidgetMessage> {
    const path = `/csat/${encodeURIComponent(String(messageId))}`;
    return (await this.request<{ message: WidgetMessage }>(path, post({ rating, comment }, sessionToken))).message;
  }

  /** The chat opens again: the answer is all its messages. */
  async askForAgent(sessionToken: string, messageId: string): Promise<WidgetMessage[]> {
    const path = `/csat/${encodeURIComponent(messageId)}/agent`;
    return (await this.request<{ messages: WidgetMessage[] }>(path, post({}, sessionToken))).messages;
  }

  private async request<T>(path: string, init: RequestInit = {}, limit = ANSWER_LIMIT_MS): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limit);
    try {
      const url = `${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}${path}`;
      const res = await fetch(url, { ...init, signal: controller.signal });
      if (!res.ok) throw new RefusedError(res.status);
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Stays connected until the returned function is called. `onSync` asks for the messages again:
   * after a connection that was not the first, and when the page is shown again.
   */
  connectCable(pubsubToken: string, onMessage: (msg: WidgetMessage) => void, onSync?: () => void): () => void {
    if (typeof WebSocket === 'undefined' || !pubsubToken) {
      return () => undefined;
    }
    const wsUrl = `${this.baseUrl.replace(/^http/i, 'ws')}/cable`;
    const identifier = JSON.stringify({ channel: 'RoomChannel', pubsub_token: pubsubToken });
    let ws: WebSocket | null = null;
    let startedAt = 0;
    let failures = 0;
    let first = true; // The answer that started the chat has just brought the messages.
    let retry: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;

    const drop = (socket: WebSocket) => {
      if (socket !== ws) return;
      ws = null;
      clearTimeout(silence);
      socket.close();
      if (Date.now() - startedAt > STABLE_MS) failures = 0;
      first = false;
      // A restart of the server drops everybody at once.
      retry = setTimeout(connect, growingDelay(failures, 20_000, 60_000));
      failures += 1;
    };

    const connect = () => {
      clearTimeout(retry);
      startedAt = Date.now();
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        return; // The address itself is refused: another try would not help.
      }
      ws = socket;
      // The server sends a ping every 3 seconds. A phone that changes network gets no close event.
      const heard = () => {
        clearTimeout(silence);
        silence = setTimeout(() => drop(socket), SILENCE_MS);
      };
      heard();
      socket.addEventListener('open', () => socket.send(JSON.stringify({ command: 'subscribe', identifier })));
      socket.addEventListener('close', () => drop(socket));
      socket.addEventListener('message', (evt) => {
        if (socket !== ws) return;
        heard();
        const frame = parseFrame(evt.data);
        if (frame?.type === 'confirm_subscription') {
          if (!first) onSync?.();
          first = false;
        }
        if (frame?.message?.event === 'message.created' && frame.message.data) onMessage(frame.message.data);
      });
    };

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (ws) onSync?.();
      else connect();
    };

    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      clearTimeout(retry);
      clearTimeout(silence);
      const socket = ws;
      ws = null;
      socket?.close();
    };
  }
}

interface CableFrame {
  type?: string;
  message?: { event?: string; data?: WidgetMessage };
}

function parseFrame(data: unknown): CableFrame | null {
  try {
    return JSON.parse(String(data)) as CableFrame | null;
  } catch {
    return null;
  }
}
