import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Phase 7 compare screenshots (AGENTS.md "HOW YOU WORK" step 4): every Agentic AI screen and the
 * Livechat settings AI & PRIVACY group at 1536x864 against route-mocked omni-core and omni-ai APIs.
 * With CAPTURE_SCREENSHOTS=1 the raw shots go to docs/phase-7/raw; `scripts/build-compare-phase7.mjs`
 * then puts each next to its reference in docs/phase-7/compare. All data is fake.
 * Build with VITE_ENABLE_PHASE_PLACEHOLDERS=true (as CI and the earlier phases' compare shots do):
 * a release build hides menu groups whose pages are not built yet, e.g. Organization.
 */
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === '1';
const RAW_DIR = join(process.cwd(), '..', 'docs', 'phase-7', 'raw');

const NOW = '2026-12-18T09:00:00Z';

const AGENTS = [
  {
    id: 1,
    name: 'Store Assistant',
    description: 'Answers product, stock and order questions for the demo store.',
    soul: '# Role\nYou are the demo store assistant.\n\n## Rules\n- Answer in the customer language.\n- Hand over to Sales when the customer asks for a discount.',
    is_active: true,
    is_attachment_aware: true,
    skill_ids: [1],
    sub_agent_ids: [2],
    source_ids: [1, 2],
    tools: [
      { kind: 'mcp', mcp_tool_id: 11, builtin_key: null, custom_tool_id: null, name: 'get_order', server_id: 1, server_name: 'Demo Store', hitl: false, terminal: false, available: true },
      { kind: 'builtin', mcp_tool_id: null, builtin_key: 'handover', custom_tool_id: null, name: 'handover', server_id: 'built-in', server_name: null, hitl: false, terminal: true, available: true },
      { kind: 'custom', mcp_tool_id: null, builtin_key: null, custom_tool_id: 1, name: 'shipping_quote', server_id: null, server_name: null, hitl: true, terminal: true, available: true },
    ],
    updated_at: NOW,
  },
  {
    id: 2,
    name: 'Returns Helper',
    description: 'Explains the returns policy and opens return tickets.',
    soul: 'You help customers return items.',
    is_active: true,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [1],
    tools: [],
    updated_at: '2026-12-17T15:30:00Z',
  },
  {
    id: 3,
    name: 'After-hours Greeter',
    description: 'Greets customers outside working hours.',
    soul: 'Greet and collect the request.',
    is_active: false,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: '2026-12-10T08:00:00Z',
  },
];

const SKILLS = [
  { id: 1, name: 'Order Tracking', description: 'Finds an order by number and explains its status.', instructions: 'Ask for the order number, then call get_order.', updated_at: NOW },
  { id: 2, name: 'Polite Handover', description: 'Hands the conversation to a human politely.', instructions: 'Summarise the request before the handover.', updated_at: '2026-12-16T10:00:00Z' },
];

const TABLE_COLUMNS = ['sku', 'name', 'description', 'category', 'price', 'stock', 'url'];

const SOURCES = [
  {
    id: 1, kind: 'file', name: 'Returns Policy', description: 'The store returns and refunds policy.',
    structured: false, column_config: null, columns: null, top_k: 5, options: {},
    file_name: 'returns-policy.pdf', file_size: 182_000, sync_status: 'synced', sync_error: null,
    synced_at: NOW, next_sync_allowed_at: null, periodic_sync: false, next_sync_at: null,
    access_token_set: false, agent_desktop: true, item_count: 14, updated_at: NOW, needs_resync: false, task: null,
  },
  {
    id: 2, kind: 'file', name: 'Product Catalog', description: 'Demo catalog: names, prices and stock.',
    structured: true,
    column_config: {
      embedding_columns: ['name', 'description'],
      enum_columns: [{ column: 'category', whitespace_mode: 'trim' }, { column: 'sku', whitespace_mode: 'remove' }],
      range_columns: [{ column: 'price' }, { column: 'stock' }],
      skip_columns: [],
    },
    columns: TABLE_COLUMNS, top_k: 8, options: {},
    file_name: 'catalog.xlsx', file_size: 54_000, sync_status: 'synced', sync_error: null,
    synced_at: NOW, next_sync_allowed_at: null, periodic_sync: false, next_sync_at: null,
    access_token_set: false, agent_desktop: false, item_count: 240, updated_at: NOW, needs_resync: false, task: null,
  },
  {
    id: 3, kind: 'shopify', name: 'Demo Shop', description: 'Products from the demo Shopify store.',
    structured: true, column_config: null, columns: null, top_k: 5,
    options: { url: 'https://demo-shop.example.test', exclude_out_of_stock: true, append_utm: false, product_type_filter: true, variant_price_filter: true },
    file_name: null, file_size: null, sync_status: 'failed', sync_error: 'The store did not answer.',
    synced_at: '2026-12-17T03:00:00Z', next_sync_allowed_at: null, periodic_sync: true, next_sync_at: '2026-12-19T03:00:00Z',
    access_token_set: false, agent_desktop: false, item_count: 0, updated_at: NOW, needs_resync: false, task: null,
  },
];

const MCPS = [
  {
    id: 'built-in', built_in: true, name: null, description: null, transport: null, url: null, headers: [],
    auto_sync: false, sync_status: 'synced', sync_error: null, notice: null, synced_at: null, tool_count: 5, task: null,
  },
  {
    id: 1, built_in: false, name: 'Demo Store', description: 'Orders, stock and payment links of the demo store.',
    transport: 'streamable_http', url: 'https://mcp.example.test/mcp', headers: [{ name: 'Authorization', saved: true }],
    auto_sync: true, sync_status: 'synced', sync_error: null, notice: null, synced_at: NOW, tool_count: 3, task: null,
    used_by: [{ id: 1, name: 'Store Assistant' }],
  },
  {
    id: 2, built_in: false, name: 'Billing Tools', description: 'Invoices of the demo billing system.',
    transport: 'sse', url: 'https://billing.example.test/sse', headers: [],
    auto_sync: false, sync_status: 'requires_sync', sync_error: null, notice: null, synced_at: null, tool_count: 0, task: null,
  },
];

const MCP_TOOLS: Record<string, unknown[]> = {
  '1': [
    { id: 11, builtin_key: null, name: 'get_order', description: 'Returns an order by its number: status, items, totals and the shipping company.', input_schema: { type: 'object' }, available: true },
    { id: 12, builtin_key: null, name: 'check_stock', description: 'Returns the stock of a product by SKU in every warehouse.', input_schema: { type: 'object' }, available: true },
    { id: 13, builtin_key: null, name: 'create_payment_link', description: 'Creates a payment link for an order that is not paid yet.', input_schema: { type: 'object' }, available: false },
  ],
  'built-in': [
    { id: null, builtin_key: 'handover', name: 'handover', description: 'Hands the conversation to a human workgroup.', input_schema: {}, available: true },
    { id: null, builtin_key: 'send_carousel', name: 'send_carousel', description: 'Sends product cards as a carousel.', input_schema: {}, available: true },
    { id: null, builtin_key: 'lookup_contact', name: 'lookup_contact', description: 'Reads the contact of the conversation.', input_schema: {}, available: true },
    { id: null, builtin_key: 'create_ticket', name: 'create_ticket', description: 'Opens a ticket for the conversation.', input_schema: {}, available: true },
    { id: null, builtin_key: 'add_label', name: 'add_label', description: 'Adds a label to the conversation.', input_schema: {}, available: true },
  ],
};

const CUSTOM_TOOL = {
  id: 1,
  name: 'shipping_quote',
  description: 'Returns a shipping price for a city and a weight.',
  language: 'python',
  entry_function: 'main',
  parameters: [
    { name: 'city', type: 'string', required: true, default: null, description: 'Destination city' },
    { name: 'weight_kg', type: 'number', required: false, default: 1, description: 'Parcel weight' },
  ],
  secrets: [{ name: 'CARRIER_KEY', saved: true }],
  env_prefix: 'TOOL_',
  context_env: [{ name: 'TOOL_CONVERSATION_ID', key: 'conversation_id', note: 'The conversation id' }],
  network_allow_list: [],
  network_notice: null,
  created_at: NOW,
  updated_at: NOW,
  source_code:
    'def main(city: str, weight_kg: float = 1):\n    """Shipping price in EGP."""\n    base = 45 if city.lower() == "cairo" else 70\n    return {"city": city, "price": base + 10 * weight_kg}\n',
  used_by: [{ id: 1, name: 'Store Assistant' }],
};

const CHANNELS = [
  { id: 1, inbox_id: 101, name: 'Website Chat', channel_kind: 'webchat', tag: 'web-main' },
  { id: 2, inbox_id: 102, name: 'Demo WhatsApp', channel_kind: 'whatsapp_cloud', tag: 'wa-sales' },
  { id: 3, inbox_id: 103, name: 'Demo Messenger', channel_kind: 'messenger', tag: 'fb-page' },
  { id: 4, inbox_id: 104, name: 'Support Email', channel_kind: 'email', tag: 'mail-support' },
  { id: 5, inbox_id: 105, name: 'Old Page', channel_kind: 'messenger', tag: 'fb-old' },
].map((c) => ({
  ...c,
  // What omni-core fills in: the phone number, the address, or the page name.
  brand_label: ['Website Chat', '+20 100 000 0000', 'Demo Page', 'support@example.test', 'Old Page'][c.id - 1],
  enabled: c.id !== 5,
  connection_status: c.id === 5 ? 'disconnected' : 'connected',
  last_error: null,
  banner_url: null,
  website_token: null,
  created_at: NOW,
  updated_at: NOW,
}));

const AI_CHANNELS = [
  { inbox_id: 101, agent_id: 1, agent_name: 'Store Assistant', agent_is_active: true, routing_percentage: 100, is_active: true, updated_at: NOW },
  { inbox_id: 102, agent_id: 2, agent_name: 'Returns Helper', agent_is_active: true, routing_percentage: 50, is_active: true, updated_at: NOW },
];

function sse(events: Array<[string, unknown]>): string {
  return events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

async function fulfillAi(route: Route): Promise<void> {
  const req = route.request();
  const path = new URL(req.url()).pathname.replace(/^.*\/ai\/v1/, '');
  const method = req.method();

  if (path === '/agents' && method === 'GET') return route.fulfill({ json: { items: AGENTS } });
  if (/^\/agents\/\d+\/team$/.test(path)) {
    return route.fulfill({
      json: {
        nodes: [
          { id: 1, name: 'Store Assistant', is_active: true, root: true },
          { id: 2, name: 'Returns Helper', is_active: true, root: false },
        ],
        edges: [{ from: 1, to: 2 }],
      },
    });
  }
  if (/^\/agents\/\d+\/test$/.test(path) && method === 'POST') {
    return route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
      body: sse([
        ['run_started', { run_id: 501 }],
        ['tool_call', { name: 'demo_store__get_order', arguments: { order_number: '10045' } }],
        ['tool_result', { name: 'demo_store__get_order', ok: true, excerpt: '{"status":"shipped","carrier":"Demo Express"}' }],
        ['done', { status: 'replied', reply: 'Your order 10045 was shipped today with Demo Express. It should arrive within 2 days.', input_tokens: 1240, output_tokens: 86 }],
      ]),
    });
  }
  const agentMatch = path.match(/^\/agents\/(\d+)$/);
  if (agentMatch) return route.fulfill({ json: AGENTS.find((a) => a.id === Number(agentMatch[1])) ?? AGENTS[0] });

  if (path === '/skills') return route.fulfill({ json: { items: SKILLS } });
  const skillMatch = path.match(/^\/skills\/(\d+)$/);
  if (skillMatch) return route.fulfill({ json: SKILLS.find((s) => s.id === Number(skillMatch[1])) ?? SKILLS[0] });

  if (path === '/knowledge-bases') return route.fulfill({ json: { items: SOURCES } });
  const sourceMatch = path.match(/^\/knowledge-bases\/(\d+)$/);
  if (sourceMatch) return route.fulfill({ json: SOURCES.find((s) => s.id === Number(sourceMatch[1])) ?? SOURCES[0] });

  if (path === '/mcps') return route.fulfill({ json: { items: MCPS } });
  const toolsMatch = path.match(/^\/mcps\/([^/]+)\/tools$/);
  if (toolsMatch) return route.fulfill({ json: { items: MCP_TOOLS[toolsMatch[1]] ?? [], notice: null } });
  const mcpMatch = path.match(/^\/mcps\/([^/]+)$/);
  if (mcpMatch) return route.fulfill({ json: MCPS.find((m) => String(m.id) === mcpMatch[1]) ?? MCPS[1] });

  if (path === '/custom-tools/languages') {
    return route.fulfill({
      json: {
        items: [
          { key: 'python', name: 'Python 3.12', available: true, packages: ['requests', 'httpx', 'pydantic'], empty_message: '', notice: null },
        ],
      },
    });
  }
  if (path === '/custom-tools/parse') {
    return route.fulfill({
      json: {
        functions: ['main'],
        entry_found: true,
        parameters: CUSTOM_TOOL.parameters,
        syntax_error: null,
        from_last_good: false,
        messages: { functions: null, parameters: null },
      },
    });
  }
  if (path === '/custom-tools') {
    const { source_code: _code, used_by: _used, ...listed } = CUSTOM_TOOL;
    void _code;
    void _used;
    return route.fulfill({
      json: {
        items: [
          listed,
          { ...listed, id: 2, name: 'loyalty_points', description: 'Reads the loyalty points of a customer.', secrets: [], updated_at: '2026-12-15T12:00:00Z' },
        ],
      },
    });
  }
  if (/^\/custom-tools\/\d+$/.test(path)) return route.fulfill({ json: CUSTOM_TOOL });

  if (path === '/admin/llm-settings') {
    return route.fulfill({
      json: {
        chat_provider: 'anthropic',
        chat_model: 'demo-model',
        chat_base_url: null,
        chat_api_key: { configured: true, last4: 'demo' },
        embedding_provider: 'openai',
        embedding_model: 'demo-embedding',
        embedding_base_url: null,
        embedding_api_key: { configured: true, last4: 'demo' },
        embedding_dims: 1536,
        per_conversation_cost_cap_cents: 50,
        monthly_cost_cap_cents: 0,
      },
    });
  }
  if (path === '/ai-channels') return route.fulfill({ json: { items: AI_CHANNELS } });

  return route.fulfill({ json: {} });
}

