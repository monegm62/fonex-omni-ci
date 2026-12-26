import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import type { InboxConversationDetail, InboxMessageItem } from '@/app/api';
import { InboxComposer } from '@/modules/inbox/InboxComposer';
import { resetAssistStatusCache } from '@/modules/inbox/useAgentAssist';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { renderWithProviders } from './renderWithProviders';

/** Agent Assist (Phase 7 add-on, wayfinder #26): the suggested-reply card above the composer. */

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

const SUGGESTION = {
  id: 31,
  mode: 'first_reply',
  text: 'Yes, you can return it within 14 days.',
  sources: [{ id: 4, name: 'Returns policy' }],
  grounded: true,
  coverage: 'full',
  language: 'en',
};

function seed(options: { humanReplied?: boolean; isAssignee?: boolean } = {}) {
  useAuthStore.setState({
    accessToken: 'jwt-assist',
    initialized: true,
    isAuthenticated: true,
    role: 'agent',
    selectedWorkspaceId: 100,
    user: {
      id: 3,
      chatwoot_user_id: 10,
      name: 'Agent Demo',
      email: 'agent@demo.local',
      initials: 'AD',
      role: 'agent',
      preferred_locale: 'en',
    },
    activeWorkspace: { id: 100, name: 'Acme Demo' },
  });
  const assignee = options.isAssignee ?? true;
  const conv = {
    id: 501,
    display_id: 42,
    status: 'open',
    can_reply: true,
    is_bot_handled: false,
    channel: { id: 10, inbox_id: 101, name: 'Acme WhatsApp', kind: 'webchat' },
    labels: [],
    read_only: false,
    investigate_mode: false,
    is_assignee: assignee,
    requires_join: !assignee,
    can_join: !assignee,
    can_whisper: true,
    can_write: assignee,
  } as unknown as InboxConversationDetail;
  const message = (id: number, type: 'incoming' | 'outgoing', content: string): InboxMessageItem =>
    ({
      id,
      conversation_id: 501,
      content,
      message_type: type,
      mode: 'message',
      private: false,
      sender_type: type === 'incoming' ? 'Contact' : 'User',
    }) as InboxMessageItem;
  const messages = [message(9001, 'incoming', 'Can I return my order?')];
  if (options.humanReplied) messages.push(message(9002, 'outgoing', 'Let me check.'));
  useInboxStore.setState({ activeConversation: conv, messages, labels: [], cannedResponses: [] });
}

function mockAi(
  options: {
    enabled?: boolean;
    suggestion?: object;
    status?: string;
    reason?: string;
    httpStatus?: number;
    gate?: Promise<void>;
    /** The stored "Auto-suggestions" switch of conversation 501. */
    auto?: boolean;
    autoSaveFails?: boolean;
    autoSaveGate?: Promise<void>;
  } = {}
) {
  const calls: Call[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, url, body });
    if (url.endsWith('/assist/status')) {
      return new Response(JSON.stringify({ enabled: options.enabled ?? true }), { status: 200 });
    }
    if (url.endsWith('/assist/conversations/501/auto')) {
      if (method === 'PUT') {
        await options.autoSaveGate;
        if (options.autoSaveFails) return new Response('{}', { status: 503 });
        options.auto = body?.on === true;
      }
      return new Response(JSON.stringify({ on: options.auto ?? false }), { status: 200 });
    }
    if (url.endsWith('/assist/suggest')) {
      const mode = body?.mode;
      const { status, reason } = options; // as they were when asked
      if (options.gate) await options.gate;
      if (options.httpStatus) return new Response('{}', { status: options.httpStatus });
      if (status) {
        return new Response(JSON.stringify({ status, reason: reason ?? 'cost_cap' }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({ status: 'ready', suggestion: { ...SUGGESTION, mode, ...options.suggestion } }),
        { status: 200 }
      );
    }
    if (url.includes('/assist/suggestions/')) return new Response(null, { status: 204 });
    return new Response('{}', { status: 404 });
  });
  return { calls, spy };
}

function renderComposer(onSend = vi.fn()) {
  renderWithProviders(
    <InboxComposer
      onSend={onSend}
      onJoin={vi.fn()}
      onUpdateLabels={vi.fn()}
      onOpenTemplate={vi.fn()}
      onOpenCannedManager={vi.fn()}
    />
  );
  return onSend;
}

