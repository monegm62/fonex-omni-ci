import { expect, test, type Page } from '@playwright/test';
import { detail, RUN_FAILED, RUN_OK, STEPS } from '../tests/observeFixtures';
import { seedEditor } from './support/flowEditor';

/** A screenshot for review, only when a folder is given. */
async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
}

/** The S7 contract, answered from the same data as the unit tests. */
async function seed(page: Page, { locale = 'en' as 'en' | 'ar', runs = [RUN_OK, RUN_FAILED], draft = {} as unknown } = {}) {
  await seedEditor(page, draft, locale);
  await page.route('**/flows/v1/flow-runs**', (route) => {
    const id = new URL(route.request().url()).pathname.split('/flow-runs/')[1];
    const run = runs.find((r) => r.id === id);
    return route.fulfill({ json: run ? detail(run) : { items: runs, total: runs.length, page: 1, per_page: 20 } });
  });
}

/** Just enough of the inbox to open one conversation's Flows Audit. */
async function seedInbox(page: Page, locale: 'en' | 'ar') {
  await seed(page, { locale });
  const conversation = {
    id: 501, display_id: 1042, status: 'open', priority: null, unread_count: 0, can_reply: true, can_write: true,
    last_activity_at: RUN_OK.started_at, created_at: RUN_OK.started_at,
    channel: { id: 10, inbox_id: 101, name: 'Acme Webchat', kind: 'webchat' },
    workgroup: null, assignee: null, labels: [], social_comments: [], queue_entry: null,
    contact: { id: 701, name: 'Demo Customer', initials: 'DC', tags: [], custom_attributes: {}, metadata: {} },
    last_message: { id: 1, content: 'Where is my order?', message_type: 'incoming', created_at: RUN_OK.started_at },
  };
  const empty = { labels: [], workgroups: [], channels: [], canned_responses: [], members: [], sessions: [], attachments: [], tickets: [] };
  await page.route('**/api/omni/v1/**', (route) => route.fulfill({ json: empty }));
  await page.route('**/api/omni/v1/me', (route) =>
    route.fulfill({
      json: {
        user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role: 'admin', preferred_locale: locale },
        role: 'admin',
        permissions: { home: true, service_desk: true, setup: true },
        active_workspace: { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: locale, timezone: 'UTC' },
        workspaces: [{ id: 1, name: 'Acme Demo', role: 'admin', logo_url: null }],
        branding: { product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296', logo_url: null, workspace_logo_url: null, workspace_website: null },
      },
    }),
  );
  await page.route('**/api/omni/v1/inbox/conversations**', (route) => {
    const path = new URL(route.request().url()).pathname.split('/inbox/conversations')[1];
    if (path === '') {
      const counts = { all: 1, my_assigned: 1, all_assigned: 1, my_snoozed: 0, all_snoozed: 0, unassigned: 0, my_resolved: 0, all_resolved: 0, with_bot: 0 };
      return route.fulfill({ json: { conversations: [conversation], meta: { total: 1, page: 1, per_page: 25, scope: 'my_assigned', scope_counts: counts } } });
    }
    if (path === '/501') return route.fulfill({ json: { conversation, messages: [], events: [] } });
    if (path === '/501/flows-audit') {
      const event = { id: 1, event_type: 'automation_dispatch', summary: 'A flow took the message', occurred_at: RUN_OK.started_at };
      return route.fulfill({ json: { events: [event], queue_history: [], runs: [RUN_FAILED, RUN_OK] } });
    }
    if (path.startsWith('/501/flow-runs/')) return route.fulfill({ json: detail(path.endsWith(RUN_OK.id) ? RUN_OK : RUN_FAILED) });
    return route.fulfill({ json: {} });
  });
}

