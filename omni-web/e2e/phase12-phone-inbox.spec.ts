/** The inbox at 375 px: one pane at a time, everything inside the screen, in English and Arabic. */
import { expect, test, type Page } from '@playwright/test';
import { seedEditor } from './support/flowEditor';

const AT = '2026-12-26T12:00:00Z';
const SHOTS = process.env.E2E_SHOTS;

const conversation = {
  id: 501, display_id: 42, status: 'open', snoozed_until: null, priority: 'high', unread_count: 2, can_reply: true, is_bot_handled: false,
  created_at: AT, last_activity_at: AT, waiting_since: null, can_join: false, can_write: true, can_whisper: true, is_assignee: true,
  requires_join: false, read_only: false, investigate_mode: false, last_event_id: null, social_comments: [], queue_entry: null,
  channel: { id: 10, inbox_id: 101, name: 'Acme WhatsApp', kind: 'whatsapp_cloud' },
  workgroup: { id: 1, name: 'Acme VIP Support', priority: 1 }, assignee: { id: 1, name: 'Demo User', initials: 'DU' },
  labels: [{ id: 1, title: 'Billing', slug: 'billing', color: '#3B82F6', position: 1 }], sentiment: null, from_ad: false,
  contact: {
    id: 77, name: 'Layla Hassan Abdelrahman', email: 'layla.hassan@example.test', phone_number: '+15550101001', initials: 'LH', tags: ['vip'],
    gender: null, age: null, preferred_language: 'ar', country: 'Egypt', location: null, custom_attributes: {}, metadata: {},
  },
  last_message: { id: 2, content: 'Where is my order, please?', has_attachment: false, message_type: 'incoming', created_at: AT },
};

const message = (id: number, type: 'incoming' | 'outgoing', content: string) => ({
  id, conversation_id: 501, content, message_type: type, mode: 'message', private: false, status: 'sent', external_error: null,
  sender_type: type === 'incoming' ? 'Contact' : 'User', sender_id: 5, sender_name: 'Demo', sender_initials: 'D', content_attributes: {},
  template_params: null, attachments: [], created_at: AT,
});

async function openInbox(page: Page, locale: 'en' | 'ar') {
  await page.routeWebSocket(/\/cable$/, () => undefined);
  await seedEditor(page, {}, locale);
  const empty = { labels: [], workgroups: [], channels: [], canned_responses: [{ id: 1, short_code: 'hello', content: 'Hello! How can I help you with your order today?' }], members: [], sessions: [], attachments: [], tickets: [], mentions: [] };
  await page.route(/\/api\/omni\/v1\/(?!me$)/, (route) => route.fulfill({ json: empty }));
  await page.route('**/api/omni/v1/inbox/conversations**', (route) => {
    const path = new URL(route.request().url()).pathname.split('/inbox/conversations')[1];
    if (path === '') {
      const counts = { all: 1, my_assigned: 1, all_assigned: 1, my_snoozed: 0, all_snoozed: 0, unassigned: 0, my_resolved: 0, all_resolved: 0, with_bot: 0 };
      return route.fulfill({
        json: {
          conversations: [conversation],
          meta: { total: 1, page: 1, per_page: 50, scope: 'my_assigned', scope_counts: counts, history_cutoff_at: null, show_all_filters: true,
            show_metadata: true, show_aggregated_sessions: true, filtered_by_assigned: false },
        },
      });
    }
    if (path === '/501') {
      const messages = [message(1, 'incoming', 'Where is my order, please?'), message(2, 'outgoing', 'I am checking it now. One moment.')];
      return route.fulfill({ json: { conversation, messages, events: [] } });
    }
    return route.fulfill({ json: empty });
  });
  await page.goto('service-desk/inbox');
}

/** Nothing sticks out of the screen, except what a scroller of its own holds. */
async function expectInside(page: Page) {
  const outside = await page.evaluate(() => {
    const scrolls = (el: Element | null): boolean =>
      el !== null && (/(auto|scroll)/.test(getComputedStyle(el).overflowX) || scrolls(el.parentElement));
    return Array.from(document.querySelectorAll('[data-testid="unified-inbox-view"] *'))
      .filter((el) => el.checkVisibility({ visibilityProperty: true }) && !scrolls(el.parentElement))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 1 && (box.left < -1 || box.right > window.innerWidth + 1);
      })
      .map((el) => el.getAttribute('data-testid') ?? el.outerHTML.slice(0, 120));
  });
  expect(outside).toEqual([]);
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

for (const locale of ['en', 'ar'] as const) {
  test(`one pane at a time, with a way back (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openInbox(page, locale);
    const list = page.getByTestId('inbox-conversation-list');
    const header = page.getByTestId('inbox-conversation-header');
    const details = page.getByTestId('inbox-customer360-panel');
    const back = page.getByRole('button', { name: locale === 'ar' ? 'رجوع' : 'Back', exact: true });

    await expect(page.getByTestId('conversation-item-501')).toBeVisible();
    await expect(header).toBeHidden();
    await expect(details).toBeHidden();
    await expectInside(page);
    await shot(page, `${locale}-1-list`);

    await page.getByTestId('conversation-item-501').click();
    await expect(header).toBeVisible();
    await expect(list).toBeHidden();
    await expect(page.getByTestId('composer-send-btn')).toBeInViewport({ ratio: 1 });
    await expect(page.getByText('I am checking it now. One moment.')).toBeInViewport({ ratio: 1 });
    await expectInside(page);
    await shot(page, `${locale}-2-conversation`);

    for (const [button, menu] of [
      ['btn-snooze-menu', 'snooze-dropdown'],
      ['btn-resolve-dropdown', 'resolve-dropdown-menu'],
      ['btn-conv-more', 'conv-more-menu'],
      ['conv-add-label-btn', 'conv-labels-popover'],
      ['composer-emoji-btn', null],
    ] as const) {
      await page.getByTestId(button).click();
      if (menu) await expect(page.getByTestId(menu)).toBeInViewport({ ratio: 1 });
      await expectInside(page);
      await page.getByTestId(button).click();
    }

    await page.getByTestId('composer-textarea').fill('/');
    await expect(page.getByTestId('canned-autocomplete-popup')).toBeInViewport({ ratio: 1 });
    await expectInside(page);
    await page.getByTestId('composer-textarea').fill('');

    await page.getByTestId('inbox-open-details').click();
    await expect(details).toBeVisible();
    await expect(header).toBeHidden();
    await expectInside(page);
    await shot(page, `${locale}-3-details`);

    await back.click();
    await expect(header).toBeVisible();
    await back.click();
    await expect(page.getByTestId('conversation-item-501')).toBeVisible();
    await expect(header).toBeHidden();

    // The Back key of the phone does the same.
    await page.getByTestId('conversation-item-501').click();
    await page.getByTestId('inbox-open-details').click();
    await expect(details).toBeVisible();
    await page.goBack();
    await expect(header).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('conversation-item-501')).toBeVisible();
    await expect(page).toHaveURL(/service-desk\/inbox$/);
  });
}

test('a wide screen keeps the three panes beside each other', async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 864 });
  await openInbox(page, 'en');
  await expect(page.getByTestId('inbox-conversation-header')).toBeVisible();
  await expect(page.getByTestId('inbox-conversation-list')).toBeVisible();
  await expect(page.getByTestId('inbox-customer360-panel')).toBeVisible();
  await expect(page.getByTestId('inbox-open-details')).toBeHidden();
  await expectInside(page);
  await shot(page, 'en-wide');
});
