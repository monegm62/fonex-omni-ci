import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChannelSummary } from '@/app/api';
import type { AiAgent, AiChannelAssignment } from '@/app/aiApi';
import { setAppLocale } from '@/app/i18n';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

const LAZY = { timeout: 15_000 };

function seedAdmin() {
  useAuthStore.setState({
    accessToken: 'jwt-p7',
    initialized: true,
    isAuthenticated: true,
    role: 'admin',
    selectedWorkspaceId: 100,
    user: {
      id: 1,
      chatwoot_user_id: 10,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role: 'admin',
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
}

function channel(overrides: Partial<ChannelSummary> & Pick<ChannelSummary, 'id' | 'inbox_id' | 'name'>): ChannelSummary {
  return {
    channel_kind: 'messenger',
    tag: `tag_${overrides.id}`,
    brand_label: 'Demo Page',
    enabled: true,
    connection_status: 'connected',
    last_error: null,
    banner_url: null,
    website_token: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

const CHANNELS = [
  channel({ id: 1, inbox_id: 11, name: 'Demo Messenger' }),
  channel({ id: 2, inbox_id: 12, name: 'Demo WhatsApp', channel_kind: 'whatsapp_cloud', brand_label: '+20 100 000 0000' }),
  channel({ id: 3, inbox_id: 13, name: 'Old Page', enabled: false, connection_status: 'disconnected' }),
  channel({ id: 4, inbox_id: 14, name: 'Shop Comments', channel_kind: 'facebook_comments', enabled: false }),
];

function agent(overrides: Partial<AiAgent> & Pick<AiAgent, 'id' | 'name'>): AiAgent {
  return {
    description: '',
    soul: 'x',
    is_active: true,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: null,
    ...overrides,
  };
}

const AGENTS = [agent({ id: 7, name: 'Sales Agent' }), agent({ id: 8, name: 'Support Agent' })];

function assignment(overrides: Partial<AiChannelAssignment> & Pick<AiChannelAssignment, 'inbox_id'>): AiChannelAssignment {
  return {
    agent_id: 7,
    agent_name: 'Sales Agent',
    agent_is_active: true,
    routing_percentage: 50,
    is_active: true,
    updated_at: null,
    ...overrides,
  };
}

interface Call {
  url: URL;
  method: string;
  body: unknown;
}

type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

function json(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return (await handler(call)) ?? json({ ok: true });
  });
  return calls;
}

/** omni-core's channels (paged by 50), the workspace's agents and the AI assignments. */
function routes(channels: ChannelSummary[], assignments: () => AiChannelAssignment[]): Handler {
  return ({ url, method }) => {
    if (method === 'GET' && url.pathname === '/api/omni/v1/channels') {
      const page = Number(url.searchParams.get('page') ?? '1');
      const perPage = Number(url.searchParams.get('per_page') ?? '20');
      return json({
        channels: channels.slice((page - 1) * perPage, page * perPage),
        meta: { total: channels.length, page, per_page: perPage },
        limits: {},
      });
    }
    if (url.pathname === '/ai/v1/agents') return json({ items: AGENTS });
    if (method === 'GET' && url.pathname === '/ai/v1/ai-channels') return json({ items: assignments() });
    return undefined;
  };
}

beforeEach(() => {
  setAppLocale('en');
  seedAdmin();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Phase 7 S6 — AI Channels', () => {
  it('lists every channel with its status, connected agent, preview and action, and searches', async () => {
    const user = userEvent.setup();
    const many = [
      ...CHANNELS,
      ...Array.from({ length: 50 }, (_, i) => channel({ id: 100 + i, inbox_id: 200 + i, name: `Extra ${i}` })),
    ];
    const calls = mockFetch(routes(many, () => [assignment({ inbox_id: 12 })]));
    renderAppRouter(['/agentic-ai/channels']);
    const table = await screen.findByRole('table', {}, LAZY);
    expect(within(screen.getByTestId('omni-breadcrumb-card')).getByText('Channels')).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Connect an AI agent to a channel so it automatically answers the messages your customers send there.',
      })
    ).toBeInTheDocument();
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Channel Name',
      'Status',
      'Connected Agent',
      'Preview',
      'Actions',
    ]);
    // Every page of omni-core's channels is read (50 per page).
    expect(screen.getByText('Extra 49')).toBeInTheDocument();
    expect(calls.filter((c) => c.url.pathname === '/api/omni/v1/channels').map((c) => c.url.searchParams.get('page'))).toEqual(['1', '2']);

    const messenger = screen.getByTestId('ai-channel-11');
    expect(within(messenger).getByText('Demo Messenger')).toBeInTheDocument();
    expect(within(messenger).getByRole('img', { name: 'Messenger' })).toBeInTheDocument();
    expect(within(messenger).getByText('Active')).toBeInTheDocument();
    expect(within(messenger).getByText('No agent connected')).toBeInTheDocument();
    expect(within(messenger).getByText('Demo Page')).toBeInTheDocument();
    expect(within(messenger).getByRole('button', { name: 'Assign' })).toBeInTheDocument();

    const whatsapp = screen.getByTestId('ai-channel-12');
    expect(within(whatsapp).getByText('Sales Agent')).toBeInTheDocument();
    expect(within(whatsapp).getByText('50%')).toBeInTheDocument();

    expect(within(screen.getByTestId('ai-channel-14')).getByText('Inactive')).toBeInTheDocument();
    expect(within(screen.getByTestId('ai-channel-14')).getByRole('img', { name: 'Facebook Comment' })).toBeInTheDocument();

    const old = screen.getByTestId('ai-channel-13');
    expect(within(old).getByText('Disconnected')).toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: 'Assign' })).toBeNull();
    expect(within(old).getByRole('button', { name: 'The channel is disconnected. Reconnect it to edit.' })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Search channels'), 'whats');
    expect(screen.queryByTestId('ai-channel-11')).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-channel-12')).toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText('Search channels'));
    await user.type(screen.getByPlaceholderText('Search channels'), 'nothing here');
    expect(screen.getByText('No options found.')).toBeInTheDocument();
    expect(getHelpKeyForPath('/agentic-ai/channels')).toBe('help.aiChannels');
  });

  it('Assign: "Connect an agent to channel" checks the agent, keeps the percentage in 1–100, and saves', async () => {
    const user = userEvent.setup();
    let saved: AiChannelAssignment[] = [];
    const calls = mockFetch((call) => {
      if (call.method === 'PUT' && call.url.pathname === '/ai/v1/ai-channels/11') {
        const body = call.body as { agent_id: number; routing_percentage: number; is_active: boolean };
        const next = assignment({ inbox_id: 11, agent_id: body.agent_id, agent_name: 'Support Agent', routing_percentage: body.routing_percentage });
        saved = [next];
        return json(next);
      }
      return routes(CHANNELS, () => saved)(call);
    });
    renderAppRouter(['/agentic-ai/channels']);
    await screen.findByRole('table', {}, LAZY);
    await user.click(within(screen.getByTestId('ai-channel-11')).getByRole('button', { name: 'Assign' }));

    const dialog = await screen.findByRole('dialog', { name: 'Connect an agent to channel' });
    const percentage = within(dialog).getByRole('spinbutton', { name: 'Routing percentage' });
    expect(percentage).toHaveValue(100);
    expect(
      within(dialog).getByRole('button', { name: 'The percentage of messages that will be routed to the selected agent.' })
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByTestId('ai-channel-agent-error')).toHaveTextContent('Select an agent.');
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);

    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Connected Agent' }), '8');
    expect(within(dialog).queryByTestId('ai-channel-agent-error')).not.toBeInTheDocument();
    await user.clear(percentage);
    await user.type(percentage, '150');
    fireEvent.blur(percentage);
    expect(percentage).toHaveValue(100);
    await user.clear(percentage);
    await user.type(percentage, '30');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ agent_id: 8, routing_percentage: 30, is_active: true });
    const row = screen.getByTestId('ai-channel-11');
    expect(within(row).getByText('Support Agent')).toBeInTheDocument();
    expect(within(row).getByText('30%')).toBeInTheDocument();
  });

  it('Unassign Agent asks first, then the row says "No agent connected"', async () => {
    const user = userEvent.setup();
    let saved = [assignment({ inbox_id: 12 })];
    const calls = mockFetch((call) => {
      if (call.method === 'DELETE' && call.url.pathname === '/ai/v1/ai-channels/12') {
        saved = [];
        return new Response(null, { status: 204 });
      }
      return routes(CHANNELS, () => saved)(call);
    });
    renderAppRouter(['/agentic-ai/channels']);
    await screen.findByRole('table', {}, LAZY);
    await user.click(within(screen.getByTestId('ai-channel-12')).getByRole('button', { name: 'Assign' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect an agent to channel' });
    expect(within(dialog).getByRole('combobox', { name: 'Connected Agent' })).toHaveValue('7');
    expect(within(dialog).getByRole('spinbutton', { name: 'Routing percentage' })).toHaveValue(50);
    await user.click(within(dialog).getByRole('button', { name: 'Unassign Agent' }));

    const confirm = await screen.findByTestId('ai-channel-unassign-dialog');
    expect(within(confirm).getByText(/Are you sure you want to unassign Sales Agent\?/)).toBeInTheDocument();
    await user.click(within(confirm).getByTestId('ai-channel-unassign-dialog-confirm'));
    await waitFor(() => expect(within(screen.getByTestId('ai-channel-12')).getByText('No agent connected')).toBeInTheDocument());
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('shows the reference empty state with the product name', async () => {
    mockFetch(routes([], () => []));
    renderAppRouter(['/agentic-ai/channels']);
    const empty = await screen.findByTestId('ai-channels-empty', {}, LAZY);
    expect(within(empty).getByText('No channels connected')).toBeInTheDocument();
    expect(within(empty).getByText('Channels appear here once they are connected in Fonex Omni.')).toBeInTheDocument();
  });
});