async function seed(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const authority = `${window.location.origin}/auth/realms/fonex-omni`;
    window.localStorage.setItem('omni.locale', 'en');
    window.localStorage.setItem('omni.active_workspace_id', '1');
    window.sessionStorage.setItem(
      `oidc.user:${authority}:omni-web`,
      JSON.stringify({
        access_token: 'e2e-mock-token',
        token_type: 'Bearer',
        scope: 'openid profile email',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        profile: { sub: 'sub-admin', email: 'admin@demo.local', name: 'Nour Admin' },
      })
    );
  });

  await page.route('**/ai/v1/**', fulfillAi);

  await page.route('**/api/omni/v1/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/me')) {
      return route.fulfill({
        json: {
          user: { id: 1, chatwoot_user_id: 1, name: 'Nour Admin', email: 'admin@demo.local', initials: 'NA', role: 'admin', preferred_locale: 'en' },
          role: 'admin',
          permissions: {
            home: true, service_desk: true, supervisor_hub: true, agentic_ai: true,
            setup: true, organization: true, manage_branding: true, view_audit_logs: true,
          },
          active_workspace: { id: 1, name: 'Fonex Demo', logo_url: null, website: null, default_locale: 'en', timezone: 'Africa/Cairo' },
          workspaces: [{ id: 1, name: 'Fonex Demo', role: 'admin', logo_url: null, website: null, default_locale: 'en', timezone: 'Africa/Cairo' }],
          branding: {
            product_name: 'Fonex Omni', primary_color: '#0C646E', primary_dark_color: '#0B464B', accent_color: '#1AB296',
            logo_url: null, workspace_logo_url: null, workspace_website: null,
          },
        },
      });
    }
    if (url.includes('/agent-state')) {
      return route.fulfill({ json: { agent_state: { state: 'ready', since: NOW }, not_ready_reasons: [], workgroups: [] } });
    }
    if (url.includes('/livechat-settings')) {
      return route.fulfill({
        json: {
          livechat_settings: {
            agent_disconnect_timeout_sec: 60,
            livechat_history_duration_min: 1440,
            show_metadata: true,
            show_aggregated_sessions: true,
            show_all_filters: false,
            filter_by_assigned_workgroup: true,
            default_handover_timeout_sec: 120,
            agent_assist_enabled: true,
            voice_note_transcription_enabled: false,
            mask_personal_data_enabled: true,
          },
          not_ready_reasons: [
            { id: 1, name: 'Break', position: 1 },
            { id: 2, name: 'Meeting', position: 2 },
            { id: 3, name: 'Training', position: 3 },
          ],
          labels: [
            { id: 1, title: 'vip_order', slug: 'vip_order', color: '#0C646E', position: 1 },
            { id: 2, title: 'complaint', slug: 'complaint', color: '#D9534F', position: 2 },
          ],
        },
      });
    }
    if (url.includes('/channels')) {
      return route.fulfill({
        json: {
          channels: CHANNELS,
          meta: { total: CHANNELS.length, page: 1, per_page: 100 },
          limits: { webchat: { used: 1, limit: 4, limited: true } },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

async function shot(page: Page, name: string): Promise<void> {
  // Fonts and lazy chunks settle before the capture.
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  if (CAPTURE) await page.screenshot({ path: join(RAW_DIR, name) });
}

async function scrollTo(page: Page, testIdOrText: { testId?: string; heading?: string }): Promise<void> {
  const target = testIdOrText.testId
    ? page.getByTestId(testIdOrText.testId)
    : page.getByRole('heading', { name: testIdOrText.heading ?? '', exact: true });
  await target.first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expectShellFixed(page);
}

/**
 * G1: only the content area scrolls. After a scroll the document itself has not moved, the top
 * bar is still at the top of the viewport, the sidebar still fills its height, and `omni-main`
 * is the element that scrolled.
 */
async function expectShellFixed(page: Page): Promise<void> {
  const state = await page.evaluate(() => {
    const main = document.querySelector('[data-testid="omni-main"]') as HTMLElement | null;
    const topbar = document.querySelector('[data-testid="omni-topbar"]') as HTMLElement | null;
    const sidebar = document.querySelector('[data-testid="omni-sidebar"]') as HTMLElement | null;
    return {
      documentScroll: document.scrollingElement?.scrollTop ?? 0,
      topbarTop: topbar?.getBoundingClientRect().top ?? -1,
      sidebarTop: sidebar?.getBoundingClientRect().top ?? -1,
      sidebarHeight: sidebar?.getBoundingClientRect().height ?? 0,
      mainScroll: main?.scrollTop ?? 0,
    };
  });
  expect(state.documentScroll).toBe(0);
  expect(state.topbarTop).toBe(0);
  expect(state.sidebarTop).toBe(0);
  expect(state.sidebarHeight).toBe(864);
  expect(state.mainScroll).toBeGreaterThan(0);
}

test.describe('Phase 7 — compare screenshots at 1536x864 (Agentic AI + Livechat AI & PRIVACY)', () => {
  let errors: string[] = [];

  test.beforeEach(async ({ page }) => {
    if (CAPTURE) mkdirSync(RAW_DIR, { recursive: true });
    await page.setViewportSize({ width: 1536, height: 864 });
    errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await seed(page);
  });

  test.afterEach(() => {
    // Every screen renders without a page error or console error.
    expect(errors).toEqual([]);
  });

  test('AI Agents list, agent detail sections, new agent and Test Console', async ({ page }) => {
    await page.goto('agentic-ai/agents');
    await expect(page.getByText('Store Assistant').first()).toBeVisible();
    await shot(page, 'p7-agents-list.png');

    await page.goto('agentic-ai/agents/1');
    await expect(page.getByTestId('agent-name')).toHaveValue('Store Assistant');
    await expect(page.getByTestId('agent-team-tree')).toBeAttached();
    await shot(page, 'p7-agent-detail-1-identity.png');
    await page.locator('h2[id$="-capabilities"]').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await expectShellFixed(page);
    await shot(page, 'p7-agent-detail-2-capabilities.png');
    await scrollTo(page, { testId: 'agent-team-tree' });
    await shot(page, 'p7-agent-detail-3-team.png');

    await page.goto('agentic-ai/agents/new');
    await expect(page.getByTestId('agent-form')).toBeVisible();
    await shot(page, 'p7-agent-new.png');

    await page.goto('agentic-ai/agents/1/test');
    await expect(page.getByTestId('agent-test-console')).toBeVisible();
    // The reference shows the empty state.
    await shot(page, 'p7-agent-test-console-empty.png');
    await page.getByTestId('console-input').fill('Where is my order 10045?');
    await page.getByTestId('console-send').click();
    await expect(page.getByTestId('console-agent-reply')).toContainText('shipped');
    await shot(page, 'p7-agent-test-console.png');
  });

  test('Skills list and new skill', async ({ page }) => {
    await page.goto('agentic-ai/skills');
    await expect(page.getByText('Order Tracking').first()).toBeVisible();
    await shot(page, 'p7-skills-list.png');
    await page.goto('agentic-ai/skills/new');
    await expect(page.locator('form').first()).toBeVisible();
    await shot(page, 'p7-skill-new.png');
  });

  test('Knowledge Base list, new source menu and Smart Search source', async ({ page }) => {
    await page.goto('agentic-ai/knowledge-base');
    await expect(page.getByTestId('source-card-2')).toBeVisible();
    await shot(page, 'p7-kb-list.png');
    await page.getByTestId('btn-new-source').click();
    await expect(page.getByRole('menu')).toBeVisible();
    await shot(page, 'p7-kb-new-source-menu.png');

    await page.goto('agentic-ai/knowledge-base/2');
    await expect(page.getByTestId('source-columns')).toBeVisible();
    await shot(page, 'p7-kb-source-detail-1.png');
    await scrollTo(page, { testId: 'source-columns' });
    await shot(page, 'p7-kb-source-detail-2-columns.png');
  });

  test('MCPs list, external server tools and built-in tools', async ({ page }) => {
    await page.goto('agentic-ai/mcps');
    await expect(page.getByTestId('mcp-card-1')).toBeVisible();
    await shot(page, 'p7-mcps-list.png');

    await page.goto('agentic-ai/mcps/1');
    await expect(page.getByTestId('mcp-tool-get_order')).toBeVisible();
    await shot(page, 'p7-mcp-external-tools.png');

    await page.goto('agentic-ai/mcps/built-in');
    await expect(page.getByTestId('mcp-tool-handover')).toBeVisible();
    await shot(page, 'p7-mcp-builtin-tools.png');
  });

  test('Custom Tools list and editor', async ({ page }) => {
    await page.goto('agentic-ai/custom-tools');
    await expect(page.getByText('shipping_quote').first()).toBeVisible();
    await shot(page, 'p7-custom-tools-list.png');

    await page.goto('agentic-ai/custom-tools/new');
    await expect(page.getByTestId('custom-tool-form')).toBeVisible();
    await shot(page, 'p7-custom-tool-new.png');

    await page.goto('agentic-ai/custom-tools/1');
    await expect(page.getByTestId('custom-tool-name')).toHaveValue('shipping_quote');
    await expect(page.getByTestId('custom-tool-param-city')).toBeVisible();
    await shot(page, 'p7-custom-tool-edit.png');
  });

  test('AI Channels', async ({ page }) => {
    await page.goto('agentic-ai/channels');
    await expect(page.getByTestId('ai-channel-101')).toBeVisible();
    await shot(page, 'p7-ai-channels.png');
  });

  test('Account Settings: AI provider', async ({ page }) => {
    await page.goto('account-settings');
    await expect(page.getByTestId('llm-save')).toBeVisible();
    await scrollTo(page, { testId: 'llm-settings-card' });
    await shot(page, 'p7-llm-settings.png');
  });

  test('Livechat settings with the AI & PRIVACY group', async ({ page }) => {
    await page.goto('setup/livechat-settings');
    await expect(page.getByTestId('livechat-settings-page')).toBeVisible();
    await expect(page.getByTestId('workspace-switches-section')).toBeVisible();
    await scrollTo(page, { testId: 'workspace-switches-section' });
    await shot(page, 'p7-livechat-ai-privacy.png');
  });
});
