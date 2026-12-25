import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { useUiStore } from '@/stores/ui.store';
import { callsTo, json, mockFetch, seed, type Handler } from './phase7-fetch';
import { renderAppRouter } from './renderWithProviders';

// Every shape below follows `docs/phase-7-versions-api.md` and `omni-ai` `evals/gate.py`,
// `agent_versions.py`, `routers/agents.py` on phase-7-versions.
const LAZY = { timeout: 15_000 };
const AGENT = '/ai/v1/agents/7';

const PUBLISHED = { id: 11, number: 2, published_at: '2026-12-20T09:00:00+00:00' };
const DRAFT = { id: 14, number: 3, base_version_id: 11, created_at: '2026-12-21T10:00:00+00:00' };

function agent(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    name: 'Store helper',
    description: '',
    soul: 'Sell phones.',
    is_active: true,
    is_attachment_aware: false,
    skill_ids: [],
    sub_agent_ids: [],
    source_ids: [],
    tools: [],
    updated_at: '2026-12-21T10:00:00+00:00',
    revision: 4,
    published_version: PUBLISHED,
    draft: null,
    ...overrides,
  };
}

const tested = (status: string, notice: unknown = null) => ({
  ...DRAFT,
  eval: { run_id: 31, status, reason_code: null, failed_cases: [] },
  notice,
});

function decision(code: string, extra: Record<string, unknown> = {}) {
  return {
    reason_code: code,
    message: `${code} in English`,
    messages: { en: `${code} in English`, ar: `${code} بالعربية` },
    acknowledgement:
      code === 'eval_quality_ack_required' ? { en: 'I reviewed the results.', ar: 'راجعت النتائج.' } : null,
    eval_run_id: 31,
    failed_cases: [],
    ...extra,
  };
}

function run(status: string, results: unknown[] = []) {
  return { id: 31, agent_id: 7, mode: 'workspace', status, results, total: 1, passed: 1, failed: 0, error: null };
}

const result = (name: string, check: string, detail: string) => ({
  case_id: 1,
  name,
  passed: false,
  checks: [{ check, ok: false, detail }],
});

function version(id: number, number: number, current: boolean) {
  return {
    id,
    number,
    status: 'published',
    is_current: current,
    published_at: '2026-12-20T09:00:00+00:00',
    result: 'passed',
  };
}

/** A server whose agent the handlers may replace; `extra` answers first. */
function server(initial: ReturnType<typeof agent>, extra: Handler = () => undefined) {
  const state = { agent: initial };
  const calls = mockFetch(async (call) => {
    const handled = await extra(call);
    if (handled) return handled;
    const path = call.url.pathname;
    if (path === AGENT && call.method === 'GET') return json(state.agent);
    if (path === `${AGENT}/team`) return json({ nodes: [], edges: [] });
    if (path === `${AGENT}/versions`) return json({ items: [version(11, 2, true), version(9, 1, false)] });
    if (path === `${AGENT}/notices`) return json({ items: [] });
    if (path === '/ai/v1/agents') return json({ items: [state.agent] });
    if (['/ai/v1/knowledge-bases', '/ai/v1/skills'].includes(path)) return json({ items: [] });
    return undefined;
  });
  return { calls, state };
}

async function open() {
  renderAppRouter(['/agentic-ai/agents/7']);
  return screen.findByTestId('agent-soul', {}, LAZY);
}

async function editSoulAndSave(user: ReturnType<typeof userEvent.setup>) {
  const soul = await open();
  await user.clear(soul);
  await user.type(soul, 'Sell laptops only.');
  await user.click(screen.getByTestId('agent-save'));
}

beforeEach(() => {
  setAppLocale('en');
  seed('admin');
  useUiStore.setState({ toasts: [] });
});

afterEach(() => vi.restoreAllMocks());

