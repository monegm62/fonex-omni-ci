/** One executor per node type (design 7). */
import { list, type Settings } from '../flows/catalogue.js';
import { maskHeaders } from '../flows/transfer.js';
import { choice, messageLimit, userInput } from './choice.js';
import { lookup, renderAddress, renderForm, renderJson, stringify } from './expressions.js';
import { CoreError, StepError, type ActionKey, type CodeInput } from './ports.js';
import type { Outcome, StepContext } from './step-context.js';
import type { InboundMessage, Outgoing } from './types.js';
import { assignParam, clean, cut } from './values.js';

export const MAX_DEPTH = 5;
const MAX_FIRED = 10;

export type Executor = (ctx: StepContext, input?: InboundMessage) => Promise<Outcome>;

const out: Outcome = { next: { kind: 'port', port: 'out' } };
const port = (name: string): Outcome => ({ next: { kind: 'port', port: name } });

const speak = (ctx: StepContext, texts: Settings[]): Outcome => ({
  send: texts.map(
    (entry): Outgoing => ({
      delay: Number(entry.delay ?? 0),
      item: { kind: 'text', text: cut(ctx.text(entry.text), messageLimit(ctx)) },
    }),
  ),
  ...out,
});

const typing = (on: boolean): Executor => async (ctx) =>
  ctx.run.conversationId === null ? out : { send: [{ delay: 0, item: { kind: 'typing', on } }], ...out };

const number = (value: string) => (value.trim() === '' ? NaN : Number(value));

/** `&` is "contains" and `|` is "is one of", `|`-separated (Q8-10). */
export function compare(left: string, operator: string, right: string): boolean {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const [x, y] = [number(left), number(right)];
  const order = Number.isNaN(x) || Number.isNaN(y) ? left.localeCompare(right) : x - y;
  if (operator === '=') return order === 0 || same(left, right);
  if (operator === '>') return order > 0;
  if (operator === '<') return order < 0;
  if (operator === '>=') return order >= 0;
  if (operator === '<=') return order <= 0;
  if (operator === '&') return left.toLowerCase().includes(right.toLowerCase());
  if (operator === '|') return right.split('|').some((option) => same(left, option));
  return false;
}

const ACTION_KEYS: readonly ActionKey[] = ['handover', 'add_label', 'create_ticket', 'send_template', 'resolve'];

function codeInput(ctx: StepContext): CodeInput {
  let calls = 0;
  return {
    accountId: ctx.run.accountId,
    runId: ctx.run.id,
    stepId: ctx.step.id,
    code: String(ctx.settings.code ?? ''),
    scope: structuredClone(ctx.scope) as unknown as Record<string, unknown>,
    atomic: ctx.settings.atomic === true,
    maxLockSeconds: Number(ctx.settings.max_lock_seconds ?? 10),
    log: (lines) => void ctx.logs.push(...lines),
    action: async (key: ActionKey, args: object) => {
      if (!ACTION_KEYS.includes(key)) throw new StepError(`Unknown action: ${String(key).slice(0, 64)}`);
      const conversationId = ctx.run.conversationId;
      if (conversationId === null) throw new StepError('This run has no conversation');
      return ctx.deps.core.action({
        accountId: ctx.run.accountId,
        conversationId,
        runId: ctx.run.id,
        actionId: `${ctx.run.id}:${ctx.ordinal}:${calls++}`,
        key,
        args,
        systemEvent: ctx.run.state.systemEvent,
      });
    },
  };
}

/** A condition's port, and the record of which it took. */
const answered = (holds: boolean): Outcome => ({ ...port(String(holds)), log: { result: String(holds) } });

const condition: Executor = async (ctx) => {
  if (ctx.settings.mode === 'code') {
    if (!ctx.deps.runner) return ctx.fail('No code runner is available for a condition in code');
    // It can reach outside through http() and functions, so it is not run twice either.
    if (await ctx.beginCall()) return ctx.fail('The condition was interrupted and was not repeated');
    return answered((await ctx.deps.runner.evaluate(codeInput(ctx))) === true);
  }
  const holds = list(ctx.settings.rows).some((row) => {
    const property = String(row.property ?? '');
    const left = property.includes('{{') ? ctx.text(property) : stringify(lookup(ctx.scope, property.trim()));
    return compare(left, String(row.operator ?? ''), ctx.text(row.value));
  });
  return answered(holds);
};

