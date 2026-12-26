import { expect, test, type Page } from '@playwright/test';
import { seedEditor } from './support/flowEditor';

const NOW = '2026-12-22T09:00:00Z';
const CODE = "const order = await functions.find_customer({ phone: args.phone });\nreturn { order: args.order_id, name: order.name };";

interface Fn {
  id: number;
  name: string;
  description: string;
  params_schema: unknown;
  call_function: string;
  updated_at: string;
}

const FUNCTIONS: Fn[] = [
  {
    id: 3,
    name: 'lookup_order',
    description: 'Finds an order by its number',
    params_schema: { type: 'object', properties: { order_id: { type: 'integer' }, phone: { type: 'string' } }, required: ['order_id'] },
    call_function: CODE,
    updated_at: NOW,
  },
  { id: 4, name: 'find_customer', description: 'Finds a customer by phone', params_schema: { type: 'object', properties: {} }, call_function: 'return {};', updated_at: NOW },
];

/** A screenshot for review, only when a folder is given. */
async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
}

async function seed(page: Page, { functions = FUNCTIONS, locale = 'en' as 'en' | 'ar' } = {}) {
  await seedEditor(page, {}, locale);
  const server = { functions: [...functions], sandbox: true };
  await page.route('**/flows/v1/functions**', (route) => {
    const request = route.request();
    const [, id, action] = new URL(request.url()).pathname.replace('/flows/v1/', '').split('/');
    const method = request.method();
    const found = server.functions.find((f) => f.id === Number(id));
    const inUse = { error: 'function_in_use', message: 'Flows use this function', flows: [{ id: 11, name: 'Welcome Flow' }] };
    if (action === 'run') {
      return server.sandbox
        ? route.fulfill({ json: { result: { order: 1042, name: 'Demo Customer' }, logs: ['looked up order 1042'] } })
        : route.fulfill({ status: 503, json: { error: 'code_unavailable', message: 'The code sandbox is not available', logs: [] } });
    }
    if (method === 'DELETE') {
      if (found?.name === 'find_customer') return route.fulfill({ status: 409, json: inUse });
      server.functions = server.functions.filter((f) => f !== found);
      return route.fulfill({ status: 204, body: '' });
    }
    if (method === 'POST' || method === 'PUT') {
      const input = request.postDataJSON() as Omit<Fn, 'id' | 'updated_at'>;
      if (found && found.name === 'find_customer' && input.name !== found.name) return route.fulfill({ status: 409, json: inUse });
      const saved = { ...input, id: found?.id ?? 9, updated_at: NOW };
      server.functions = [...server.functions.filter((f) => f.id !== saved.id), saved];
      return route.fulfill({ status: found ? 200 : 201, json: saved });
    }
    if (id) return found ? route.fulfill({ json: found }) : route.fulfill({ status: 404, json: { error: 'not_found' } });
    return route.fulfill({ json: { items: server.functions, total: server.functions.length, page: 1, per_page: 50 } });
  });
  return server;
}