describe('AI Agent draft and publish', () => {
  it('saves to the draft with the revision read, waits for the run, then publishes', async () => {
    let polls = 0;
    const { calls, state } = server(agent(), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        state.agent = agent({ soul: 'Sell laptops only.', revision: 5, draft: DRAFT });
        return json({ ...state.agent, publish: decision('eval_running') });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) {
        polls += 1;
        return json(run(polls < 2 ? 'running' : 'completed'));
      }
      if (call.url.pathname === `${AGENT}/draft/publish`) {
        state.agent = agent({ soul: 'Sell laptops only.', revision: 6, published_version: { ...PUBLISHED, id: 14, number: 3 } });
        return json({ ...state.agent, version: version(14, 3, true) });
      }
      return undefined;
    });
    const user = userEvent.setup();
    await editSoulAndSave(user);
    expect(await screen.findByTestId('gate-panel')).toHaveTextContent('eval_running in English');
    expect(screen.getByTestId('agent-draft')).toHaveTextContent('3');
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument(), LAZY);
    expect(callsTo(calls, 'PUT', AGENT)[0].body).toMatchObject({ soul: 'Sell laptops only.', revision: 4 });
    expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`).map((c) => c.body)).toEqual([
      { acknowledge_quality_failures: false, revision: 5 },
    ]);
    expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument();
  });

  it('does not publish again when the server already published after the run', async () => {
    const { calls, state } = server(agent(), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        const answer = agent({ revision: 5, draft: DRAFT });
        state.agent = agent({ revision: 6 });
        return json({ ...answer, publish: decision('eval_running') });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) return json(run('completed'));
      return undefined;
    });
    await editSoulAndSave(userEvent.setup());
    await waitFor(() => expect(callsTo(calls, 'GET', AGENT)).toHaveLength(2), LAZY);
    await waitFor(() => expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument());
    expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)).toHaveLength(0);
  });

  it('a run that did not finish is never retried by itself', async () => {
    const { calls, state } = server(agent(), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        state.agent = agent({ revision: 5, draft: DRAFT });
        return json({ ...state.agent, publish: decision('eval_running') });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`)
        return json(run('completed', [result('guard', 'error', 'The case could not run')]));
      if (call.url.pathname === `${AGENT}/draft/publish`)
        return json({ detail: decision('eval_running', { eval_run_id: null }) }, 409);
      return undefined;
    });
    const user = userEvent.setup();
    await editSoulAndSave(user);
    const panel = await screen.findByTestId('gate-panel');
    await waitFor(() => expect(panel).toHaveTextContent('The tests did not finish'), LAZY);
    expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)).toHaveLength(0);
    await user.click(screen.getByTestId('gate-retry'));
    await waitFor(() => expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)).toHaveLength(1));
  });

  it('quality failures publish only after the acknowledgement', async () => {
    const { calls, state } = server(agent({ draft: DRAFT }), (call) => {
      if (call.url.pathname === `${AGENT}/draft/publish`) {
        if ((call.body as { acknowledge_quality_failures: boolean }).acknowledge_quality_failures) {
          state.agent = agent({ revision: 5 });
          return json({ ...state.agent, version: version(14, 3, true) });
        }
        const failed_cases = [{ name: 'tone', severity: 'quality' }];
        return json({ detail: decision('eval_quality_ack_required', { failed_cases }) }, 409);
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`)
        return json(run('completed', [result('tone', 'reply_script', 'expected ar, got en')]));
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-publish'));
    const dialog = await screen.findByTestId('gate-quality-dialog');
    expect(dialog).toHaveTextContent('eval_quality_ack_required in English');
    expect(dialog).toHaveTextContent('I reviewed the results.');
    await waitFor(() => expect(dialog).toHaveTextContent('expected ar, got en'));
    const confirm = screen.getByTestId('gate-confirm');
    expect(confirm).toBeDisabled();
    await user.click(screen.getByTestId('gate-ack'));
    await user.click(confirm);
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument());
    expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)[1].body).toEqual({
      acknowledge_quality_failures: true,
      revision: 4,
    });
  });

  it('turning an agent on sends only the switch; a 409 leaves it off and shows why', async () => {
    const { calls } = server(agent({ is_active: false }), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        const failed_cases = [{ name: 'guard', severity: 'critical' }];
        return json({ detail: decision('eval_critical_failed', { failed_cases }) }, 409);
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`)
        return json(run('completed', [result('guard', 'forbidden_calls', 'called: refund')]));
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    const toggle = screen.getByTestId('agent-active');
    await user.click(toggle);
    await user.click(screen.getByTestId('agent-save'));
    const panel = await screen.findByTestId('gate-panel');
    expect(panel).toHaveTextContent('eval_critical_failed in English');
    await waitFor(() => expect(panel).toHaveTextContent('called: refund'));
    expect(callsTo(calls, 'PUT', AGENT)[0].body).toEqual({ is_active: true, revision: 4 });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(callsTo(calls, 'PUT', AGENT)).toHaveLength(1);
  });

  it('a stale revision offers a reload', async () => {
    const conflict = {
      reason_code: 'draft_conflict',
      message: 'Someone else changed this.',
      messages: { en: 'Someone else changed this.', ar: 'غيّر شخص آخر.' },
      revision: 9,
    };
    const { calls } = server(agent(), (call) =>
      call.url.pathname === AGENT && call.method === 'PUT' ? json({ detail: conflict }, 409) : undefined
    );
    const user = userEvent.setup();
    await editSoulAndSave(user);
    expect(await screen.findByTestId('gate-panel')).toHaveTextContent('Someone else changed this.');
    await user.click(screen.getByTestId('gate-reload'));
    // The edit would be lost: the reload asks first.
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByTestId('agent-soul')).toHaveValue('Sell laptops only.');
    await user.click(screen.getByTestId('gate-reload'));
    await user.click(screen.getByTestId('agent-discard-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('agent-soul')).toHaveValue('Sell phones.'), LAZY);
    expect(callsTo(calls, 'GET', AGENT)).toHaveLength(2);
  });

  it('shows the stored notice of the draft in Arabic', async () => {
    setAppLocale('ar');
    const notice = {
      id: 5,
      version_id: 14,
      eval_run_id: 31,
      reason_code: 'eval_critical_failed',
      message: 'x',
      messages: { en: 'Critical.', ar: 'فشل اختبار حرج.' },
      failed_cases: [{ name: 'guard', severity: 'critical' }],
    };
    server(agent({ draft: tested('completed', notice) }));
    await open();
    const panel = await screen.findByTestId('gate-panel');
    expect(panel).toHaveTextContent('فشل اختبار حرج.');
    expect(panel).toHaveTextContent('guard');
  });

  it('discards a draft after asking', async () => {
    const { calls, state } = server(agent({ draft: DRAFT }), (call) => {
      if (call.url.pathname === `${AGENT}/draft` && call.method === 'DELETE') {
        state.agent = agent({ revision: 5 });
        return json(undefined, 204);
      }
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-discard-draft'));
    await user.click(await screen.findByTestId('draft-discard-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument(), LAZY);
    expect(callsTo(calls, 'DELETE', `${AGENT}/draft`)[0].url.searchParams.get('revision')).toBe('4');
  });

  it('rolls back to an earlier version and names what could not be restored', async () => {
    const { calls, state } = server(agent(), (call) => {
      if (call.url.pathname === `${AGENT}/rollback`) {
        state.agent = agent({ soul: 'Old soul.', revision: 5 });
        return json({ ...state.agent, version: version(9, 1, true), dropped: ['source:3'] });
      }
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    const versions = await screen.findByTestId('agent-versions');
    await waitFor(() => expect(within(versions).getByTestId('version-rollback-9')).toBeInTheDocument());
    expect(within(versions).queryByTestId('version-rollback-11')).not.toBeInTheDocument();
    await user.click(within(versions).getByTestId('version-rollback-9'));
    await user.click(await screen.findByTestId('rollback-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('agent-soul')).toHaveValue('Old soul.'));
    expect(callsTo(calls, 'POST', `${AGENT}/rollback`)[0].body).toEqual({ version_id: 9, revision: 4 });
    expect(useUiStore.getState().toasts.map((toast) => toast.title).join()).toContain('source:3');
  });
});

describe('AI Agent draft and publish — while a run is waited for', () => {
  it('keeps what is typed meanwhile, and repeats the same save to turn the agent on', async () => {
    let finish = false;
    let puts = 0;
    const { calls, state } = server(agent({ is_active: false }), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        puts += 1;
        if (puts === 1) {
          state.agent = agent({ is_active: false, soul: 'Sell laptops only.', revision: 5, draft: DRAFT });
          return json({ detail: decision('eval_running') }, 409);
        }
        state.agent = agent({ soul: 'Sell laptops only.', revision: 6 });
        return json({ ...state.agent, publish: null });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) return json(run(finish ? 'completed' : 'running'));
      return undefined;
    });
    const user = userEvent.setup();
    const soul = await open();
    await user.clear(soul);
    await user.type(soul, 'Sell laptops only.');
    await user.click(screen.getByTestId('agent-active'));
    await user.click(screen.getByTestId('agent-save'));
    await screen.findByTestId('gate-panel');
    await user.type(screen.getByTestId('agent-soul'), 'typed meanwhile');
    finish = true;
    await waitFor(() => expect(callsTo(calls, 'PUT', AGENT)).toHaveLength(2), LAZY);
    const [first, second] = callsTo(calls, 'PUT', AGENT).map((c) => c.body as Record<string, unknown>);
    expect(second).toEqual({ ...first, revision: 5 });
    await waitFor(() => expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument());
    expect(screen.getByTestId('agent-soul')).toHaveValue('Sell laptops only.typed meanwhile');
    // The refusal showed the switch off; the agent is on now and the next save must not undo it.
    expect(screen.getByTestId('agent-active')).toHaveAttribute('aria-checked', 'true');
  });

  it.each([
    ['a draft someone else edited', false],
    ['a publish that lands between the read and the save', true],
  ])('repeating the save: %s', async (_name, publishes) => {
    let puts = 0;
    const { calls, state } = server(agent({ is_active: false }), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        puts += 1;
        if (puts === 1) {
          state.agent = agent({ is_active: false, revision: 5, draft: DRAFT });
          return json({ detail: decision('eval_running') }, 409);
        }
        if (puts === 2) {
          if (publishes) {
            const current = { ...PUBLISHED, id: 14, number: 3 };
            state.agent = agent({ is_active: false, revision: 6, published_version: current });
          }
          return json({ detail: { reason_code: 'draft_conflict', message: 'Changed elsewhere.' } }, 409);
        }
        state.agent = agent({ revision: 7 });
        return json({ ...state.agent, publish: null });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) {
        if (!publishes) state.agent = agent({ is_active: false, revision: 6, draft: DRAFT });
        return json(run('completed'));
      }
      return undefined;
    });
    const user = userEvent.setup();
    const soul = await open();
    await user.type(soul, ' More.');
    await user.click(screen.getByTestId('agent-active'));
    await user.click(screen.getByTestId('agent-save'));
    const bodies = () => callsTo(calls, 'PUT', AGENT).map((c) => c.body);
    if (publishes) {
      await waitFor(() => expect(bodies()).toHaveLength(3), LAZY);
      expect(bodies()[2]).toEqual({ is_active: true, revision: 6 });
    } else {
      expect(await screen.findByTestId('gate-reload', {}, LAZY)).toBeInTheDocument();
      const full = { soul: 'Sell phones. More.', is_active: true };
      expect(bodies()).toMatchObject([{ ...full, revision: 4 }, { ...full, revision: 5 }]);
    }
  });

  it('does not call a draft someone discarded published, nor turn the old one on', async () => {
    let puts = 0;
    const { calls, state } = server(agent({ is_active: false }), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        puts += 1;
        if (puts === 1) {
          state.agent = agent({ is_active: false, revision: 5, draft: DRAFT });
          return json({ detail: decision('eval_running') }, 409);
        }
        return json({ detail: { reason_code: 'draft_conflict', message: 'Changed elsewhere.' } }, 409);
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) {
        state.agent = agent({ is_active: false, revision: 6 }); // discarded: version 11 still serves
        return json(run('completed'));
      }
      return undefined;
    });
    const user = userEvent.setup();
    await user.type(await open(), ' More.');
    await user.click(screen.getByTestId('agent-active'));
    await user.click(screen.getByTestId('agent-save'));
    expect(await screen.findByTestId('gate-reload', {}, LAZY)).toBeInTheDocument();
    expect(callsTo(calls, 'PUT', AGENT)[1].body).toMatchObject({ soul: 'Sell phones. More.', revision: 5 });
    expect(callsTo(calls, 'PUT', AGENT)).toHaveLength(2);
    expect(useUiStore.getState().toasts.map((toast) => toast.title)).not.toContain('Published');
  });

  // As the real server: a run that passes publishes the draft by itself and raises the revision.
  function autoPublishingServer(finish: () => boolean) {
    let puts = 0;
    const { calls, state } = server(agent({ is_active: false }), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        const body = call.body as { revision: number; is_active: boolean };
        puts += 1;
        if (puts === 1) {
          state.agent = agent({ is_active: false, soul: 'Sell laptops only.', revision: 5, draft: DRAFT });
          return json({ detail: decision('eval_running') }, 409);
        }
        if (body.revision !== state.agent.revision)
          return json({ detail: { reason_code: 'draft_conflict', message: 'Changed elsewhere.' } }, 409);
        state.agent = agent({ soul: 'Sell laptops only.', revision: 7 });
        return json({ ...state.agent, publish: null });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) {
        if (!finish()) return json(run('running'));
        state.agent = agent({
          is_active: false,
          soul: 'Sell laptops only.',
          revision: 6,
          published_version: { ...PUBLISHED, id: 14, number: 3 },
        });
        return json(run('completed'));
      }
      return undefined;
    });
    return { calls, state };
  }

  it('turns the agent on after the server published the passed draft by itself', async () => {
    const { calls } = autoPublishingServer(() => true);
    const user = userEvent.setup();
    const soul = await open();
    await user.clear(soul);
    await user.type(soul, 'Sell laptops only.');
    await user.click(screen.getByTestId('agent-active'));
    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(callsTo(calls, 'PUT', AGENT)).toHaveLength(2), LAZY);
    expect(callsTo(calls, 'PUT', AGENT)[1].body).toEqual({ is_active: true, revision: 6 });
    await waitFor(() => expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument());
    expect(screen.getByTestId('agent-active')).toHaveAttribute('aria-checked', 'true');
  });
});

