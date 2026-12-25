import type { CsatChoice, PublicWidgetConfig, WidgetMessage, WidgetSessionResponse } from './types';

export class OmniWidgetClient {
  private readonly baseUrl: string;
  private readonly websiteToken: string;

  constructor(baseUrl: string, websiteToken: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.websiteToken = websiteToken;
  }

  async fetchConfig(): Promise<PublicWidgetConfig> {
    const res = await fetch(`${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}/config`);
    if (!res.ok) {
      throw new Error(`Failed to load widget config (${res.status})`);
    }
    return (await res.json()) as PublicWidgetConfig;
  }

  async createSession(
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
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (existingSessionToken) {
      headers.Authorization = `Bearer ${existingSessionToken}`;
    }
    const res = await fetch(`${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Failed to create widget session (${res.status})`);
    }
    return (await res.json()) as WidgetSessionResponse;
  }

  async fetchMessages(sessionToken: string): Promise<WidgetMessage[]> {
    const res = await fetch(`${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}/messages`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch widget messages (${res.status})`);
    }
    const body = (await res.json()) as { messages: WidgetMessage[] };
    return body.messages ?? [];
  }

  async sendMessage(
    sessionToken: string,
    params: { content: string; locale?: string; attachment?: File | null },
  ): Promise<WidgetMessage> {
    const url = `${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}/messages`;
    let res: Response;
    if (params.attachment) {
      const form = new FormData();
      form.append('content', params.content);
      if (params.locale) form.append('locale', params.locale);
      form.append('attachment', params.attachment);
      res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}` },
        body: form,
      });
    } else {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ content: params.content, locale: params.locale }),
      });
    }

    if (!res.ok) {
      throw new Error(`Failed to send widget message (${res.status})`);
    }
    const body = (await res.json()) as { message: WidgetMessage };
    return body.message;
  }

  async answerCsat(
    sessionToken: string,
    messageId: number | string,
    rating: CsatChoice,
    comment?: string,
  ): Promise<WidgetMessage> {
    const res = await fetch(
      `${this.baseUrl}/api/omni/v1/widget/${encodeURIComponent(this.websiteToken)}/csat/${encodeURIComponent(String(messageId))}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, comment }),
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to send rating (${res.status})`);
    }
    return ((await res.json()) as { message: WidgetMessage }).message;
  }

  connectCable(pubsubToken: string, onMessage: (msg: WidgetMessage) => void): () => void {
    if (typeof WebSocket === 'undefined' || !pubsubToken) {
      return () => undefined;
    }
    const wsUrl = `${this.baseUrl.replace(/^http/i, 'ws')}/cable`;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(wsUrl);
      const identifier = JSON.stringify({ channel: 'RoomChannel', pubsub_token: pubsubToken });
      ws.addEventListener('open', () => {
        ws?.send(JSON.stringify({ command: 'subscribe', identifier }));
      });
      ws.addEventListener('message', (evt) => {
        try {
          const frame = JSON.parse(String(evt.data)) as {
            message?: { event?: string; data?: WidgetMessage };
          };
          if (frame.message?.event === 'message.created' && frame.message.data) {
            onMessage(frame.message.data);
          }
        } catch {
          // Ignore non-JSON heartbeat pings
        }
      });
    } catch {
      return () => undefined;
    }
    return () => {
      try {
        ws?.close();
      } catch {
        // Ignore close errors
      }
    };
  }
}