const action: Executor = async (ctx) => {
  // The no-code handover: it needs no sandbox.
  if (ctx.settings.handover === true) {
    if (ctx.run.conversationId === null) return ctx.fail('This run has no conversation');
    // A refusal goes up and cancels the run: nobody was called, so it must not say so.
    await requestHandover(ctx, ctx.ordinal, 'The flow handed the conversation over');
    return { next: { kind: 'end', status: 'handed_over' } };
  }
  const runner = ctx.deps.runner;
  if (!runner) return ctx.fail('No code runner is available for an action');
  // The code may have reached the outside before the crash; running it again could repeat that.
  if (await ctx.beginCall()) return ctx.fail('The action was interrupted and was not repeated');
  let handedOver = false;
  // The code may catch this and go on; the run must not.
  let taken: CoreError | undefined;
  const calls: Array<Promise<unknown>> = [];
  const input = codeInput(ctx);
  const act = async (key: ActionKey, args: object) => {
    if (taken) throw taken;
    if (handedOver) throw new StepError('The conversation was handed over');
    try {
      const result = await input.action(key, args);
      handedOver ||= key === 'handover';
      return result;
    } catch (err) {
      if (err instanceof CoreError && err.code === 'human_owns') taken = err;
      throw err;
    }
  };
  const ran = await Promise.allSettled([
    runner.run({
      ...input,
      action: (key, args) => {
        const call = act(key, args);
        calls.push(call.catch(() => {}));
        return call;
      },
    }),
  ]);
  // Also those the code did not await.
  await Promise.all(calls);
  // A handover that happened stands, whatever the code did next; nothing of its params may undo it.
  if (handedOver) return { next: { kind: 'end', status: 'handed_over' } };
  const [result] = ran;
  if (taken || result.status === 'rejected') throw taken ?? (result as PromiseRejectedResult).reason;
  const { params = {} } = result.value;
  for (const [key, value] of Object.entries(params)) assignParam(ctx.run.context.params, key, value);
  return { ...out, log: { params } };
};

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function parsedBody(headers: Record<string, string>, body: string): unknown {
  if (!(headers['content-type'] ?? '').includes('json')) return body;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

/** Never the user info, the query or the fragment: any of them may hold a secret. */
function originAndPath(address: string): string {
  try {
    const { origin, pathname } = new URL(address);
    return `${origin}${pathname}`;
  } catch {
    return '';
  }
}

/** Values are escaped for the kind of body, so a customer's answer cannot add a field to it. */
function bodyOf(ctx: StepContext, template: unknown, headers: Record<string, string>): string {
  const type = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1].toLowerCase();
  const json = type === undefined ? /^\s*(\{(?!\{)|\[)/.test(stringify(template)) : type.includes('json');
  if (json) return renderJson(template, ctx.scope);
  return type?.includes('x-www-form-urlencoded') ? renderForm(template, ctx.scope) : ctx.text(template);
}

/** A failed call is data for the flow (design 8.1 rule 6), never a failed run. */
const api: Executor = async (ctx) => {
  const s = ctx.settings;
  const method = String(s.method || 'GET');
  const reads = method === 'GET' || method === 'HEAD';
  const headers: Record<string, string> = {};
  for (const header of list(s.headers)) {
    const name = ctx.text(header.key).trim();
    if (HEADER_NAME.test(name)) headers[name] = ctx.text(header.value).replace(/[\r\n]+/g, ' ');
  }
  let address = '';
  let refused = '';
  try {
    address = renderAddress(s.url, ctx.scope);
  } catch (err) {
    refused = (err as Error).message;
  }
  const log = { method, url: originAndPath(address), headers: maskHeaders(headers) };

  let result: { status: number; headers?: Record<string, string>; data?: unknown; error?: string };
  const interrupted = await ctx.beginCall();
  try {
    if (refused) throw new Error(refused);
    if (interrupted && !reads) throw new Error('The request was interrupted and was not sent again');
    const url = new URL(address);
    for (const entry of list(s.query)) url.searchParams.append(ctx.text(entry.key), ctx.text(entry.value));
    const body = reads ? undefined : bodyOf(ctx, s.body, headers) || undefined;
    const response = await ctx.deps.http.request(url.toString(), { method, headers, body });
    result = {
      status: response.status,
      headers: response.headers,
      data: parsedBody(response.headers, response.body),
    };
  } catch (err) {
    // Our own client's messages name no header, body or address content.
    const known = err instanceof Error && (err.name === 'PublicUrlError' || interrupted || refused !== '');
    result = { status: 0, error: known ? (err as Error).message : 'The request failed' };
  }
  const parameter = ctx.text(s.response_parameter);
  if (parameter) assignParam(ctx.run.context.params, parameter, result);
  const failed = result.status === 0 || result.status >= 400;
  return {
    ...out,
    log: { ...log, status: result.status },
    ...(failed ? { apiError: result.error ?? `The API answered ${result.status}` } : {}),
  };
};

const fire: Executor = async (ctx) => {
  const key = ctx.settings.trigger_key as 'INTENT' | 'NEW_MESSAGE' | 'SYSTEM_EVENT' | 'WEBHOOK';
  const value = ctx.text(ctx.settings.trigger_value);
  const all = await ctx.deps.store.triggers(ctx.run.accountId, key);
  const channel = ctx.run.context.context.channel;
  const fired = ctx.rank(all.filter((t) => t.value === value || (key === 'NEW_MESSAGE' && t.value === '' && channel)));
  if (fired.length && ctx.run.depth >= MAX_DEPTH) return ctx.fail('Flows fire each other too deeply');
  return {
    ...out,
    spawn: fired.slice(0, MAX_FIRED).map((candidate) => ({ candidate, key, value, child: false })),
    log: { fired: Math.min(fired.length, MAX_FIRED) },
  };
};

/** Runs another flow and goes on when it completes. */
async function callFlow(ctx: StepContext, flowId: number): Promise<Outcome> {
  const version = await ctx.deps.store.liveVersion(ctx.run.accountId, flowId);
  if (!version) return ctx.fail('The flow to run has no published version', 'FLOW_FORMAT_ERROR');
  if (ctx.run.depth >= MAX_DEPTH) return ctx.fail('Flows call each other too deeply');
  return {
    spawn: [{ candidate: { flowId, versionId: version.id }, key: 'RUN_FLOW', value: String(flowId), child: true }],
    // The engine puts the child's id here.
    next: { kind: 'child', childId: '' },
  };
}

const enterCanvas = (ctx: StepContext): Outcome => {
  const start = ctx.graph.inner(ctx.step.id);
  return start ? { next: { kind: 'goto', stepId: start } } : out;
};

const grouped: Executor = async (ctx) =>
  ctx.settings.mode === 'flow' ? callFlow(ctx, Number(ctx.settings.flow_id)) : enterCanvas(ctx);

const jump: Executor = async (ctx) => {
  if (typeof ctx.settings.flow_id === 'number') return callFlow(ctx, ctx.settings.flow_id);
  const target = String(ctx.settings.step_id ?? '');
  if (!ctx.graph.step(target)) return ctx.fail('The step to go to does not exist', 'FLOW_FORMAT_ERROR');
  return { next: { kind: 'goto', stepId: target } };
};

/** Ends a child run so its paused parent goes on (Q8-16). */
const resumeFlow: Executor = async (ctx) => {
  const { run, deps } = ctx;
  const parent = run.parentRunId ? await deps.store.getRun(run.accountId, run.parentRunId) : undefined;
  const paused = parent?.state.wait?.for === 'child' && parent.state.wait.childId === run.id;
  return paused ? { next: { kind: 'end', status: 'completed' } } : out;
};

const setVariable: Executor = async (ctx) => {
  const name = ctx.text(ctx.settings.variable);
  const value = ctx.text(ctx.settings.value);
  assignParam(ctx.run.context.params, name, value);
  // The variable's name is the key, so that a secret one is masked.
  return { ...out, log: { [name]: value } };
};

const setTimer: Executor = async (ctx) => {
  const s = ctx.settings;
  const seconds = Number(s.hours ?? 0) * 3_600 + Number(s.minutes ?? 0) * 60 + Number(s.seconds ?? 0);
  const firesAt = new Date(ctx.now.getTime() + seconds * 1_000);
  const identifier = ctx.text(s.identifier);
  const { run, deps } = ctx;
  const timer = await deps.store.setTimer({
    accountId: run.accountId,
    conversationId: run.conversationId,
    runId: run.id,
    identifier,
    firesAt,
  });
  // A lost job is rebuilt from the row at start and by the sweeper.
  await deps.scheduler.timer(timer, firesAt).catch(() => deps.log?.(`timer job not queued: ${timer.id}`));
  return { ...out, log: { identifier, fires_at: firesAt.toISOString() } };
};

const cancelTimer: Executor = async (ctx) => {
  const { run, deps } = ctx;
  const identifier = ctx.text(ctx.settings.identifier);
  await deps.store.cancelTimer(run.accountId, run.conversationId, run.id, identifier);
  return { ...out, log: { identifier } };
};

/** Gives a run that began without a conversation (webhook, system event) one to speak in. */
const initializeConversation: Executor = async (ctx) => {
  const s = ctx.settings;
  const { run, deps } = ctx;
  if (run.conversationId !== null) return out;
  const id = (value: unknown) => {
    const n = Number(ctx.text(value));
    if (!Number.isSafeInteger(n) || n <= 0) throw new StepError('Initialize Conversation needs numeric ids');
    return n;
  };
  const ref =
    s.create !== true && ctx.text(s.conversation_id)
      ? { conversation_id: id(s.conversation_id) }
      : { contact_id: id(s.customer_id), inbox_id: id(s.channel_id) };
  let found;
  try {
    found = await deps.core.conversation(run.accountId, ref);
  } catch (err) {
    if (err instanceof CoreError && !err.retriable) return ctx.fail('The conversation was not found');
    throw err;
  }
  run.conversationId = found.conversation_id;
  run.contactId = found.contact_id;
  run.inboxId = found.inbox_id;
  Object.assign(run.context.context, {
    conversationId: found.conversation_id,
    contactId: found.contact_id,
    channel: found.channel,
    platform: found.channel,
    language: found.language,
    userInfo: clean(found.contact ?? {}),
  });
  return { ...out, moved: true, log: { conversation_id: found.conversation_id } };
};

/**
 * Not every handover is the agent using its own tool (a cost cap, failed tools, no time left), so
 * omni-core is asked too. It refuses when a person has the conversation already, which is the aim.
 */
async function handOverFor(ctx: StepContext, ordinal: number, reason?: string | null): Promise<void> {
  try {
    await requestHandover(ctx, ordinal, reason ?? 'The AI Agent handed the conversation over');
  } catch (err) {
    if (!(err instanceof CoreError && err.code === 'human_owns')) throw err;
  }
}

async function requestHandover({ run, deps }: StepContext, ordinal: number, note: string): Promise<void> {
  if (run.conversationId === null) return;
  await deps.core.action({
    accountId: run.accountId,
    conversationId: run.conversationId,
    runId: run.id,
    actionId: `${run.id}:${ordinal}:agent`,
    key: 'handover',
    args: { note },
    systemEvent: run.state.systemEvent,
  });
}

const triggerAgent: Executor = async (ctx) => {
  const s = ctx.settings;
  if (!ctx.deps.agent) return ctx.fail('No AI agent service is available');
  const ordinal = ctx.run.state.agentCall ?? ctx.ordinal;
  ctx.run.state.agentCall = ordinal;
  const { accountId, conversationId, id } = ctx.run;
  const others = conversationId === null ? [] : await ctx.deps.store.activeRuns(accountId, conversationId);
  const now = ctx.deps.now!();
  const liveRuns = others
    .filter((r) => r.id !== id && !(r.status === 'waiting' && r.expiresAt !== null && r.expiresAt <= now))
    .map((r) => r.id);
  const answer = await ctx.deps.agent.call({
    accountId: ctx.run.accountId,
    agentId: Number(s.agent_id),
    conversationId: ctx.run.conversationId,
    message: ctx.text(s.message),
    schema: s.structured === true ? String(s.structured_schema ?? '') : null,
    runId: ctx.run.id,
    stepId: ctx.step.id,
    ordinal,
    interjection: ctx.run.state.interjection,
    liveRuns,
    systemEvent: ctx.run.state.systemEvent,
  });
  delete ctx.run.state.interjection;
  const log = { status: answer.status, ai_run_id: answer.ai_run_id };
  if (answer.status === 'awaiting_approval') return { next: { kind: 'wait', for: 'agent' }, log };
  if (answer.status === 'handover') await handOverFor(ctx, ordinal, answer.error);
  delete ctx.run.state.agentCall;
  if (answer.status === 'handover') return { next: { kind: 'end', status: 'handed_over' }, log };
  if (answer.status !== 'replied') return ctx.fail('The AI agent failed');
  const parameter = ctx.text(s.response_parameter);
  const { response = '', structured = null } = answer;
  if (parameter) assignParam(ctx.run.context.params, parameter, { response, structured });
  return { ...out, log };
};

export const EXECUTORS: Record<string, Executor> = {
  start: async () => out,
  note: async () => out,
  user_input: userInput,
  text: async (ctx) => speak(ctx, list(ctx.settings.responses)),
  random_text: async (ctx) => {
    const all = list(ctx.settings.variations);
    const random = ctx.deps.random ?? Math.random;
    return speak(ctx, all.slice(Math.floor(random() * all.length)).slice(0, 1));
  },
  condition,
  action,
  api,
  fire,
  set_variable: setVariable,
  set_timer: setTimer,
  cancel_timer: cancelTimer,
  initialize_conversation: initializeConversation,
  resume_flow: resumeFlow,
  grouped,
  jump,
  start_typing: typing(true),
  end_typing: typing(false),
  trigger_agent: triggerAgent,
  carousel: choice,
  dynamic_carousel: choice,
  quick_replies: choice,
  dynamic_quick_reply: choice,
  interactive_list: choice,
  dynamic_interactive_list: choice,
  interactive_button: choice,
};