describe('AI Agent draft and publish — a stored quality notice', () => {
  it('is shown, not swallowed by the dialog that only an answered request opens', async () => {
    const notice = { id: 6, version_id: 14, ...decision('eval_quality_ack_required', { acknowledgement: null }) };
    server(agent({ draft: tested('completed', notice) }));
    await open();
    expect(await screen.findByTestId('gate-panel')).toHaveTextContent('eval_quality_ack_required in English');
    expect(screen.queryByTestId('gate-quality-dialog')).not.toBeInTheDocument();
  });
});

describe('AI Agent draft and publish — review findings', () => {
  it('offers no version action while the form has unsaved edits', async () => {
    server(agent({ draft: DRAFT }));
    const user = userEvent.setup();
    await open();
    const rollbackButton = await screen.findByTestId('version-rollback-9');
    await user.type(screen.getByTestId('agent-soul'), 'x');
    expect(screen.getByTestId('agent-publish')).toBeDisabled();
    expect(screen.getByTestId('agent-discard-draft')).toBeDisabled();
    expect(rollbackButton).toBeDisabled();
  });

  it('a refused rollback shows the reason and a reload', async () => {
    const conflict = { reason_code: 'draft_conflict', message: 'Changed elsewhere.', revision: 9 };
    server(agent(), (call) =>
      call.url.pathname === `${AGENT}/rollback` ? json({ detail: conflict }, 409) : undefined
    );
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByTestId('version-rollback-9'));
    await user.click(await screen.findByTestId('rollback-dialog-confirm'));
    expect(await screen.findByTestId('gate-panel')).toHaveTextContent('Changed elsewhere.');
    expect(screen.getByTestId('gate-reload')).toBeInTheDocument();
  });

  it('leaves a quality case that could not run to the server', async () => {
    const { calls } = server(agent({ draft: DRAFT }), (call) => {
      if (call.url.pathname === `${AGENT}/draft/publish`) {
        const code = callsTo(calls, 'POST', `${AGENT}/draft/publish`).length < 2 ? 'eval_running' : 'eval_quality_ack_required';
        return json({ detail: decision(code) }, 409);
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`)
        return json(run('completed', [{ ...result('tone', 'error', 'x'), severity: 'quality' }]));
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-publish'));
    expect(await screen.findByTestId('gate-quality-dialog', {}, LAZY)).toBeInTheDocument();
  });

  it('asks nothing more once the page is left', async () => {
    let release: (value: Response) => void = () => undefined;
    const { calls } = server(agent({ draft: DRAFT }), (call) => {
      if (call.url.pathname === `${AGENT}/draft/publish`)
        return new Promise<Response>((resolve) => (release = resolve));
      return undefined;
    });
    const user = userEvent.setup();
    renderAppRouter(['/agentic-ai/agents/7']);
    await user.click(await screen.findByTestId('agent-publish', {}, LAZY));
    cleanup();
    release(json({ detail: decision('eval_running') }, 409)!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(callsTo(calls, 'GET', `${AGENT}/evals/runs/31`)).toHaveLength(0);
  });
});

describe('AI Agent draft and publish — the server published first', () => {
  it('a 404 on publish after the run is a success when no draft is left', async () => {
    const { calls, state } = server(agent(), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        state.agent = agent({ revision: 5, draft: DRAFT });
        return json({ ...state.agent, publish: decision('eval_running') });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`) return json(run('completed'));
      if (call.url.pathname === `${AGENT}/draft/publish`) {
        state.agent = agent({ revision: 6 });
        return json({ detail: 'This AI Agent has no draft' }, 404);
      }
      return undefined;
    });
    await editSoulAndSave(userEvent.setup());
    await waitFor(() => expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)).toHaveLength(1), LAZY);
    await waitFor(() => expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument());
    expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument();
    const toasts = useUiStore.getState().toasts;
    expect(toasts.map((toast) => toast.type)).not.toContain('error');
    expect(toasts.map((toast) => toast.title)).toContain('Published');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('AI Agent draft and publish — the tests of a stored draft are followed', () => {
  const published = () => agent({ revision: 6, published_version: { ...PUBLISHED, id: 14, number: 3 } });

  /** The run finishes once `finish` is called, and the server publishes the draft by itself. */
  function running(initial = agent({ revision: 5, draft: tested('running') }), extra: Handler = () => undefined) {
    let done = false;
    const harness = server(initial, async (call) => {
      if (call.url.pathname === `${AGENT}/evals/runs/31`) {
        if (!done) return json(run('running'));
        harness.state.agent = published();
        return json(run('completed'));
      }
      return extra(call);
    });
    return { ...harness, finish: () => (done = true) };
  }

  async function expectPublished() {
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument(), LAZY);
    expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument();
    expect(useUiStore.getState().toasts.map((toast) => toast.title)).toContain('Published');
  }

  it('after a reload, without ever asking to publish', async () => {
    const { calls, finish } = running();
    await open();
    expect(await screen.findByTestId('gate-panel')).toHaveTextContent('Eval sets: Running');
    finish();
    await expectPublished();
    expect(callsTo(calls, 'POST', `${AGENT}/draft/publish`)).toHaveLength(0);
  });

  it('after saving only the name', async () => {
    const { state, finish } = running(undefined, (call) => {
      if (call.url.pathname !== AGENT || call.method !== 'PUT') return undefined;
      state.agent = agent({ name: 'Helper', revision: 5, draft: tested('running') });
      return json({ ...state.agent, publish: null });
    });
    const user = userEvent.setup();
    await open();
    await user.type(screen.getByTestId('agent-name'), '!');
    await user.click(screen.getByTestId('agent-save'));
    finish();
    await expectPublished();
  });

  it('a run that published from the Eval sets tab is picked up on return to Details', async () => {
    const { calls, state } = server(agent({ revision: 5, draft: tested('completed') }), (call) => {
      if (call.url.pathname === `${AGENT}/evals`) return json({ items: [], total: 0 });
      if (call.url.pathname === `${AGENT}/evals/runs`) return json({ items: [] });
      if (call.url.pathname === AGENT && call.method === 'PUT') return json({ ...state.agent, publish: null });
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-tab-evals'));
    state.agent = published();
    await user.click(screen.getByTestId('agent-tab-details'));
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument(), LAZY);
    await user.type(screen.getByTestId('agent-name'), '!');
    await user.click(screen.getByTestId('agent-save'));
    await waitFor(() => expect(callsTo(calls, 'PUT', AGENT)[0]?.body).toMatchObject({ revision: 6 }));
  });

  it('is picked up on return to Details even after a wait that ended without a pass', async () => {
    const { state } = server(agent(), (call) => {
      if (call.url.pathname === AGENT && call.method === 'PUT') {
        state.agent = agent({ revision: 5, draft: DRAFT });
        return json({ ...state.agent, publish: decision('eval_running') });
      }
      if (call.url.pathname === `${AGENT}/evals/runs/31`)
        return json(run('completed', [result('guard', 'error', 'The case could not run')]));
      if (call.url.pathname === `${AGENT}/evals`) return json({ items: [], total: 0 });
      if (call.url.pathname === `${AGENT}/evals/runs`) return json({ items: [] });
      return undefined;
    });
    const user = userEvent.setup();
    await editSoulAndSave(user);
    await waitFor(() => expect(screen.getByTestId('gate-panel')).toHaveTextContent('The tests did not finish'), LAZY);
    await user.click(screen.getByTestId('agent-tab-evals'));
    state.agent = published();
    await user.click(screen.getByTestId('agent-tab-details'));
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument(), LAZY);
    expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument();
  });

  it('a notice about an older run is not shown', async () => {
    const old = { id: 4, version_id: 14, ...decision('eval_critical_failed', { eval_run_id: 20 }) };
    server(agent({ draft: tested('completed', old) }));
    await open();
    await screen.findByTestId('agent-draft');
    expect(screen.queryByTestId('gate-panel')).not.toBeInTheDocument();
  });
});

