import { vi } from 'vitest';
import { useAuthStore } from '@/stores/auth.store';

/** Shared fetch mock for the Phase 7 screen tests: every request is recorded with its signal. */
export interface Call {
  url: URL;
  method: string;
  body: unknown;
  signal: AbortSignal | null;
}
export type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

export function json(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** `fallback` answers what `handler` leaves (undefined); anything else gets `{ok: true}`. */
export function mockFetch(handler: Handler, fallback?: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      signal: init?.signal ?? null,
    };
    calls.push(call);
    const answer = (await handler(call)) ?? (fallback ? await fallback(call) : undefined);
    return answer ?? json({ ok: true });
  });
  return calls;
}

export const callsTo = (calls: Call[], method: string, path: string): Call[] =>
  calls.filter((c) => c.method === method && c.url.pathname === path);

export function seed(role: 'admin' | 'supervisor' | 'agent' = 'admin', timezone: string | undefined = 'Africa/Cairo') {
  useAuthStore.setState({
    accessToken: 'jwt-p7ui',
    initialized: true,
    isAuthenticated: true,
    role,
    selectedWorkspaceId: 100,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Demo User',
      email: 'demo@demo.local',
      initials: 'DU',
      role,
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo', timezone },
  });
}
