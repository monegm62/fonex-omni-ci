/** Speed review 2026-12-26: a busy company must not make every agent ask for the list again. */
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { seedEditor } from './support/flowEditor';

const START = Date.parse('2026-12-26T12:00:00Z');

const row = (id: number, name: string, seconds: number, text: string) => ({
  id, display_id: id, status: 'open', snoozed_until: null, priority: null, unread_count: 0, can_reply: true, is_bot_handled: false,
  created_at: '2026-12-26T09:00:00Z', last_activity_at: new Date(START + seconds * 1000).toISOString(),
  activity_us: (START + seconds * 1000) * 1000, read_us: (START + seconds * 1000) * 1000, waiting_since: null as string | null,
  channel: { id: 10, inbox_id: 101, name: 'Acme Webchat', kind: 'webchat' }, workgroup: null,
  assignee: { id: 1, name: 'Demo User', initials: 'DU' }, labels: [], sentiment: null, from_ad: false,
  contact: { id: id + 500, name, email: null, phone_number: null, initials: 'DC', tags: [], custom_attributes: {}, metadata: {} },
  last_message: { id, content: text, has_attachment: false, message_type: 'incoming', created_at: '2026-12-26T11:00:00Z' },
});

const message = (id: number, conversation: number, content: string, seconds: number) => ({
  id, conversation_id: conversation, content, message_type: 'incoming', mode: 'message', private: false, status: 'sent', external_error: null,
  sender_type: 'Contact', sender_id: 5, sender_name: 'Demo', sender_initials: 'D', content_attributes: {}, template_params: null, attachments: [],
  created_at: new Date(START + seconds * 1000).toISOString(),
});

async function openInbox(page: Page, locale: 'en' | 'ar') {
  const rows = [row(501, 'Demo First', 30, 'first text'), row(502, 'Demo Second', 20, 'second text'), row(503, 'Demo Third', 10, 'third text')];
  const asked = { list: 0, chat: 0 };
  const sockets: Array<{ ws: WebSocketRoute; identifier: string }> = [];
  // The reload after the connection comes after a random delay; here always the shortest.
  await page.addInitScript(() => { Math.random = () => 0; });
  await page.routeWebSocket(/\/cable$/, (ws) => {
    ws.onMessage((raw) => {
      const frame = JSON.parse(String(raw)) as { command: string; identifier: string };
      const answer = (body: object) => ws.send(JSON.stringify({ identifier: frame.identifier, ...body }));
      if (frame.command === 'subscribe') {
        if (!frame.identifier.includes('"only"')) sockets.push({ ws, identifier: frame.identifier });
        answer({ message: { event: 'room.token_needed', data: {} } });
        answer({ type: 'confirm_subscription' });
      }
    });
  });
  await seedEditor(page, {}, locale);
  await page.route('**/api/omni/v1/**', (route) =>
    route.fulfill({ json: { labels: [], workgroups: [], channels: [], canned_responses: [], members: [], sessions: [], attachments: [], tickets: [], mentions: [] } }));
  await page.route('**/api/omni/v1/me', (route) =>
    route.fulfill({
      json: {
        user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role: 'admin', preferred_locale: locale, pubsub_token: 'e2e-room' },
        role: 'admin', permissions: { home: true, service_desk: true, setup: true },
        active_workspace: { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: locale, timezone: 'UTC' },
        workspaces: [{ id: 1, name: 'Acme Demo', role: 'admin', logo_url: null }],
        branding: { product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296', logo_url: null, workspace_logo_url: null, workspace_website: null },
      },
    }));
  await page.route('**/api/omni/v1/inbox/conversations**', (route) => {
    const path = new URL(route.request().url()).pathname.split('/inbox/conversations')[1];
    if (path === '') {
      asked.list += 1;
      const counts = { all: 9, my_assigned: 3, all_assigned: 5, my_snoozed: 0, all_snoozed: 0, unassigned: 4, my_resolved: 0, all_resolved: 0, with_bot: 0 };
      return route.fulfill({ json: { conversations: rows, meta: { total: 3, page: 1, per_page: 50, scope: 'my_assigned', scope_counts: counts, history_cutoff_at: null,
        show_all_filters: true, show_metadata: true, show_aggregated_sessions: true, filtered_by_assigned: false, listed_us: START * 1000, counted_us: START * 1000 } } });
    }
    const id = Number(path.slice(1));
    if (!id) return route.fulfill({ json: {} });
    asked.chat += 1;
    const conversation = { ...rows.find((item) => item.id === id), can_write: true, is_assignee: true, read_only: false, last_event_id: null, social_comments: [], queue_entry: null };
    return route.fulfill({ json: { conversation, messages: [message(1, id, 'first text', 0)], events: [] } });
  });
  await page.goto('service-desk/inbox');
  await expect(page.getByTestId('conversation-item-501')).toBeVisible();
  // One request to open the page and one when the live connection stands.
  await expect.poll(() => asked.list).toBe(2);
  await expect.poll(() => sockets.length).toBe(1);
  const send = (event: string, data: object) =>
    sockets[0].ws.send(JSON.stringify({ identifier: sockets[0].identifier, message: { event, data } }));
  const order = () => page.getByTestId(/^conversation-item-/).evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')!.slice(18)));
  return { asked, send, order };
}

for (const locale of ['en', 'ar'] as const) {
  test(`a new message moves the chat to the top without a request to the list (${locale})`, async ({ page }) => {
    const { asked, send, order } = await openInbox(page, locale);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    expect(await order()).toEqual(['501', '502', '503']);
    const before = { ...asked };

    const third = { ...row(503, 'Demo Third', 60, locale === 'ar' ? 'أين طلبي؟' : 'Where is my order?'), unread_count: 1, waiting_since: '2026-12-26T12:01:00Z' };
    send('message.created', { id: 77, conversation_id: 503, message_type: 0, content: 'x', message: message(77, 503, 'x', 60), last_event_id: null, row: third });
    await expect.poll(order).toEqual(['503', '501', '502']);
    await expect(page.getByTestId('conversation-item-503')).toContainText(third.last_message.content);
    await expect(page.getByTestId('unread-count-503')).toHaveText('1');

    // The open chat takes its message from the event.
    const words = locale === 'ar' ? 'شكرًا لكم' : 'Thank you all';
    send('message.created', { id: 78, conversation_id: 501, message_type: 0, content: words, message: message(78, 501, words, 90), last_event_id: null, row: row(501, 'Demo First', 90, words) });
    await expect.poll(order).toEqual(['501', '503', '502']);
    await expect(page.getByText(words)).toHaveCount(2);

    // Given to a colleague: it leaves the list and the numbers follow.
    const state = { status: 'open', assignee_id: 1, bot: false, labels: [], activity_us: (START + 20_000) * 1000 };
    send('conversation.updated', { id: 502, row: { ...row(502, 'Demo Second', 100, 'second text'), assignee: { id: 9, name: 'Colleague', initials: 'C' } },
      change: { was: state, now: { ...state, assignee_id: 9 }, at: START * 1000 + 1 } });
    await expect.poll(order).toEqual(['501', '503']);
    await expect(page.getByTestId('inbox-total-badge')).toHaveText('2');
    await expect(page.getByTestId('inbox-scope-select').locator('option').first()).toContainText('(2)');

    await page.waitForTimeout(3_000);
    expect(asked).toEqual(before);
  });
}