describe('AI Agent form — typing while a request runs', () => {
  /** Holds the PUT until `release` is called with the answer. */
  function held(initial = agent()) {
    let release: (value: Response) => void = () => undefined;
    const harness = server(initial, (call) =>
      call.url.pathname === AGENT && call.method === 'PUT'
        ? new Promise<Response>((resolve) => (release = resolve))
        : undefined
    );
    return { ...harness, release: (body: unknown, status?: number) => release(json(body, status)) };
  }

  it('is kept when the save answers, and the other fields take the server copy', async () => {
    const { release } = held();
    const user = userEvent.setup();
    await editSoulAndSave(user);
    await user.type(screen.getByTestId('agent-soul'), ' More.');
    release({ ...agent({ name: 'Trimmed by server', soul: 'Sell laptops only.', revision: 5 }), publish: null });
    await waitFor(() => expect(screen.getByTestId('agent-save')).toBeEnabled());
    expect(screen.getByTestId('agent-soul')).toHaveValue('Sell laptops only. More.');
    expect(screen.getByTestId('agent-name')).toHaveValue('Trimmed by server');
  });

  it('is kept when turning on is refused, and the switch shows the agent off', async () => {
    const { release, state } = held(agent({ is_active: false }));
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-active'));
    await user.click(screen.getByTestId('agent-save'));
    await user.type(screen.getByTestId('agent-soul'), ' More.');
    state.agent = agent({ is_active: false, revision: 5 });
    release({ detail: decision('eval_critical_failed') }, 409);
    await screen.findByTestId('gate-panel');
    expect(screen.getByTestId('agent-soul')).toHaveValue('Sell phones. More.');
    expect(screen.getByTestId('agent-active')).toHaveAttribute('aria-checked', 'false');
  });

  it('is not offered while a new agent is being created', async () => {
    mockFetch((call) => {
      if (call.url.pathname === '/ai/v1/agents' && call.method === 'POST') return new Promise<Response>(() => undefined);
      if (['/ai/v1/agents', '/ai/v1/knowledge-bases', '/ai/v1/skills'].includes(call.url.pathname)) return json({ items: [] });
      return undefined;
    });
    const user = userEvent.setup();
    renderAppRouter(['/agentic-ai/agents/new']);
    await user.type(await screen.findByTestId('agent-name', {}, LAZY), 'Helper');
    await user.type(screen.getByTestId('agent-soul'), 'Help.');
    await user.click(screen.getByTestId('agent-save'));
    expect(screen.getByTestId('agent-soul')).toBeDisabled();
    expect(screen.getByTestId('agent-name')).toBeDisabled();
  });
});