const suggestCalls = (calls: Call[]) => calls.filter((c) => c.url.endsWith('/assist/suggest'));
const events = (calls: Call[]) =>
  calls.filter((c) => c.url.includes('/assist/suggestions/')).map((c) => c.body);

describe('Agent Assist card', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    resetAssistStatusCache();
    await act(async () => {
      await setAppLocale('en');
    });
  });

  it('drafts the first reply when the assigned agent opens the conversation', async () => {
    seed();
    const { calls } = mockAi();
    renderComposer();

    const card = await screen.findByTestId('assist-card');
    expect(card).toHaveTextContent('Yes, you can return it within 14 days.');
    expect(screen.getByTestId('assist-source-4')).toHaveTextContent('Returns policy');
    expect(suggestCalls(calls).map((c) => c.body)).toEqual([{ conversation_id: 501, mode: 'first_reply' }]);
    expect(calls.find((c) => c.url.endsWith('/assist/status'))?.url).toContain('/ai/v1/assist/status');
    await waitFor(() => expect(events(calls)).toEqual([{ type: 'shown' }]));
    // Never auto-inserted.
    expect(screen.getByTestId('composer-textarea')).toHaveValue('');
  });

  it('inserts through the composer, then reports what was sent', async () => {
    seed();
    const { calls } = mockAi();
    const onSend = renderComposer();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('assist-insert'));
    const box = screen.getByTestId('composer-textarea');
    expect(box).toHaveValue('Yes, you can return it within 14 days.');
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(box).toHaveFocus(); // the button that was pressed is gone with the card

    await user.type(box, ' Thanks!');
    await user.click(screen.getByTestId('composer-send-btn'));

    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'message', content: 'Yes, you can return it within 14 days. Thanks!' })
    );
    await waitFor(() =>
      expect(events(calls)).toEqual([
        { type: 'shown' },
        { type: 'inserted' },
        { type: 'sent', text: 'Yes, you can return it within 14 days. Thanks!' },
      ])
    );
    expect(calls.filter((c) => c.url.includes('/suggestions/31/events'))).toHaveLength(3);
  });

  it('records thumbs feedback as a pressed toggle', async () => {
    seed();
    const { calls } = mockAi();
    renderComposer();
    const user = userEvent.setup();

    const down = await screen.findByRole('button', { name: 'Not helpful' });
    await user.click(down);

    expect(down).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Helpful' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(events(calls)).toContainEqual({ type: 'feedback', value: 'down' }));
  });

  it('shows nothing at all when the workspace switch is Off', async () => {
    seed();
    const { calls } = mockAi({ enabled: false });
    renderComposer();

    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/assist/status'))).toBe(true));
    await act(async () => {});
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('assist-suggest-btn')).not.toBeInTheDocument();
    expect(suggestCalls(calls)).toHaveLength(0);
  });

  it('after the first agent reply only offers the on-demand button', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi();
    renderComposer();
    const user = userEvent.setup();

    const button = await screen.findByTestId('assist-suggest-btn');
    expect(button).toHaveTextContent('Suggest a reply');
    expect(suggestCalls(calls)).toHaveLength(0);

    await user.click(button);

    expect(await screen.findByTestId('assist-card')).toBeInTheDocument();
    expect(suggestCalls(calls).map((c) => c.body)).toEqual([{ conversation_id: 501, mode: 'on_demand' }]);
  });

  it('never pushes a draft over text the agent already typed; the button brings it', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ gate });
    renderComposer();
    const user = userEvent.setup();

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));
    await user.type(screen.getByTestId('composer-textarea'), 'Hello');
    await act(async () => {
      release();
      await gate;
    });
    await act(async () => {});

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('assist-suggest-btn'));
    expect(await screen.findByTestId('assist-card')).toBeInTheDocument();
    await user.click(screen.getByTestId('assist-insert'));
    expect(screen.getByTestId('composer-textarea')).toHaveValue('Hello Yes, you can return it within 14 days.');
  });

  it.each([
    ['none', [], 'No knowledge base source — review before sending'],
    ['partial', SUGGESTION.sources, 'The source covers part of the question — review before sending'],
  ])('badges a draft whose source coverage is %s', async (coverage, sources, badge) => {
    seed();
    mockAi({ suggestion: { coverage, sources, grounded: sources.length > 0 } });
    renderComposer();

    expect(await screen.findByTestId('assist-badge')).toHaveTextContent(badge);
    expect(screen.queryAllByTestId('assist-source-4')).toHaveLength(sources.length);
  });

  it('puts no badge on a fully covered draft', async () => {
    seed();
    mockAi();
    renderComposer();

    await screen.findByTestId('assist-source-4');
    expect(screen.queryByTestId('assist-badge')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insert into reply' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close suggestion' })).toBeInTheDocument();
  });

  it('says there is no knowledge base source when the draft was withheld', async () => {
    seed();
    mockAi({ status: 'skipped', reason: 'no_kb_source' });
    renderComposer();

    expect(await screen.findByTestId('assist-notice')).toHaveTextContent('No knowledge base source found');
    expect(screen.queryByTestId('assist-retry')).not.toBeInTheDocument();
  });

  it.each([
    ['a provider error', { status: 'unavailable', reason: 'provider_error' }],
    ['a failed request', { httpStatus: 503 }],
    ['a missing AI provider', { status: 'unavailable', reason: 'no_provider' }],
  ])('offers to try again after %s', async (_name, failure) => {
    seed({ humanReplied: true });
    const { calls } = mockAi(failure);
    renderComposer();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('assist-suggest-btn'));
    const notice = await screen.findByTestId('assist-notice');
    expect(notice).not.toHaveTextContent('No suggestion available right now.');
    await user.click(screen.getByTestId('assist-retry'));

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(2));
    expect(suggestCalls(calls)[1].body).toEqual({ conversation_id: 501, mode: 'on_demand' });
  });

  it('Retry shows its draft even when the agent has typed meanwhile', async () => {
    seed();
    const failure: { httpStatus?: number } = { httpStatus: 503 };
    mockAi(failure);
    renderComposer();
    const user = userEvent.setup();

    const retry = await screen.findByTestId('assist-retry');
    await user.type(screen.getByTestId('composer-textarea'), 'Hello');
    delete failure.httpStatus;
    await user.click(retry);

    expect(await screen.findByTestId('assist-text')).toBeInTheDocument();
  });

  it('does not count a draft as shown while another tab hides the card', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ gate });
    renderComposer();
    const user = userEvent.setup();

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));
    await user.click(screen.getByTestId('composer-tab-note'));
    await act(async () => {
      release();
      await gate;
    });
    await act(async () => {});
    expect(events(calls)).toEqual([]);

    await user.click(screen.getByTestId('composer-tab-message'));
    await waitFor(() => expect(events(calls)).toEqual([{ type: 'shown' }]));
  });

  it('removes the first-reply card when a reply arrives from elsewhere', async () => {
    seed();
    mockAi();
    renderComposer();

    await screen.findByTestId('assist-card');
    act(() => {
      const { messages } = useInboxStore.getState();
      const reply = { ...messages[0], id: 9002, message_type: 'outgoing', sender_type: 'User' } as InboxMessageItem;
      useInboxStore.setState({ messages: [...messages, reply] });
    });

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
  });

  it.each([
    ['the customer writes again', { id: 9003 }],
    ['a reply arrives from elsewhere', { id: 9002, message_type: 'outgoing', sender_type: 'User' }],
  ])('cancels the first draft still being written when %s', async (_name, change) => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ gate });
    renderComposer();

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({ messages: [...messages, { ...messages[0], ...change } as InboxMessageItem] });
    });
    await act(async () => {
      release();
      await gate;
    });
    await act(async () => {});

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('assist-suggest-btn')).toBeEnabled();
  });

  it('a second click on the same thumb clears it', async () => {
    seed();
    const { calls } = mockAi();
    renderComposer();
    const user = userEvent.setup();

    const up = await screen.findByRole('button', { name: 'Helpful' });
    await user.click(up);
    await user.click(up);

    expect(up).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(events(calls)).toContainEqual({ type: 'feedback', value: null }));
  });

  it('forgets a held draft once the agent has answered', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ gate });
    renderComposer();
    const user = userEvent.setup();

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));
    await user.type(screen.getByTestId('composer-textarea'), 'Hello');
    await act(async () => {
      release();
      await gate;
    });
    await user.click(screen.getByTestId('composer-send-btn'));
    await user.click(screen.getByTestId('assist-suggest-btn'));

    // Asked anew, not the draft written before the agent's answer.
    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(2));
  });

  it('drops the draft and any pending request when the agent answers without it', async () => {
    seed();
    const { calls } = mockAi();
    renderComposer();
    const user = userEvent.setup();

    await screen.findByTestId('assist-card');
    await user.type(screen.getByTestId('composer-textarea'), 'My own answer');
    await user.click(screen.getByTestId('composer-send-btn'));

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(events(calls)).toEqual([{ type: 'shown' }]);
  });

  it('asks for the first draft again once the voice note is transcribed', async () => {
    seed();
    const options = { status: 'skipped' as string | undefined, reason: 'transcript_pending' };
    const { calls } = mockAi(options);
    renderComposer();
    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));

    options.status = undefined;
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({
        messages: [{ ...messages[0], content_attributes: { omni_transcript: { status: 'done' } } }],
      });
    });

    expect(await screen.findByTestId('assist-text')).toHaveTextContent('Yes, you can return it');
    expect(suggestCalls(calls)).toHaveLength(2);
  });

  it('forgets a held draft when the customer writes again', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ gate });
    renderComposer();
    const user = userEvent.setup();

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(1));
    await user.type(screen.getByTestId('composer-textarea'), 'Hello');
    await act(async () => {
      release();
      await gate;
    });
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({ messages: [...messages, { ...messages[0], id: 9003 }] });
    });
    await user.click(screen.getByTestId('assist-suggest-btn'));

    await waitFor(() => expect(suggestCalls(calls)).toHaveLength(2));
  });

  it('says so when no suggestion can be made on demand', async () => {
    seed({ humanReplied: true });
    mockAi({ status: 'unavailable' });
    renderComposer();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('assist-suggest-btn'));

    expect(await screen.findByTestId('assist-notice')).toHaveTextContent(
      'AI spending cap reached for this conversation or month.'
    );
  });

  it('only lives on the Messages tab and not for an agent who has not joined', async () => {
    seed();
    const { calls } = mockAi();
    renderComposer();
    const user = userEvent.setup();

    await screen.findByTestId('assist-card');
    await user.click(screen.getByTestId('composer-tab-note'));
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('assist-suggest-btn')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('composer-tab-message'));
    expect(screen.getByTestId('assist-card')).toBeInTheDocument();
    expect(suggestCalls(calls)).toHaveLength(1);
  });

  it('does not ask for a draft before the agent joins', async () => {
    seed({ isAssignee: false });
    const { calls } = mockAi();
    renderComposer();

    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/assist/status'))).toBe(true));
    await act(async () => {});
    expect(suggestCalls(calls)).toHaveLength(0);
    expect(screen.queryByTestId('assist-suggest-btn')).not.toBeInTheDocument();
  });

  it('closing the card while a draft is being written cancels it for good', async () => {
    seed();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls, spy } = mockAi({ gate });
    renderComposer();
    const user = userEvent.setup();

    await screen.findByTestId('assist-loading');
    await user.click(screen.getByTestId('assist-dismiss'));
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    const suggestInit = spy.mock.calls.find(([input]) => String(input).endsWith('/assist/suggest'))?.[1];
    expect(suggestInit?.signal?.aborted).toBe(true);
    expect(screen.getByTestId('composer-textarea')).toHaveFocus();

    await act(async () => {
      release();
      await gate;
    });
    await act(async () => {});

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(suggestCalls(calls)).toHaveLength(1);
    expect(events(calls)).toEqual([]);
  });

  it('dismisses the card and shows the Arabic labels', async () => {
    seed();
    mockAi();
    await act(async () => {
      await setAppLocale('ar');
    });
    renderComposer();
    const user = userEvent.setup();

    const card = await screen.findByTestId('assist-card');
    expect(card).toHaveTextContent('رد مقترح');
    expect(screen.getByRole('button', { name: 'إدراج في الرد' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'إغلاق الاقتراح' }));
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('assist-suggest-btn')).toBeInTheDocument();
  });
});

