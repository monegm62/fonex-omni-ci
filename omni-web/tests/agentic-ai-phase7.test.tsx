import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  aiErrorFrom,
  newTestSessionKey,
  OmniAiClient,
  readEventStream,
  toConsoleEvent,
  type AiAgent,
  type AiAgentTool,
  type AiSkill,
  type TestConsoleEvent,
} from '@/app/aiApi';
import { setAppLocale } from '@/app/i18n';
import { getHelpKeyForPath } from '@/app/routeMeta';
import { applyConsoleEvent, formatArguments, type TranscriptItem } from '@/modules/agentic-ai/transcript';
import { formatList } from '@/modules/agentic-ai/format';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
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

function agent(overrides: Partial<AiAgent> & Pick<AiAgent, 'id' | 'name'>): AiAgent {
  return {
    description: '',
    soul: `# Role\nYou are ${overrides.name}.`,
    is_active: true,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: '2026-12-18T10:15:00+00:00',
    ...overrides,
  };
}

const TOOL_LINK: AiAgentTool = {
  kind: 'mcp',
  mcp_tool_id: 7,
  builtin_key: null,
  custom_tool_id: null,
  name: 'get_order',
  server_id: 3,
  server_name: 'Demo Store',
  hitl: false,
  terminal: false,
  available: true,
};

const SKILLS: AiSkill[] = [
  { id: 11, name: 'Response Style', description: 'Polite and short answers', instructions: 'Be brief.', updated_at: null },
  { id: 12, name: 'Customer Handover', description: '', instructions: 'Hand over when unsure.', updated_at: null },
];

interface Call {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  signal?: AbortSignal | null;
}

type Handler = (call: Call) => Response | undefined | Promise<Response | undefined>;

function json(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A fetch mock that records every call; unknown requests get `{ ok: true }`, except the
 * Knowledge Base list the agent form reads (S3), which is empty.
 */
function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      signal: init?.signal,
    };
    calls.push(call);
    const answer = await handler(call);
    if (answer) return answer;
    return url.pathname === '/ai/v1/knowledge-bases' ? json({ items: [] }) : json({ ok: true });
  });
  return calls;
}

const aiCalls = (calls: Call[], method: string, path: string): Call[] =>
  calls.filter((c) => c.method === method && c.url.pathname === path);