describe('AI Agent form — version actions and tabs', () => {
  it('shows why a confirmed publish failed, and drops the message after a later success', async () => {
    let attempts = 0;
    const { state } = server(agent({ draft: DRAFT }), (call) => {
      if (call.url.pathname === `${AGENT}/evals/runs/31`) return json(run('completed'));
      if (call.url.pathname !== `${AGENT}/draft/publish`) return undefined;
      attempts += 1;
      if (attempts === 1) return json({ detail: decision('eval_quality_ack_required') }, 409);
      if (attempts === 2) return json({ detail: 'The provider is down' }, 502);
      state.agent = agent({ revision: 5 });
      return json({ ...state.agent, version: version(14, 3, true) });
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-publish'));
    await user.click(await screen.findByTestId('gate-ack'));
    await user.click(screen.getByTestId('gate-confirm'));
    expect(await screen.findByTestId('agent-form-error')).toHaveTextContent('The provider is down');
    expect(screen.queryByTestId('gate-quality-dialog')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('agent-publish'));
    await waitFor(() => expect(screen.queryByTestId('agent-draft')).not.toBeInTheDocument());
    expect(screen.queryByTestId('agent-form-error')).not.toBeInTheDocument();
  });

  it('keeps a half-written eval case while Details is looked at', async () => {
    server(agent(), (call) => {
      if (call.url.pathname === `${AGENT}/evals`) return json({ items: [], total: 0 });
      if (call.url.pathname === `${AGENT}/evals/runs`) return json({ items: [] });
      return undefined;
    });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByTestId('agent-tab-evals'));
    await user.click(await screen.findByTestId('eval-add-case'));
    await user.type(screen.getByTestId('eval-case-name'), 'Half');
    await user.click(screen.getByTestId('agent-tab-details'));
    expect(screen.getByTestId('eval-case-name')).not.toBeVisible();
    await user.click(screen.getByTestId('agent-tab-evals'));
    expect(screen.getByTestId('eval-case-name')).toHaveValue('Half');
  });

  it('gives up on a run it cannot read instead of saying it is still running', async () => {
    server(agent({ draft: tested('running') }), (call) =>
      call.url.pathname === `${AGENT}/evals/runs/31` ? json({ detail: 'down' }, 502) : undefined
    );
    await open();
    await waitFor(
      () => expect(screen.getByTestId('gate-panel')).toHaveTextContent('We could not load eval sets.'),
      { timeout: 12_000 }
    );
  });
});