/** Owner rule 2026-12-23: with the switch On, every new customer message gets one suggestion. */
describe('Agent Assist auto-suggestions', () => {
  const settle = (ms = 3000) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const user = () => userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) });

  function receive(id: number, patch: Partial<InboxMessageItem> = {}): void {
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({ messages: [...messages, { ...messages[0], content_attributes: {}, id, ...patch }] });
    });
  }
  const reply = { message_type: 'outgoing', sender_type: 'User' } as const;
  const theSwitch = () => screen.findByRole('switch', { name: 'Auto-suggestions' });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    resetAssistStatusCache();
    await act(async () => {
      await setAppLocale('en');
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is Off by default, and then a new customer message asks for nothing', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi();
    renderComposer();

    expect(await theSwitch()).toHaveAttribute('aria-checked', 'false');
    receive(9003);
    await settle();

    expect(suggestCalls(calls)).toHaveLength(0);
  });

  it('turning it On saves it for the conversation and suggests for the unanswered message', async () => {
    seed({ humanReplied: true });
    receive(9003);
    const { calls } = mockAi();
    renderComposer();

    await user().click(await theSwitch());
    await settle();

    expect(await theSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ on: true }]);
    expect(suggestCalls(calls).map((c) => c.body)).toEqual([{ conversation_id: 501, mode: 'on_demand' }]);
    expect(await screen.findByTestId('assist-card')).toBeInTheDocument();
    expect(screen.getByTestId('composer-textarea')).toHaveValue('');
  });

  it('asks once for a burst of customer messages, after the last one', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ auto: true });
    renderComposer();
    await theSwitch();
    await settle();

    for (const id of [9003, 9004, 9005]) {
      receive(id);
      await settle(500);
    }
    expect(suggestCalls(calls)).toHaveLength(0);
    await settle();

    expect(suggestCalls(calls)).toHaveLength(1);
  });

  it('restores the switch and makes one request, not a first-reply one, before any reply', async () => {
    seed();
    const { calls } = mockAi({ auto: true });
    renderComposer();

    expect(await theSwitch()).toHaveAttribute('aria-checked', 'true');
    await settle();

    expect(screen.getByTestId('assist-card')).toBeInTheDocument();
    expect(suggestCalls(calls).map((c) => c.body)).toEqual([{ conversation_id: 501, mode: 'on_demand' }]);

    await user().click(await theSwitch());
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);
  });

  it('never shows the older suggestion once the customer has written again', async () => {
    seed({ humanReplied: true });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const options: Parameters<typeof mockAi>[0] = { auto: true, gate, suggestion: { text: 'Old answer' } };
    const { calls } = mockAi(options);
    renderComposer();
    await theSwitch();
    receive(9003);
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);

    receive(9004);
    await act(async () => {
      release();
      await gate;
    });
    expect(screen.queryByText('Old answer')).not.toBeInTheDocument();

    options.gate = undefined;
    options.suggestion = { id: 32, text: 'New answer' };
    await settle();
    expect(await screen.findByTestId('assist-text')).toHaveTextContent('New answer');

    receive(9005);
    expect(screen.queryByText('New answer')).not.toBeInTheDocument();
  });

  it('holds the suggestion while the agent is typing', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ auto: true });
    renderComposer();
    await theSwitch();
    await user().type(screen.getByTestId('composer-textarea'), 'Hello');
    receive(9003);
    await settle();

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
    await user().click(screen.getByTestId('assist-suggest-btn'));
    expect(await screen.findByTestId('assist-card')).toBeInTheDocument();
    expect(screen.getByTestId('composer-textarea')).toHaveValue('Hello');
    expect(suggestCalls(calls)).toHaveLength(1);
  });

  it('stays quiet without a knowledge base source, and says so when the button is clicked', async () => {
    seed();
    mockAi({ auto: true, status: 'skipped', reason: 'no_kb_source' });
    renderComposer();
    await theSwitch();
    await settle();
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();

    await user().click(screen.getByTestId('assist-suggest-btn'));

    expect(await screen.findByTestId('assist-notice')).toHaveTextContent('No knowledge base source found');
  });

  it.each([
    ['the agent answers', () => agentSends()],
    ['a reply arrives from elsewhere', async () => receive(9004, reply)],
  ])('asks for nothing when %s during the debounce', async (_name, answer) => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ auto: true });
    renderComposer();
    await theSwitch();
    await settle();
    receive(9003);
    await settle(500);

    await answer();
    await settle();

    expect(suggestCalls(calls)).toHaveLength(0);
  });

  async function agentSends(): Promise<void> {
    await user().type(screen.getByTestId('composer-textarea'), 'On it');
    await user().click(screen.getByTestId('composer-send-btn'));
  }

  it('turning it Off during the debounce asks for nothing', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ auto: true });
    renderComposer();
    await theSwitch();
    await settle();
    receive(9003);

    await user().click(await theSwitch());
    await settle();

    expect(await theSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(suggestCalls(calls)).toHaveLength(0);
  });

  it('asks again once a voice note is transcribed', async () => {
    seed({ humanReplied: true });
    const options: Parameters<typeof mockAi>[0] = { auto: true, status: 'skipped', reason: 'transcript_pending' };
    const { calls } = mockAi(options);
    renderComposer();
    await theSwitch();
    receive(9003);
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);

    options.status = undefined;
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({
        messages: messages.map((m) =>
          m.id === 9003 ? { ...m, content_attributes: { omni_transcript: { status: 'done' } } } : m
        ),
      });
    });
    await settle();

    expect(suggestCalls(calls)).toHaveLength(2);
    expect(await screen.findByTestId('assist-card')).toBeInTheDocument();
  });

  it('the button shows progress while an automatic request is still being written', async () => {
    seed({ humanReplied: true });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = mockAi({ auto: true, gate });
    renderComposer();
    await theSwitch();
    receive(9003);
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();

    await user().click(screen.getByTestId('assist-suggest-btn'));

    expect(screen.getByTestId('assist-loading')).toBeInTheDocument();
    expect(screen.getByTestId('assist-suggest-btn')).toBeDisabled();
    await act(async () => {
      release();
      await gate;
    });
    expect(await screen.findByTestId('assist-text')).toBeInTheDocument();
  });

  it('still suggests after the transcript when the button was clicked too early', async () => {
    seed({ humanReplied: true });
    const options: Parameters<typeof mockAi>[0] = { auto: true, status: 'skipped', reason: 'transcript_pending' };
    const { calls } = mockAi(options);
    renderComposer();
    await theSwitch();
    receive(9003);
    await user().click(screen.getByTestId('assist-suggest-btn'));
    await settle();
    const before = suggestCalls(calls).length;

    options.status = undefined;
    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({
        messages: messages.map((m) =>
          m.id === 9003 ? { ...m, content_attributes: { omni_transcript: { status: 'done' } } } : m
        ),
      });
    });
    await settle();

    expect(suggestCalls(calls)).toHaveLength(before + 1);
    expect(screen.getByTestId('assist-card')).toBeInTheDocument();
  });

  it('puts the switch back when it cannot be saved', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ autoSaveFails: true });
    renderComposer();

    await user().click(await theSwitch());

    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ on: true }]));
    await waitFor(async () => expect(await theSwitch()).toHaveAttribute('aria-checked', 'false'));
  });

  const held = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = () =>
      act(async () => {
        release();
        await gate;
      });
    return { gate, open };
  };
  const focusWindow = async () => {
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle(10);
  };
  const reads = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.url.endsWith('/auto'));

  it('ignores clicks and reads while the switch is being saved', async () => {
    seed({ humanReplied: true });
    const save = held();
    const { calls } = mockAi({ autoSaveGate: save.gate });
    renderComposer();

    await user().click(await theSwitch());
    await user().click(await theSwitch());
    const before = reads(calls).length;
    await focusWindow();

    expect(reads(calls)).toHaveLength(before);
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ on: true }]);
    expect(await theSwitch()).toHaveAttribute('aria-checked', 'true');

    await save.open();
    await user().click(await theSwitch());
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ on: true }, { on: false }]);
  });

  it('reads the switch again on return to the tab', async () => {
    seed({ humanReplied: true });
    const options = { auto: false };
    mockAi(options);
    renderComposer();
    expect(await theSwitch()).toHaveAttribute('aria-checked', 'false');

    options.auto = true;
    await focusWindow();

    expect(await theSwitch()).toHaveAttribute('aria-checked', 'true');
  });

  it('turning it Off cancels the automatic request in flight', async () => {
    seed({ humanReplied: true });
    const answer = held();
    const { calls, spy } = mockAi({ auto: true, gate: answer.gate });
    renderComposer();
    await theSwitch();
    receive(9003);
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);
    const init = spy.mock.calls.find(([input]) => String(input).endsWith('/assist/suggest'))?.[1];

    await user().click(await theSwitch());

    expect(init?.signal?.aborted).toBe(true);
    await answer.open();
    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
  });

  it('asks for nothing once another device has turned it Off', async () => {
    seed({ humanReplied: true });
    const options = { auto: true };
    const { calls } = mockAi(options);
    renderComposer();
    await theSwitch();
    await settle();

    options.auto = false;
    receive(9003);
    await settle();

    expect(suggestCalls(calls)).toHaveLength(0);
    expect(await theSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it.each([
    ['the switch On', true],
    ['the switch Off', false],
  ])('suggests when the transcript arrives before the "still transcribing" answer, with %s', async (_name, auto) => {
    seed({ humanReplied: auto });
    const answer = held();
    const options: Parameters<typeof mockAi>[0] = {
      auto,
      gate: answer.gate,
      status: 'skipped',
      reason: 'transcript_pending',
    };
    const { calls } = mockAi(options);
    renderComposer();
    await theSwitch();
    if (auto) receive(9003);
    await settle();
    expect(suggestCalls(calls)).toHaveLength(1);

    act(() => {
      const { messages } = useInboxStore.getState();
      useInboxStore.setState({
        messages: messages.map((m) => ({ ...m, content_attributes: { omni_transcript: { status: 'done' } } })),
      });
    });
    options.gate = undefined;
    options.status = undefined;
    await answer.open();
    await settle();

    expect(suggestCalls(calls)).toHaveLength(2);
    expect(screen.getByTestId('assist-card')).toBeInTheDocument();
  });

  it('does not keep asking while the voice note is still being transcribed', async () => {
    seed({ humanReplied: true });
    const { calls } = mockAi({ auto: true, status: 'skipped', reason: 'transcript_pending' });
    renderComposer();
    await theSwitch();
    receive(9003);
    await settle();
    await settle(10_000);

    expect(suggestCalls(calls)).toHaveLength(1);
  });

  it('removes a reused on-demand draft shown as the first reply once somebody replies', async () => {
    seed();
    mockAi({ suggestion: { mode: 'on_demand' } });
    renderComposer();
    await screen.findByTestId('assist-card');

    receive(9002, reply);

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
  });

  it('with the switch Off, removes the first draft brought back by the button once somebody replies', async () => {
    seed();
    mockAi({ suggestion: { mode: 'first_reply' } });
    renderComposer();
    await screen.findByTestId('assist-card');
    await user().click(screen.getByTestId('assist-dismiss'));
    await user().click(screen.getByTestId('assist-suggest-btn'));
    await screen.findByTestId('assist-card');

    receive(9002, reply);

    expect(screen.queryByTestId('assist-card')).not.toBeInTheDocument();
  });

  it('keeps the thumb when the same draft comes back', async () => {
    seed();
    mockAi();
    renderComposer();
    await user().click(await screen.findByRole('button', { name: 'Helpful' }));

    await user().click(screen.getByTestId('assist-dismiss'));
    await user().click(screen.getByTestId('assist-suggest-btn'));

    expect(await screen.findByRole('button', { name: 'Helpful' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens the emoji picker above the whole toolbar, which may wrap', async () => {
    seed();
    mockAi();
    renderComposer();

    await user().click(screen.getByTestId('composer-emoji-btn'));

    expect(screen.getByText('📦').parentElement).toHaveClass('bottom-full', 'mb-1');
  });

  it.each([
    ['the workspace switch is Off', { enabled: false }, {}],
    ['the agent has not joined', {}, { isAssignee: false }],
  ])('has no switch when %s', async (_name, ai, conversation) => {
    seed(conversation);
    const { calls } = mockAi(ai);
    renderComposer();

    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/assist/status'))).toBe(true));
    await settle(10);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/auto'))).toBe(false);
  });

  it('is labelled in Arabic and explained only in its (i)', async () => {
    seed();
    mockAi();
    await act(async () => {
      await setAppLocale('ar');
    });
    renderComposer();

    expect(await screen.findByRole('switch', { name: 'اقتراحات تلقائية' })).toBeInTheDocument();
    expect(screen.getByTestId('assist-auto-info')).toHaveAccessibleName(/لا يُدرج ولا يُرسل/);
  });
});