function sse(type: string, data: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** A streamed response; chunks are split mid-event on purpose. */
function streamResponse(chunks: string[], options: { signal?: AbortSignal | null; keepOpen?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      if (options.keepOpen) {
        options.signal?.addEventListener('abort', () =>
          controller.error(new DOMException('The run was stopped', 'AbortError'))
        );
      } else {
        controller.close();
      }
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/**
 * A streamed response the test feeds by hand. It ignores the request's abort signal, like a
 * body whose events were already on their way when the run was dropped.
 */
function heldStream(): { response: Response; push: (text: string) => void; close: () => void } {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    push: (text) => controller?.enqueue(encoder.encode(text)),
    close: () => controller?.close(),
  };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  setAppLocale('en');
  seedAdmin();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 7 S2 — omni-ai client and stream parsing', () => {
  it('parses SSE blocks across chunk boundaries, CRLF, comments and unknown events', async () => {
    const encoder = new TextEncoder();
    const parts = [
      ': keep-alive\n\n',
      'event: run_started\r\ndata: {"run_id": 7}\r\n\r\n',
      'event: tool_call\ndata: {"name":"lookup",',
      '"arguments":{"q":"price"}}\n\nevent: mystery\ndata: {"x":1}\n\n',
      'event: tool_result\ndata: {"name":"lookup","ok":false,"excerpt":"boom"}\n\n',
      'event: done\ndata: not-json\n\n',
      'event: done\ndata: {"status":"handover","reply":null,"error":"Tools failed twice in a row"}',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    });
    const events: TestConsoleEvent[] = [];
    await readEventStream(stream, (e) => events.push(e));
    expect(events).toEqual([
      { type: 'run_started', runId: 7 },
      { type: 'tool_call', name: 'lookup', arguments: { q: 'price' } },
      { type: 'tool_result', name: 'lookup', ok: false, excerpt: 'boom' },
      {
        type: 'done',
        status: 'handover',
        reply: '',
        error: 'Tools failed twice in a row',
        inputTokens: null,
        outputTokens: null,
      },
    ]);
  });

  it('keeps an Arabic reply intact when its UTF-8 bytes arrive split across chunks', async () => {
    const bytes = new TextEncoder().encode(
      sse('done', { status: 'replied', reply: 'أهلًا', error: null, input_tokens: 5, output_tokens: 2 })
    );
    // One byte per chunk: every two-byte Arabic letter is cut in the middle.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    const events: TestConsoleEvent[] = [];
    await readEventStream(stream, (e) => events.push(e));
    expect(events).toEqual([
      { type: 'done', status: 'replied', reply: 'أهلًا', error: null, inputTokens: 5, outputTokens: 2 },
    ]);
  });

  it('validates event payloads and maps FastAPI error bodies', () => {
    expect(toConsoleEvent('done', { status: 'weird' })).toBeNull();
    expect(toConsoleEvent('tool_call', [])).toBeNull();
    expect(toConsoleEvent('run_started', { run_id: 'x' })).toBeNull();

    const loop = aiErrorFrom(422, { detail: 'Sub-agent 4 already delegates back to this agent' });
    expect(loop.message).toBe('Sub-agent 4 already delegates back to this agent');
    expect(loop.fieldIssues).toEqual([]);

    const fields = aiErrorFrom(422, {
      detail: [
        { loc: ['body', 'name'], msg: 'String should have at least 1 character', type: 'string_too_short' },
        { loc: ['body', 'skill_ids', 0], msg: 'Input should be a valid integer', type: 'int_parsing' },
        { loc: ['body', 'soul'], msg: 'Field required' },
      ],
    });
    expect(fields.fieldIssues.map((i) => i.field)).toEqual(['name', 'skill_ids', 'soul']);
    // The type is kept so forms can say known problems in the UI language.
    expect(fields.fieldIssues.map((i) => i.type)).toEqual(['string_too_short', 'int_parsing', '']);
    expect(fields.message).toContain('at least 1 character');
    expect(aiErrorFrom(500, undefined).message).toBe('HTTP 500');
  });

  it('makes session keys the API accepts, new every time', () => {
    const a = newTestSessionKey();
    const b = newTestSessionKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(a).not.toBe(b);
  });

  it('sends the same bearer token and workspace header as omni-core calls', async () => {
    const calls = mockFetch(() => json({ items: [] }));
    const client = new OmniAiClient(useAuthStore.getState().api);
    await client.listSkills('  crm ');
    expect(calls[0].url.pathname).toBe('/ai/v1/skills');
    expect(calls[0].url.searchParams.get('q')).toBe('crm');
    expect(calls[0].headers.get('Authorization')).toBe('Bearer jwt-p7');
    expect(calls[0].headers.get('X-Omni-Workspace-Id')).toBe('100');
  });

  it('folds tool results into the open card and formats helpers', () => {
    let id = 0;
    const next = () => ++id;
    let items: TranscriptItem[] = [];
    items = applyConsoleEvent(items, { type: 'tool_result', name: 'orphan', ok: true, excerpt: 'x' }, next);
    expect(items[0]).toMatchObject({ kind: 'tool', name: 'orphan', args: null, result: { ok: true } });
    items = applyConsoleEvent(items, { type: 'run_started', runId: 1 }, next);
    expect(items).toHaveLength(1);
    expect(formatArguments({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatArguments('raw')).toBe('raw');
    expect(formatArguments(null)).toBe('');
    expect(formatList(['A', 'B'], 'en')).toBe('A and B');
    expect(getHelpKeyForPath('/agentic-ai/agents/3/test')).toBe('help.testConsole');
    expect(getHelpKeyForPath('/agentic-ai/agents/new')).toBe('help.agents');
    expect(getHelpKeyForPath('/agentic-ai/skills/2')).toBe('help.skills');
  });
});

describe('Phase 7 S2 — AI Agents list', () => {
  const AGENTS = [
    agent({ id: 1, name: 'Support Agent', skill_ids: [11, 12], sub_agent_ids: [2] }),
    agent({ id: 2, name: 'Sales Agent', is_active: false }),
  ];

  it('renders agent cards with Sources / Tools / Channels counts and searches through the API', async () => {
    const user = userEvent.setup();
    const cards = [
      { ...AGENTS[0], source_ids: [1, 2], tools: [TOOL_LINK, { ...TOOL_LINK, mcp_tool_id: 8, name: 'check_stock' }] },
      AGENTS[1],
    ];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        return json({ items: cards.filter((a) => a.name.toLowerCase().includes(q)) });
      }
      if (method === 'GET' && url.pathname === '/ai/v1/ai-channels') {
        return json({
          items: [
            { inbox_id: 101, agent_id: 1, agent_name: 'Support Agent', agent_is_active: true, routing_percentage: 100, is_active: true, updated_at: null },
          ],
        });
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents']);

    const card = await screen.findByTestId('agent-card-1', {}, LAZY);
    expect(within(card).getByText('Support Agent')).toBeInTheDocument();
    expect(within(card).getByText('Active')).toBeInTheDocument();
    expect(within(card).getByText('2 Sources')).toBeInTheDocument();
    expect(within(card).getByText('2 Tools')).toBeInTheDocument();
    expect(await within(card).findByText('1 Channel')).toBeInTheDocument();
    const other = screen.getByTestId('agent-card-2');
    expect(within(other).getByText('Inactive')).toBeInTheDocument();
    expect(within(other).getByText('0 Sources')).toBeInTheDocument();
    expect(within(other).getByText('0 Tools')).toBeInTheDocument();
    expect(within(other).getByText('0 Channels')).toBeInTheDocument();
    // The reference card shows no skill / sub-agent counts, no date and no sort control.
    expect(within(card).queryByText(/Skills:/)).not.toBeInTheDocument();
    expect(within(card).queryByText(/Sub-agents:/)).not.toBeInTheDocument();
    expect(within(card).queryByText(/^Updated/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('agents-sort')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-manage-1')).toHaveAttribute('href', '/agentic-ai/agents/1');
    expect(screen.getByTestId('agent-test-1')).toHaveAttribute('href', '/agentic-ai/agents/1/test');

    const first = aiCalls(calls, 'GET', '/ai/v1/agents')[0];
    expect(first.headers.get('Authorization')).toBe('Bearer jwt-p7');
    expect(first.headers.get('X-Omni-Workspace-Id')).toBe('100');

    await user.type(screen.getByTestId('agents-search'), 'sales');
    await waitFor(() => expect(screen.queryByTestId('agent-card-1')).not.toBeInTheDocument());
    expect(screen.getByTestId('agent-card-2')).toBeInTheDocument();
    expect(aiCalls(calls, 'GET', '/ai/v1/agents').some((c) => c.url.searchParams.get('q') === 'sales')).toBe(true);

    await user.clear(screen.getByTestId('agents-search'));
    await user.type(screen.getByTestId('agents-search'), 'nobody');
    expect(await screen.findByText('No agents match your search.')).toBeInTheDocument();
  });

  it('still lists the agents when the AI Channels list cannot be read', async () => {
    mockFetch(({ url }) => {
      if (url.pathname === '/ai/v1/agents') return json({ items: AGENTS });
      if (url.pathname === '/ai/v1/ai-channels') return json({ detail: 'down' }, 503);
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents']);
    const card = await screen.findByTestId('agent-card-1', {}, LAZY);
    expect(within(card).getByText('0 Sources')).toBeInTheDocument();
    expect(within(card).queryByText(/Channel/)).not.toBeInTheDocument();
  });

  it('shows the empty state with a create button', async () => {
    mockFetch(({ url }) => (url.pathname === '/ai/v1/agents' ? json({ items: [] }) : undefined));
    const { router } = renderAppRouter(['/agentic-ai/agents']);
    const empty = await screen.findByTestId('agents-empty', {}, LAZY);
    expect(within(empty).getByText('No agents yet')).toBeInTheDocument();
    fireEvent.click(within(empty).getByRole('button', { name: /Create Agent/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/agents/new'));
  });

  it('deletes an agent after a confirmation that names the agents depending on it', async () => {
    const user = userEvent.setup();
    let items = [...AGENTS];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'DELETE' && url.pathname === '/ai/v1/agents/2') {
        items = items.filter((a) => a.id !== 2);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/ai/v1/agents') return json({ items });
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents']);
    await screen.findByTestId('agent-card-2', {}, LAZY);

    await user.click(screen.getByTestId('agent-menu-2'));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await user.click(screen.getByTestId('agent-menu-2-delete'));

    const dialog = await screen.findByTestId('agent-delete-dialog');
    expect(within(dialog).getByText(/delete Sales Agent\?/)).toBeInTheDocument();
    expect(await within(dialog).findByTestId('agent-delete-dependents')).toHaveTextContent('Support Agent');

    await user.click(screen.getByTestId('agent-delete-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('agent-card-2')).not.toBeInTheDocument());
    expect(aiCalls(calls, 'DELETE', '/ai/v1/agents/2')).toHaveLength(1);
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The agent has been deleted successfully');
  });

  it('holds Delete until the dependents are known and drops an answer for a closed dialog', async () => {
    const user = userEvent.setup();
    let holdNext = false;
    let releaseHeld: (() => void) | null = null;
    mockFetch(({ url, method }) => {
      if (method !== 'GET' || url.pathname !== '/ai/v1/agents') return undefined;
      if (holdNext) {
        holdNext = false;
        return new Promise<Response>((resolve) => {
          releaseHeld = () => resolve(json({ items: AGENTS }));
        });
      }
      return json({ items: AGENTS });
    });

    renderAppRouter(['/agentic-ai/agents']);
    await screen.findByTestId('agent-card-2', {}, LAZY);

    // Sales Agent: its dependents (Support Agent) are still loading, so Delete waits.
    holdNext = true;
    await user.click(screen.getByTestId('agent-menu-2'));
    await user.click(screen.getByTestId('agent-menu-2-delete'));
    expect(await screen.findByTestId('agent-delete-dialog-confirm')).toBeDisabled();
    await user.click(within(screen.getByTestId('agent-delete-dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('agent-delete-dialog')).not.toBeInTheDocument());

    // Support Agent: nobody depends on it.
    await user.click(screen.getByTestId('agent-menu-1'));
    await user.click(screen.getByTestId('agent-menu-1-delete'));
    const dialog = await screen.findByTestId('agent-delete-dialog');
    expect(within(dialog).getByText(/delete Support Agent\?/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('agent-delete-dialog-confirm')).toBeEnabled());

    // The Sales Agent answer arrives late: it must not name Support Agent here.
    await act(async () => releaseHeld?.());
    await flush();
    expect(screen.queryByTestId('agent-delete-dependents')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-delete-dialog-confirm')).toBeEnabled();
  });

  it('offers a retry when omni-ai cannot be reached', async () => {
    let fail = true;
    mockFetch(({ url }) => {
      if (url.pathname !== '/ai/v1/agents') return undefined;
      return fail ? json({ detail: 'down' }, 503) : json({ items: [AGENTS[0]] });
    });
    renderAppRouter(['/agentic-ai/agents']);
    const retry = await screen.findByRole('button', { name: 'Try again' }, LAZY);
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByTestId('agent-card-1')).toBeInTheDocument();
  });
});

describe('Phase 7 S2 — Agent form', () => {
  it('requires name and soul next to the fields, then creates the agent with its skills', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: SKILLS });
      if (method === 'GET' && url.pathname === '/ai/v1/agents') return json({ items: [] });
      if (method === 'POST' && url.pathname === '/ai/v1/agents') {
        return json(agent({ id: 5, name: 'Billing Agent', skill_ids: [12] }), 201);
      }
      if (url.pathname === '/ai/v1/agents/5') return json(agent({ id: 5, name: 'Billing Agent', skill_ids: [12] }));
      if (url.pathname === '/ai/v1/agents/5/team') {
        return json({ nodes: [{ id: 5, name: 'Billing Agent', is_active: true, root: true }], edges: [] });
      }
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/agents/new']);
    await screen.findByTestId('agent-form', {}, LAZY);
    expect(screen.getByText('No skills. The agent follows its soul only.')).toBeInTheDocument();
    expect(screen.getByText('No sub-agents. The agent works alone.')).toBeInTheDocument();

    await user.click(screen.getByTestId('agent-save'));
    expect(screen.getByTestId('agent-name-error')).toHaveTextContent('Agent name is required');
    expect(screen.getByTestId('agent-soul-error')).toHaveTextContent('Soul (prompt) is required');
    const name = screen.getByTestId('agent-name');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name.getAttribute('aria-describedby')).toContain('error');
    expect(name).toHaveFocus();
    expect(aiCalls(calls, 'POST', '/ai/v1/agents')).toHaveLength(0);

    await user.type(name, 'Billing Agent');
    expect(screen.queryByTestId('agent-name-error')).not.toBeInTheDocument();
    await user.type(screen.getByTestId('agent-soul'), 'You answer billing questions.');
    expect(screen.queryByTestId('agent-soul-error')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('agent-skills-add'));
    await user.click(screen.getByTestId('agent-skills-add-option-12'));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Remove Customer Handover' })).toBeInTheDocument();
    await user.click(screen.getByTestId('agent-attachments'));
    expect(screen.getByTestId('agent-attachments')).toHaveAttribute('aria-checked', 'true');

    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/agents/5'));
    expect(aiCalls(calls, 'POST', '/ai/v1/agents')[0].body).toEqual({
      name: 'Billing Agent',
      description: '',
      soul: 'You answer billing questions.',
      is_active: true,
      is_attachment_aware: true,
      skill_ids: [12],
      sub_agent_ids: [],
      source_ids: [],
      tools: [],
    });
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The agent has been created successfully');
    expect(await screen.findByTestId('agent-team-node-5', {}, LAZY)).toHaveTextContent('This agent');
  });

  it('shows the team graph, blocks looping picks and puts a 422 cycle refusal next to the Team field', async () => {
    const user = userEvent.setup();
    const agents = [
      agent({ id: 1, name: 'Support Agent', skill_ids: [11], sub_agent_ids: [3] }),
      agent({ id: 2, name: 'Sales Agent' }),
      agent({ id: 3, name: 'Orders Agent', is_active: false }),
      agent({ id: 4, name: 'Escalations Agent', sub_agent_ids: [1] }),
    ];
    const calls = mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: SKILLS });
      if (url.pathname === '/ai/v1/agents') return json({ items: agents });
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(agents[0]);
      if (url.pathname === '/ai/v1/agents/1/team') {
        return json({
          nodes: [
            { id: 1, name: 'Support Agent', is_active: true, root: true },
            { id: 3, name: 'Orders Agent', is_active: false, root: false },
          ],
          edges: [{ from: 1, to: 3 }],
        });
      }
      if (method === 'PUT' && url.pathname === '/ai/v1/agents/1') {
        return json({ detail: 'A loop', code: 'sub_agent_loop', values: { name: '2' } }, 422);
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    expect(screen.getByTestId('agent-name')).toHaveValue('Support Agent');
    const tree = screen.getByTestId('agent-team-tree');
    expect(within(tree).getByTestId('agent-team-node-1')).toHaveTextContent('This agent');
    expect(within(tree).getByTestId('agent-team-node-3')).toHaveTextContent('Orders Agent');
    // Nested lists: the agent's list holds its sub-agents' list (screen-reader structure).
    expect(within(tree).getAllByRole('list')).toHaveLength(2);

    await user.click(screen.getByTestId('agent-team-add'));
    const panel = screen.getByTestId('agent-team-add-panel');
    expect(within(panel).queryByText('Support Agent')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-team-add-option-4')).toBeDisabled();
    expect(within(panel).getByText('Adding it would create a loop')).toBeInTheDocument();
    await user.type(screen.getByTestId('agent-team-add-search'), 'sales');
    expect(within(panel).queryByText('Orders Agent')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('agent-team-add-option-2'));
    await user.keyboard('{Escape}');

    await user.click(screen.getByTestId('agent-save'));
    const error = await screen.findByTestId('agent-team-error');
    expect(error).toHaveTextContent(
      'Sales Agent already hands work back to this agent, so adding it would create a loop.'
    );
    const teamSection = screen.getByTestId('agent-team');
    expect(teamSection).toContainElement(error);
    expect(teamSection).toHaveAttribute('aria-describedby', error.id);
    expect(aiCalls(calls, 'PUT', '/ai/v1/agents/1')[0].body).toMatchObject({ sub_agent_ids: [3, 2] });

    await user.click(screen.getByRole('button', { name: 'Remove Sales Agent' }));
    expect(screen.queryByTestId('agent-team-error')).not.toBeInTheDocument();
    expect(teamSection).not.toHaveAttribute('aria-describedby');
  });

  it('updates an agent and maps field-level 422 errors and server sentences', async () => {
    const user = userEvent.setup();
    const saved = agent({ id: 1, name: 'Support Agent' });
    let putCount = 0;
    mockFetch(({ url, method, body }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: SKILLS });
      if (url.pathname === '/ai/v1/agents') return json({ items: [saved] });
      if (url.pathname === '/ai/v1/agents/1/team') {
        return json({ nodes: [{ id: 1, name: 'Support Agent', is_active: true, root: true }], edges: [] });
      }
      if (method === 'PUT' && url.pathname === '/ai/v1/agents/1') {
        putCount += 1;
        if (putCount === 1) {
          return json(
            {
              detail: [
                { loc: ['body', 'soul'], msg: 'String should have at most 20000 characters', type: 'string_too_long' },
              ],
            },
            422
          );
        }
        if (putCount === 2) return json({ detail: 'Unknown skill ids: [99]', code: 'unknown_skills' }, 422);
        if (putCount === 3) return json({ detail: 'Database is busy' }, 500);
        return json({ ...saved, ...(body as object) });
      }
      if (url.pathname === '/ai/v1/agents/1') return json(saved);
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    await user.clear(screen.getByTestId('agent-name'));
    await user.type(screen.getByTestId('agent-name'), 'Support Desk');

    await user.click(screen.getByTestId('agent-save'));
    // A known Pydantic type is said in the form's own words, not the server's English sentence.
    const soulError = await screen.findByTestId('agent-soul-error');
    expect(soulError).toHaveTextContent('Soul must be 20,000 characters or fewer');
    expect(soulError).not.toHaveTextContent('String should have');
    expect(screen.getByTestId('agent-soul')).toHaveFocus();

    await user.click(screen.getByTestId('agent-save'));
    expect(await screen.findByTestId('agent-skills-error')).toHaveTextContent(
      'Some selected skills no longer exist.'
    );

    await user.click(screen.getByTestId('agent-save'));
    expect(await screen.findByTestId('agent-form-error')).toHaveTextContent('Database is busy');

    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The agent has been updated successfully')
    );
    expect(screen.queryByTestId('agent-form-error')).not.toBeInTheDocument();
  });

  it('follows the reference header and fields: "Agents" breadcrumb, no Description field, the stored description kept', async () => {
    const user = userEvent.setup();
    const saved = agent({ id: 1, name: 'Support Agent', description: 'Set through the API.' });
    const calls = mockFetch(({ url, method, body }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/agents') return json({ items: [saved] });
      if (url.pathname === '/ai/v1/agents/1/team') return json({ nodes: [], edges: [] });
      if (method === 'PUT' && url.pathname === '/ai/v1/agents/1') return json({ ...saved, ...(body as object) });
      if (url.pathname === '/ai/v1/agents/1') return json(saved);
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    // The sidebar keeps its "AI Agents" item; the page breadcrumb root is "Agents".
    expect(screen.getByRole('link', { name: 'Agents' })).toHaveAttribute('href', '/agentic-ai/agents');
    expect(screen.queryByTestId('agent-description')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Description')).not.toBeInTheDocument();

    await user.type(screen.getByTestId('agent-name'), ' 2');
    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(aiCalls(calls, 'PUT', '/ai/v1/agents/1')).toHaveLength(1));
    // A description set through the API is sent back unchanged, never wiped by a save.
    expect((aiCalls(calls, 'PUT', '/ai/v1/agents/1')[0].body as { description: string }).description).toBe(
      'Set through the API.'
    );
  });

  it('asks before leaving with unsaved changes and before testing an unsaved agent', async () => {
    const user = userEvent.setup();
    const saved = agent({ id: 1, name: 'Support Agent' });
    mockFetch(({ url }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: [] });
      if (url.pathname === '/ai/v1/agents') return json({ items: [saved] });
      if (url.pathname === '/ai/v1/agents/1') return json(saved);
      if (url.pathname === '/ai/v1/agents/1/team') return json({ nodes: [], edges: [] });
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/agents/1']);
    await screen.findByTestId('agent-form', {}, LAZY);
    await user.type(screen.getByTestId('agent-name'), ' 2');

    await user.click(screen.getByTestId('agent-open-test'));
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain(
      'You have unsaved changes. Please save first before testing.'
    );
    expect(router.state.location.pathname).toBe('/agentic-ai/agents/1');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByTestId('agent-discard-dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/agentic-ai/agents/1');
    expect(screen.getByTestId('agent-name')).toHaveValue('Support Agent 2');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByTestId('agent-discard-dialog-confirm'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/agents'));
  });

  it('Enter in a picker search filters the list and never saves the agent form', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (url.pathname === '/ai/v1/skills') return json({ items: SKILLS });
      if (method === 'GET' && url.pathname === '/ai/v1/agents') return json({ items: [] });
      if (method === 'POST' && url.pathname === '/ai/v1/agents') {
        return json(agent({ id: 5, name: 'Billing Agent' }), 201);
      }
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/agents/new']);
    await screen.findByTestId('agent-form', {}, LAZY);
    // A valid form, so a stray submit would really save it.
    await user.type(screen.getByTestId('agent-name'), 'Billing Agent');
    await user.type(screen.getByTestId('agent-soul'), 'You answer billing questions.');

    await user.click(screen.getByTestId('agent-skills-add'));
    await user.type(screen.getByTestId('agent-skills-add-search'), 'style{Enter}');
    await flush();

    expect(calls.filter((c) => c.method === 'POST' || c.method === 'PUT')).toHaveLength(0);
    expect(router.state.location.pathname).toBe('/agentic-ai/agents/new');
    const panel = screen.getByTestId('agent-skills-add-panel');
    expect(within(panel).getByText('Response Style')).toBeInTheDocument();
    expect(within(panel).queryByText('Customer Handover')).not.toBeInTheDocument();
  });

  it('shows not-found for an id that is not a number, without asking the API for it', async () => {
    const calls = mockFetch(({ url }) => {
      if (url.pathname === '/ai/v1/skills' || url.pathname === '/ai/v1/agents') return json({ items: [] });
      return undefined;
    });
    const { router } = renderAppRouter(['/agentic-ai/agents/abc']);
    expect(await screen.findByTestId('agent-not-found', {}, LAZY)).toHaveTextContent('This agent was not found.');

    await act(async () => {
      await router.navigate('/agentic-ai/agents/abc/test');
    });
    expect(await screen.findByTestId('console-load-failed', {}, LAZY)).toHaveTextContent(
      'This agent was not found.'
    );

    await act(async () => {
      await router.navigate('/agentic-ai/skills/0');
    });
    expect(await screen.findByTestId('skill-load-failed', {}, LAZY)).toHaveTextContent('This skill was not found.');

    const asked = calls.map((c) => c.url.pathname);
    expect(asked.filter((path) => /\/(agents|skills)\/[^/]+/.test(path))).toEqual([]);
  });

  it('shows a not-found state for an unknown agent', async () => {
    mockFetch(({ url }) => {
      if (url.pathname === '/ai/v1/agents/77') return json({ detail: 'Agent not found' }, 404);
      if (url.pathname === '/ai/v1/agents/77/team') return json({ detail: 'Agent not found' }, 404);
      if (url.pathname === '/ai/v1/skills' || url.pathname === '/ai/v1/agents') return json({ items: [] });
      return undefined;
    });
    renderAppRouter(['/agentic-ai/agents/77']);
    expect(await screen.findByTestId('agent-not-found', {}, LAZY)).toHaveTextContent('This agent was not found.');
  });
});

describe('Phase 7 S2 — Skills', () => {
  it('validates and creates a skill', async () => {
    const user = userEvent.setup();
    const calls = mockFetch(({ url, method }) => {
      if (method === 'POST' && url.pathname === '/ai/v1/skills') {
        return json({ id: 9, name: 'CRM Lookup', description: 'Finds the customer', instructions: 'Look up.', updated_at: null }, 201);
      }
      if (url.pathname === '/ai/v1/skills/9') {
        return json({ id: 9, name: 'CRM Lookup', description: 'Finds the customer', instructions: 'Look up.', updated_at: null });
      }
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/skills/new']);
    await screen.findByTestId('skill-form', {}, LAZY);
    await user.click(screen.getByTestId('skill-save'));
    expect(screen.getByTestId('skill-name-error')).toHaveTextContent('Skill name is required');
    expect(screen.getByTestId('skill-instructions-error')).toHaveTextContent('Default instructions are required');
    expect(screen.getByTestId('skill-name')).toHaveFocus();
    expect(aiCalls(calls, 'POST', '/ai/v1/skills')).toHaveLength(0);

    await user.type(screen.getByTestId('skill-name'), 'CRM Lookup');
    await user.type(screen.getByTestId('skill-description'), 'Finds the customer');
    await user.type(screen.getByTestId('skill-instructions'), 'Look up.');
    await user.click(screen.getByTestId('skill-save'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/agentic-ai/skills/9'));
    expect(aiCalls(calls, 'POST', '/ai/v1/skills')[0].body).toEqual({
      name: 'CRM Lookup',
      description: 'Finds the customer',
      instructions: 'Look up.',
    });
    expect(await screen.findByRole('button', { name: 'Update skill' }, LAZY)).toBeInTheDocument();
    expect(screen.getByTestId('skill-name')).toHaveValue('CRM Lookup');
    expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The skill has been created successfully');
  });

  it('updates a skill and shows field errors from the server', async () => {
    const user = userEvent.setup();
    let puts = 0;
    mockFetch(({ url, method, body }) => {
      if (method === 'PUT' && url.pathname === '/ai/v1/skills/11') {
        puts += 1;
        if (puts === 1) {
          return json(
            {
              detail: [
                { loc: ['body', 'name'], msg: 'Name is taken', type: 'value_error' },
                {
                  loc: ['body', 'instructions'],
                  msg: 'String should have at most 20000 characters',
                  type: 'string_too_long',
                },
              ],
            },
            422
          );
        }
        return json({ ...SKILLS[0], ...(body as object) });
      }
      if (url.pathname === '/ai/v1/skills/11') return json(SKILLS[0]);
      return undefined;
    });
    renderAppRouter(['/agentic-ai/skills/11']);
    await screen.findByTestId('skill-form', {}, LAZY);
    await user.type(screen.getByTestId('skill-instructions'), ' Always.');
    await user.click(screen.getByTestId('skill-save'));
    // A type the form does not know keeps the server's text; a known one is the form's own words.
    expect(await screen.findByTestId('skill-name-error')).toHaveTextContent('Name is taken');
    expect(screen.getByTestId('skill-instructions-error')).toHaveTextContent(
      'Default instructions must be 20,000 characters or fewer'
    );
    expect(screen.getByTestId('skill-name')).toHaveFocus();
    await user.click(screen.getByTestId('skill-save'));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.map((t) => t.title)).toContain('The skill has been updated successfully')
    );
  });

  it('lists skills, searches and deletes one used by an agent', async () => {
    const user = userEvent.setup();
    let skills = [...SKILLS];
    const calls = mockFetch(({ url, method }) => {
      if (method === 'DELETE' && url.pathname === '/ai/v1/skills/12') {
        skills = skills.filter((s) => s.id !== 12);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/ai/v1/skills') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        return json({ items: skills.filter((s) => s.name.toLowerCase().includes(q)) });
      }
      if (url.pathname === '/ai/v1/agents') {
        return json({ items: [agent({ id: 1, name: 'Support Agent', skill_ids: [12] })] });
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/skills']);
    const card = await screen.findByTestId('skill-card-12', {}, LAZY);
    expect(within(card).getByText('No description provided')).toBeInTheDocument();
    expect(within(screen.getByTestId('skill-card-11')).getByText('Polite and short answers')).toBeInTheDocument();

    await user.type(screen.getByTestId('skills-search'), 'handover');
    await waitFor(() => expect(screen.queryByTestId('skill-card-11')).not.toBeInTheDocument());

    await user.click(screen.getByTestId('skill-menu-12'));
    await user.click(screen.getByTestId('skill-menu-12-delete'));
    const dialog = await screen.findByTestId('skill-delete-dialog');
    expect(await within(dialog).findByTestId('skill-delete-dependents')).toHaveTextContent('Support Agent');
    await user.click(screen.getByTestId('skill-delete-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('skill-card-12')).not.toBeInTheDocument());
    expect(aiCalls(calls, 'DELETE', '/ai/v1/skills/12')).toHaveLength(1);
    expect(await screen.findByText('No skills match your search.')).toBeInTheDocument();
  });
});

describe('Phase 7 S2 — Test Console', () => {
  const SUPPORT = agent({ id: 1, name: 'Support Agent' });

  function consoleFetch(onTest: (call: Call) => Response): Call[] {
    return mockFetch((call) => {
      const { url, method } = call;
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') return onTest(call);
      if (method === 'DELETE' && url.pathname.startsWith('/ai/v1/agents/1/test/')) {
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
  }

  it('streams a run: tool card, reply, status, tokens and a polite announcement', async () => {
    const user = userEvent.setup();
    const events =
      sse('run_started', { run_id: 41 }) +
      sse('tool_call', { name: 'delegate_to_sales_agent', arguments: { task: 'price of the X200' } }) +
      sse('tool_result', { name: 'delegate_to_sales_agent', ok: true, excerpt: 'The X200 costs 10 EGP' }) +
      sse('done', {
        run_id: 41,
        status: 'replied',
        reply: 'The X200 costs 10 EGP.',
        error: null,
        input_tokens: 1200,
        output_tokens: 30,
      });
    const cut = Math.floor(events.length / 2);
    const calls = consoleFetch(() => streamResponse([events.slice(0, 17), events.slice(17, cut), events.slice(cut)]));

    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    // Reference header: one title "Test Chat: {agent}" (no breadcrumb trail), then the status.
    expect(screen.getByRole('heading', { level: 1, name: 'Test Chat: Support Agent' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Support Agent' })).not.toBeInTheDocument();
    expect(screen.getByText('Test Support Agent')).toBeInTheDocument();
    expect(screen.getByText('Send a message to start testing this agent.')).toBeInTheDocument();

    const input = screen.getByTestId('console-input');
    expect(screen.getByLabelText('Message the agent')).toBe(input);
    await user.type(input, 'How much is the X200?{Shift>}{Enter}{/Shift}Thanks');
    expect(input).toHaveValue('How much is the X200?\nThanks');
    expect(aiCalls(calls, 'POST', '/ai/v1/agents/1/test')).toHaveLength(0);
    await user.keyboard('{Enter}');

    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('The X200 costs 10 EGP.');
    expect(screen.getByTestId('console-user-message')).toHaveTextContent('How much is the X200?');
    const tool = screen.getByText('delegate_to_sales_agent').closest('[data-testid^="console-tool-"]') as HTMLElement;
    expect(within(tool).getByText('Succeeded')).toBeInTheDocument();
    expect(within(tool).getByText(/price of the X200/)).toBeInTheDocument();
    expect(within(tool).getByText('The X200 costs 10 EGP')).toBeInTheDocument();
    expect(screen.getByTestId('console-outcome')).toHaveTextContent('Replied');
    expect(screen.getByTestId('console-tokens')).toHaveTextContent('Tokens: 1,200 in · 30 out');
    const announcer = screen.getByTestId('console-announcer');
    expect(announcer).toHaveAttribute('aria-live', 'polite');
    expect(announcer).toHaveTextContent('The agent replied: The X200 costs 10 EGP.');
    expect(input).toHaveValue('');

    const post = aiCalls(calls, 'POST', '/ai/v1/agents/1/test')[0];
    expect(post.headers.get('Accept')).toBe('text/event-stream');
    expect(post.headers.get('X-Omni-Workspace-Id')).toBe('100');
    const body = post.body as { session_key: string; message: string };
    expect(body.message).toBe('How much is the X200?\nThanks');
    expect(body.session_key).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
  });

  it('New conversation deletes the session and continues with a new key', async () => {
    const user = userEvent.setup();
    const calls = consoleFetch(() =>
      streamResponse([sse('done', { status: 'handover', reply: '', error: 'Tools failed twice in a row' })])
    );

    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Cancel my order{Enter}');
    expect(await screen.findByTestId('console-outcome')).toHaveTextContent('Handed over');
    expect(screen.getByTestId('console-outcome-error')).toHaveTextContent('Tools failed twice in a row');
    expect(screen.queryByTestId('console-agent-reply')).not.toBeInTheDocument();
    const firstKey = (aiCalls(calls, 'POST', '/ai/v1/agents/1/test')[0].body as { session_key: string }).session_key;

    await user.click(screen.getByTestId('console-new-conversation'));
    await waitFor(() => expect(screen.queryByTestId('console-transcript')).not.toBeInTheDocument());
    const deletes = calls.filter((c) => c.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url.pathname).toBe(`/ai/v1/agents/1/test/${firstKey}`);
    expect(screen.getByTestId('console-announcer')).toHaveTextContent('New conversation started.');

    await user.type(screen.getByTestId('console-input'), 'Hello again{Enter}');
    await screen.findByTestId('console-outcome');
    const posts = aiCalls(calls, 'POST', '/ai/v1/agents/1/test');
    const secondKey = (posts[1].body as { session_key: string }).session_key;
    expect(secondKey).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
    expect(secondKey).not.toBe(firstKey);
  });

  it('shows failures, refused requests, a dropped stream and Stop', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    consoleFetch((call) => {
      attempt += 1;
      if (attempt === 1) {
        return streamResponse([sse('done', { status: 'failed', reply: '', error: 'No LLM provider is configured' })]);
      }
      if (attempt === 2) return json({ detail: 'Agent not found' }, 404);
      if (attempt === 3) return streamResponse([sse('run_started', { run_id: 3 })]);
      return streamResponse([sse('run_started', { run_id: 4 }), sse('tool_call', { name: 'lookup', arguments: {} })], {
        signal: call.signal,
        keepOpen: true,
      });
    });

    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    const input = screen.getByTestId('console-input');

    await user.type(input, 'one{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(1));
    expect(screen.getAllByTestId('console-outcome')[0]).toHaveTextContent('Failed');
    expect(screen.getAllByTestId('console-outcome')[0]).toHaveTextContent('No LLM provider is configured');

    await user.type(input, 'two{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(2));
    expect(screen.getAllByTestId('console-outcome')[1]).toHaveTextContent('Agent not found');

    await user.type(input, 'three{Enter}');
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(3));
    expect(screen.getAllByTestId('console-outcome')[2]).toHaveTextContent(
      'The connection closed before the run finished.'
    );

    await user.type(input, 'four{Enter}');
    expect(await screen.findByText('lookup')).toBeInTheDocument();
    expect(screen.getByTestId('console-working')).toHaveTextContent('The agent is working…');
    await act(async () => {
      fireEvent.click(screen.getByTestId('console-stop'));
    });
    await waitFor(() => expect(screen.getAllByTestId('console-outcome')).toHaveLength(4));
    expect(screen.getAllByTestId('console-outcome')[3]).toHaveTextContent('Stopped');
    expect(screen.getByTestId('console-announcer')).toHaveTextContent('The run was stopped.');
    expect(screen.queryByTestId('console-working')).not.toBeInTheDocument();
  });

  it('New conversation drops a run still streaming: its late events and its end change nothing', async () => {
    const user = userEvent.setup();
    const dropped = heldStream();
    const live = heldStream();
    const streams = [dropped, live];
    const calls = consoleFetch(() => (streams.shift() as ReturnType<typeof heldStream>).response);

    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'First question{Enter}');
    expect(await screen.findByTestId('console-working')).toBeInTheDocument();

    await user.click(screen.getByTestId('console-new-conversation'));
    expect(screen.queryByTestId('console-transcript')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('console-new-conversation')).toBeEnabled());

    await user.type(screen.getByTestId('console-input'), 'Second question{Enter}');
    expect(await screen.findByTestId('console-working')).toBeInTheDocument();

    // The dropped run still delivers a reply, then its stream ends.
    await act(async () => {
      dropped.push(sse('done', { status: 'replied', reply: 'Late answer', error: null }));
      dropped.close();
    });
    await flush();
    expect(screen.queryByText('Late answer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('console-outcome')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('console-user-message').map((el) => el.textContent)).toEqual([
      'You: Second question',
    ]);
    // The live run is still running: the dropped one did not end it.
    expect(screen.getByTestId('console-working')).toBeInTheDocument();
    expect(screen.getByTestId('console-stop')).toBeInTheDocument();

    await act(async () => {
      live.push(sse('done', { status: 'replied', reply: 'Second answer', error: null }));
      live.close();
    });
    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('Second answer');
    const [first, second] = aiCalls(calls, 'POST', '/ai/v1/agents/1/test').map(
      (c) => (c.body as { session_key: string }).session_key
    );
    expect(second).not.toBe(first);
  });

  it('a message typed while New conversation resets waits for it, then uses the new session', async () => {
    const user = userEvent.setup();
    let releaseDelete: (() => void) | null = null;
    const calls = mockFetch(({ url, method }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') {
        return streamResponse([sse('done', { status: 'replied', reply: 'Hi there', error: null })]);
      }
      if (method === 'DELETE') {
        return new Promise<Response>((resolve) => {
          releaseDelete = () => resolve(new Response(null, { status: 204 }));
        });
      }
      return undefined;
    });

    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    const input = screen.getByTestId('console-input');
    await user.type(input, 'First{Enter}');
    await screen.findByTestId('console-agent-reply');
    const firstKey = (aiCalls(calls, 'POST', '/ai/v1/agents/1/test')[0].body as { session_key: string }).session_key;

    await user.click(screen.getByTestId('console-new-conversation'));
    expect(screen.queryByTestId('console-transcript')).not.toBeInTheDocument();
    expect(screen.getByTestId('console-new-conversation')).toBeDisabled();

    // The old session is still being forgotten: nothing is sent yet, the draft stays.
    await user.type(input, 'Second{Enter}');
    expect(aiCalls(calls, 'POST', '/ai/v1/agents/1/test')).toHaveLength(1);
    expect(input).toHaveValue('Second');
    expect(screen.getByTestId('console-send')).toBeDisabled();

    await act(async () => releaseDelete?.());
    await waitFor(() => expect(screen.getByTestId('console-new-conversation')).toBeEnabled());
    expect(input).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('Hi there');
    expect(screen.getByTestId('console-user-message')).toHaveTextContent('Second');
    const posts = aiCalls(calls, 'POST', '/ai/v1/agents/1/test');
    expect(posts).toHaveLength(2);
    expect((posts[1].body as { session_key: string }).session_key).not.toBe(firstKey);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.pathname)).toEqual([
      `/ai/v1/agents/1/test/${firstKey}`,
    ]);
  });

  it('says a lost connection in the UI language instead of the browser error text', async () => {
    const user = userEvent.setup();
    consoleFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Hello{Enter}');
    const outcome = await screen.findByTestId('console-outcome');
    expect(outcome).toHaveTextContent('Failed');
    expect(outcome).toHaveTextContent('The connection closed before the run finished.');
    expect(outcome).not.toHaveTextContent('Failed to fetch');
  });

  it('starts over, cancelling the running run, when the URL moves to another agent', async () => {
    const user = userEvent.setup();
    const SALES = agent({ id: 2, name: 'Sales Agent' });
    const calls = mockFetch(({ url, method, signal }) => {
      if (method === 'GET' && url.pathname === '/ai/v1/agents/1') return json(SUPPORT);
      if (method === 'GET' && url.pathname === '/ai/v1/agents/2') return json(SALES);
      if (method === 'POST' && url.pathname === '/ai/v1/agents/1/test') {
        return streamResponse([sse('run_started', { run_id: 9 })], { signal, keepOpen: true });
      }
      return undefined;
    });

    const { router } = renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    await user.type(screen.getByTestId('console-input'), 'Hello{Enter}');
    expect(await screen.findByTestId('console-working')).toBeInTheDocument();

    await act(async () => {
      await router.navigate('/agentic-ai/agents/2/test');
    });
    expect(await screen.findByText('Test Sales Agent')).toBeInTheDocument();
    expect(aiCalls(calls, 'POST', '/ai/v1/agents/1/test')[0].signal?.aborted).toBe(true);
    expect(screen.queryByTestId('console-transcript')).not.toBeInTheDocument();
    expect(screen.queryByTestId('console-working')).not.toBeInTheDocument();
  });

  it('renders RTL in Arabic with the user message on the end side', async () => {
    const user = userEvent.setup();
    setAppLocale('ar');
    consoleFetch(() => streamResponse([sse('done', { status: 'replied', reply: 'أهلًا', error: null, input_tokens: 5, output_tokens: 2 })]));
    renderAppRouter(['/agentic-ai/agents/1/test']);
    await screen.findByTestId('agent-test-console', {}, LAZY);
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText('أرسل رسالة لبدء اختبار هذا الوكيل.')).toBeInTheDocument();
    await user.type(screen.getByTestId('console-input'), 'مرحبا{Enter}');
    expect(await screen.findByTestId('console-agent-reply')).toHaveTextContent('أهلًا');
    expect(screen.getByTestId('console-user-message').parentElement).toHaveClass('justify-end');
    expect(screen.getByTestId('console-outcome')).toHaveTextContent('تم الرد');
  });
});