test.describe('Phase 8 Functions', () => {
  test('create, test run, and a sandbox that is down does not block saving', async ({ page }) => {
    const server = await seed(page, { functions: [] });
    await page.goto('setup/automation/functions');
    await expect(page.getByText('There are no functions yet')).toBeVisible();
    await shot(page, 'en-functions-empty');

    await page.getByRole('link', { name: 'Create New Function' }).click();
    await expect(page.getByRole('textbox', { name: 'Call Function' })).toBeVisible();
    await shot(page, 'en-function-new');
    await page.getByRole('textbox', { name: 'Function Name' }).fill('lookup_order');
    await page.getByRole('textbox', { name: 'Description' }).fill('Finds an order by its number');
    // The real editor, in its own chunk.
    await page.getByRole('textbox', { name: 'Call Function' }).click();
    await page.keyboard.insertText('return args;');
    await expect(page.getByRole('button', { name: 'Test', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/functions\/9$/);
    await expect(page.getByRole('textbox', { name: 'Call Function' })).toContainText('return args;');

    server.sandbox = false;
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Code cannot run right now');
    await page.getByRole('textbox', { name: 'Description' }).fill('Order lookup');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Function saved successfully').last()).toBeVisible();
    expect(server.functions[0].description).toBe('Order lookup');
  });

  test('list, refused delete and rename with links, run with arguments', async ({ page }) => {
    await seed(page);
    await page.goto('setup/automation/functions');
    await expect(page.getByRole('cell', { name: 'lookup_order', exact: true })).toBeVisible();
    await shot(page, 'en-functions-list');

    await page.getByRole('button', { name: 'Delete find_customer' }).click();
    await expect(page.getByRole('dialog')).toContainText('Delete find_customer?');
    await shot(page, 'en-function-delete');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'Welcome Flow' })).toHaveAttribute('href', /setup\/automation\/flows\/11$/);
    await shot(page, 'en-functions-in-use');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

    await page.getByRole('link', { name: 'Edit find_customer' }).click();
    await page.getByRole('textbox', { name: 'Function Name' }).fill('find_client');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'Welcome Flow' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Discard' }).click();

    await page.getByRole('link', { name: 'Edit lookup_order' }).click();
    await page.getByRole('textbox', { name: 'order_id' }).fill('1042');
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(page.getByText('"name": "Demo Customer"')).toBeVisible();
    await expect(page.getByText('looked up order 1042')).toBeVisible();
    await shot(page, 'en-function-details');
  });

  test('Arabic empty list', async ({ page }) => {
    await seed(page, { functions: [], locale: 'ar' });
    await page.goto('setup/automation/functions');
    await expect(page.getByText('لا توجد دوال بعد')).toBeVisible();
    await shot(page, 'ar-functions-empty');
  });

  test('a supervisor cannot open Functions', async ({ page }) => {
    await seed(page);
    await page.route('**/api/omni/v1/**', async (route) => {
      if (!route.request().url().includes('/me')) return route.fulfill({ json: {} });
      const workspace = { id: 1, name: 'Acme Demo', logo_url: null, website: null, default_locale: 'en', timezone: 'UTC' };
      return route.fulfill({
        json: {
          user: { id: 1, chatwoot_user_id: 1, name: 'Demo User', email: 'demo@demo.local', initials: 'DU', role: 'supervisor', preferred_locale: 'en' },
          role: 'supervisor',
          permissions: { home: true, setup: true },
          active_workspace: workspace,
          workspaces: [{ ...workspace, role: 'supervisor' }],
          branding: { product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296', logo_url: null, workspace_logo_url: null, workspace_website: null },
        },
      });
    });
    await page.goto('setup/automation/functions');
    await expect(page).toHaveURL(/access-denied/);
  });

  test('Arabic mirrors the screens and keeps code left to right', async ({ page }) => {
    await seed(page, { locale: 'ar' });
    await page.goto('setup/automation/functions');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('link', { name: 'إنشاء دالة جديدة' })).toBeVisible();
    await shot(page, 'ar-functions-list');
    await page.getByRole('button', { name: 'حذف lookup_order' }).click();
    await expect(page.getByRole('dialog')).toContainText('حذف lookup_order؟');
    await shot(page, 'ar-function-delete');
    await page.getByRole('dialog').getByRole('button', { name: 'إلغاء' }).click();
    await page.goto('setup/automation/functions/3');
    const code = page.getByRole('textbox', { name: 'استدعاء الدالة' });
    await expect(code).toContainText('find_customer');
    expect(await code.evaluate((el) => getComputedStyle(el).direction)).toBe('ltr');
    await page.getByRole('textbox', { name: 'order_id' }).fill('1042');
    await page.getByRole('button', { name: 'اختبار', exact: true }).click();
    await expect(page.getByText('looked up order 1042')).toBeVisible();
    await shot(page, 'ar-function-details');
    await page.goto('setup/automation/functions/new');
    await expect(page.getByRole('textbox', { name: 'اسم الدالة' })).toBeVisible();
    await shot(page, 'ar-function-new');
  });

  for (const locale of ['en', 'ar'] as const) {
    test(`${locale}: the flow editor opens the same code editor and loads a Swagger file`, async ({ page }) => {
      const steps = [
        { id: 'start', type: 'start', name: 'Start', position: { x: 0, y: 0 }, settings: {} },
        { id: 'a1', type: 'action', name: 'Action', position: { x: 500, y: 80 }, settings: { code: "$.params.total = 4;\nreturn;", atomic: false, max_lock_seconds: 10 } },
        { id: 'p1', type: 'api', name: 'API', position: { x: 500, y: 260 }, settings: { swagger_url: '', url: '', method: '', query: [], headers: [], body: '', response_parameter: '' } },
      ];
      await seedEditor(page, { steps, edges: [], viewport: { x: 200, y: 100, zoom: 1 } }, locale);
      await page.goto('setup/automation/flows/11/canvas');
      const ar = locale === 'ar';

      await page.locator('.react-flow__node[data-id="a1"]').click();
      await page.getByRole('button', { name: ar ? 'فتح في المحرر' : 'Open in editor' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.locator('.cm-content')).toContainText('$.params.total = 4;');
      await shot(page, `${locale}-editor-code`);
      // By keyboard: from the Close button back into the editor and out again.
      await expect(dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' })).toBeFocused();
      // The flow behind the dialog does not take these keys (delete the step, undo).
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Control+z');
      await expect(page.locator('.react-flow__node')).toHaveCount(3);
      // The title and the padding take the focus to the dialog itself: the keys stay there too.
      for (const spot of [dialog.getByRole('heading'), null]) {
        if (spot) await spot.click();
        else await dialog.click({ position: { x: 4, y: 4 } });
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Control+z');
        await expect(page.locator('.react-flow__node')).toHaveCount(3);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: ar ? 'فتح في المحرر' : 'Open in editor' }).click();
      await expect(dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' })).toBeFocused();
      await expect(dialog.locator('.cm-content')).toBeVisible(); // the editor loads after the dialog
      await page.keyboard.press('Tab');
      await expect(dialog.locator('.cm-content')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' })).toBeFocused();
      await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click();
      await page.keyboard.press('Escape');

      await page.goto('setup/automation/flows/11/canvas');
      await page.locator('.react-flow__node[data-id="p1"]').click();
      await page.getByRole('checkbox', { name: ar ? 'تحميل من Swagger' : 'Load From Swagger' }).check();
      await page.getByRole('textbox', { name: /OpenAPI/ }).fill(
        JSON.stringify({ openapi: '3.0.0', servers: [{ url: 'https://api.example.test' }], paths: { '/orders/{id}': { get: { summary: 'One order' } } } }),
      );
      await page.getByRole('combobox', { name: ar ? 'العملية' : 'Operation' }).selectOption('get /orders/{id}');
      await expect(page.getByRole('textbox', { name: ar ? /الرابط|URL/ : 'URL', exact: !ar }).first()).toHaveValue('https://api.example.test/orders/{{params.id}}');
      await shot(page, `${locale}-editor-swagger`);
    });
  }
});

for (const locale of ['en', 'ar'] as const) {
  test(`${locale}: functions as an AI agent's tools`, async ({ page }) => {
    await seed(page, { locale });
    const tool = (id: number, name: string) => ({
      kind: 'function', mcp_tool_id: null, builtin_key: null, custom_tool_id: null, function_id: id, name,
      server_id: null, server_name: null, hitl: false, terminal: false, available: true,
    });
    const agent = {
      id: 4, name: 'Sales Assistant', description: '', soul: 'Help the customer.', is_active: false, is_attachment_aware: false,
      skill_ids: [], sub_agent_ids: [], source_ids: [], tools: [tool(99, 'old_lookup')], updated_at: NOW, revision: 1,
    };
    const saved: { tools: object[] }[] = [];
    await page.route('**/ai/v1/**', (route) => {
      const path = new URL(route.request().url()).pathname.split('/ai/v1')[1];
      if (route.request().method() === 'PUT') {
        saved.push(route.request().postDataJSON() as { tools: object[] });
        return route.fulfill({ json: { ...agent, tools: [tool(3, FUNCTIONS[0].name)] } });
      }
      return route.fulfill({ json: path === '/agents/4' ? agent : { items: [] } });
    });
    await page.goto('agentic-ai/agents/4');
    const gone = page.getByRole('group', { name: 'old_lookup' });
    await expect(gone.getByText(locale === 'en' ? 'Deleted' : 'محذوفة')).toBeVisible();
    await page.getByTestId('agent-tools-add').click();
    await page.getByTestId('agent-tools-add-panel').getByRole('checkbox', { name: FUNCTIONS[0].name }).check();
    await shot(page, `${locale}-agent-functions`);
    await page.keyboard.press('Escape');
    await gone.getByRole('button', { name: /old_lookup/ }).last().click();
    await page.getByTestId('agent-save').click();
    await expect.poll(() => saved.length).toBe(1);
    // A new tool starts with a person's approval, and approval ends the turn.
    expect(saved[0].tools).toMatchObject([{ kind: 'function', function_id: 3, hitl: true, terminal: true }]);
  });
}