test.describe('Phase 8 Flows Audit', () => {
  for (const locale of ['en', 'ar'] as const) {
    const ar = locale === 'ar';
    test(`${locale}: list, filters and empty state`, async ({ page }) => {
      await seed(page, { locale });
      await page.goto('setup/automation/flows-audit');
      await expect(page.getByRole('cell', { name: 'Welcome Flow', exact: true })).toBeVisible();
      await page.getByRole('button', { name: ar ? 'تصفية' : 'Filter', exact: true }).click();
      await shot(page, `${locale}-audit-list`);
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr');

      await page.getByRole('button', { name: `${ar ? 'فحص التفاصيل' : 'Inspect Details'} Order Status` }).click();
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByTestId('run-step')).toHaveCount(4);
      await drawer.getByRole('button', { name: `${ar ? 'عرض تفاصيل المكوّن' : 'Show component details'} Get order` }).click();
      await expect(drawer.getByText('••••')).toBeVisible();
      await expect(drawer.locator('pre').first()).toHaveAttribute('dir', 'ltr');
      await shot(page, `${locale}-audit-inspect`);
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();

      await page.route('**/flows/v1/flow-runs**', (route) => route.fulfill({ json: { items: [], total: 0, page: 1, per_page: 20 } }));
      await page.getByRole('button', { name: ar ? 'تحديث' : 'Refresh' }).click();
      await expect(page.getByText(ar ? 'لا توجد بيانات لعرضها بعد' : 'There is no data to show yet')).toBeVisible();
      await shot(page, `${locale}-audit-empty`);
    });
  }
  for (const locale of ['en', 'ar'] as const) {
    const ar = locale === 'ar';
    test(`${locale}: Debug Console and Test in the editor`, async ({ page }) => {
      const step = (id: string, type: string, name: string, x: number) => ({ id, type, name, position: { x, y: 120 }, settings: {} });
      const steps = [step('s', 'start', 'Start', 40), step('v', 'set_variable', 'Greeting', 480)];
      await seed(page, { locale, draft: { steps, edges: [], viewport: { x: 0, y: 0, zoom: 1 } } });
      const sent: unknown[] = [];
      const event = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      // A mocked stream is delivered whole, so the run is already over when it shows.
      await page.route('**/flows/v1/flows/11/debug', (route) => {
        sent.push(route.request().postDataJSON());
        const buttons = [{ title: 'Orders', description: '', payload: 'p1' }];
        return route.fulfill({
          contentType: 'text/event-stream',
          body:
            event('run', { run_id: RUN_OK.id }) +
            event('message', { items: [{ kind: 'quick_replies', text: 'How can we help?', buttons }] }) +
            STEPS.slice(0, 5).map((row) => event('step', row)).join('') +
            event('end', { status: 'completed', reason: 'finished', error_type: null, error_message: null }),
        });
      });
      await page.goto('setup/automation/flows/11/canvas');
      await expect(page.locator('.react-flow__node')).toHaveCount(2);
      await page.getByRole('button', { name: ar ? 'تصحيح الأخطاء' : 'Debug', exact: true }).click();
      const panel = page.getByRole('complementary', { name: ar ? /وحدة|اختبار على/ : /Debug Console|Test on/ });
      await panel.locator('.cm-content').fill('{"orderId": 7}');
      await panel.getByRole('button', { name: ar ? 'بدء' : 'Start', exact: true }).click();
      await expect(panel.getByText('How can we help?')).toBeVisible();
      await expect(panel.getByTestId('run-step')).toHaveCount(2);
      expect(sent).toEqual([{ mode: 'debug', event: { orderId: 7 } }]);
      await shot(page, `${locale}-debug-console`);
      // The panel sits beside the canvas: none of its controls are under it.
      const [canvas, side] = await Promise.all([page.locator('.react-flow').boundingBox(), panel.boundingBox()]);
      expect(ar ? side!.x + side!.width <= canvas!.x + 1 : canvas!.x + canvas!.width <= side!.x + 1).toBe(true);

      // An empty spot of the panel keeps the keys: the flow behind is not touched.
      await page.locator('.react-flow__node').nth(1).click();
      await expect(page.locator('.react-flow__node.selected')).toHaveCount(1);
      await panel.click({ position: { x: 6, y: 600 } });
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+z');
      await expect(page.locator('.react-flow__node')).toHaveCount(2);
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();

      await page.getByRole('button', { name: ar ? 'اختبار على واتساب' : 'Test on WhatsApp' }).click();
      await panel.getByRole('button', { name: ar ? 'بدء' : 'Start', exact: true }).click();
      await expect(panel.getByText('How can we help?')).toBeVisible();
      await expect(panel.getByTestId('run-step')).toHaveCount(0);
      await shot(page, `${locale}-test-preview`);
    });
  }

  test('a narrower window does not break the date or the button of a run onto two lines', async ({ page }) => {
    await seed(page);
    await page.setViewportSize({ width: 1100, height: 864 });
    await page.goto('setup/automation/flows-audit');
    const button = page.getByRole('button', { name: 'Inspect Details Order Status' });
    const lines = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    };
    expect(await button.evaluate(lines)).toBe(1);
    expect(await page.locator('tbody tr').first().locator('td').nth(7).locator('bdi').evaluate(lines)).toBe(1);
  });

  test('the console fits its event box, follows new messages and keeps the keys after Start', async ({ page }) => {
    await seed(page);
    const items = Array.from({ length: 30 }, (_, i) => ({ kind: 'text', text: `Message ${i + 1}` }));
    await page.route('**/flows/v1/flows/11/debug', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: `event: message\ndata: ${JSON.stringify({ items })}\n\n` }),
    );
    await page.goto('setup/automation/flows/11/canvas');
    await page.getByRole('button', { name: 'Debug', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Debug Console' });
    // The editor is as tall as its box: its bottom border is on screen.
    const editor = panel.locator('.cm-editor');
    await expect(editor).toBeVisible();
    const clipped = await editor.evaluate((el) => {
      const own = el.getBoundingClientRect().bottom;
      for (let up = el.parentElement; up && up.tagName !== 'ASIDE'; up = up.parentElement) {
        if (getComputedStyle(up).overflowY !== 'visible' && up.getBoundingClientRect().bottom < own - 0.5) return true;
      }
      return false;
    });
    expect(clipped).toBe(false);
    await panel.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(panel.getByText('Message 30', { exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });

  test('a session of 2,000 steps stays usable', async ({ page }) => {
    await seed(page);
    const rows = Array.from({ length: 2000 }, (_, i) => ({ ...STEPS[4], ordinal: i + 1, step_id: `n${i}`, block_name: `Step ${i + 1}` }));
    await page.route('**/flows/v1/flows/11/debug', (route) =>
      route.fulfill({
        contentType: 'text/event-stream',
        body: rows.map((row) => `event: step\ndata: ${JSON.stringify(row)}\n\n`).join(''),
      }),
    );
    await page.goto('setup/automation/flows/11/canvas');
    await page.getByRole('button', { name: 'Debug', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Debug Console' });
    await panel.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(panel.getByTestId('run-step')).toHaveCount(2000, { timeout: 10_000 });
    const started = Date.now();
    await panel.getByRole('button', { name: 'Show component details Step 2000' }).click();
    await expect(panel.getByText('Output', { exact: true })).toBeVisible();
    console.log(`2,000 steps: a step opened in ${Date.now() - started} ms`);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  for (const locale of ['en', 'ar'] as const) {
    test(`${locale}: the conversation's flows in the Inbox`, async ({ page }) => {
      await seedInbox(page, locale);
      await page.goto('service-desk/inbox');
      await page.getByText('Where is my order?').first().click();
      await page.getByTestId('btn-conv-more').click();
      await page.getByTestId('btn-open-flows-audit').click();
      const drawer = page.getByTestId('drawer-flows-audit');
      await drawer.getByRole('button', { name: /Order Status/ }).click();
      await expect(drawer.getByTestId('run-step')).toHaveCount(4);
      await shot(page, `${locale}-inbox-flows`);
    });
  }

  for (const locale of ['en', 'ar'] as const) {
    test(`${locale}: a supervisor approves a held tool call in the conversation`, async ({ page }) => {
      await seedInbox(page, locale);
      let held: object | null = {
        id: 5, tool_name: 'create_ticket', agent_name: 'Sales', can_decide: true,
        arguments: [{ name: 'subject', value: 'Refund 1001' }, { name: 'description', value: 'Paid twice' }],
      };
      let decisions = 0;
      await page.route('**/ai/v1/runtime/**', (route) => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { approval: held } });
        decisions += 1;
        held = null;
        return route.fulfill({ json: { status: 'reply', delivered: true } });
      });
      await page.goto('service-desk/inbox');
      await page.getByText('Where is my order?').first().click();
      const panel = page.getByTestId('inbox-approval');
      await expect(panel).toContainText('Create ticket');
      await expect(panel.getByRole('term')).toHaveCount(2);
      await shot(page, `${locale}-inbox-approval`);
      await panel.getByRole('button', { name: locale === 'en' ? 'Approve' : 'موافقة', exact: true }).dblclick();
      await expect(panel).toHaveCount(0);
      expect(decisions).toBe(1);
    });
  }
});
