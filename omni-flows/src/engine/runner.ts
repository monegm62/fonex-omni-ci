/**
 * One activation of one run. Every step is saved before its messages leave and every id sent to
 * omni-core is derived from the run and the step's number, so a crash anywhere repeats at most
 * what omni-core recognises and ignores.
 */
import { CodeError } from '../code/errors.js';
import { indexGraph, type GraphIndex } from './graph-index.js';
import { render } from './expressions.js';
import { CoreError, StepError, type EngineDeps } from './ports.js';
import { loadScope, type TablesRead } from './scope.js';
import type { Outcome, StepContext } from './step-context.js';
import { EXECUTORS } from './steps.js';
import { mask, scrub } from '../observe/mask.js';
import { childId, createRun, MAX_STARTS_PER_MINUTE, newContext, rankFor } from './triggers.js';
import type { EndStatus, ErrorType, FlowVersion, Next, Run, StepLog } from './types.js';
import { clean, cut } from './values.js';
import type { Step } from '../flows/schemas.js';

export const MAX_STEPS_PER_ACTIVATION = 200;
export const MAX_STEPS_PER_RUN = 2_000;
export const MAX_CONTEXT_BYTES = 64 * 1024;
export const WAITING_TTL_MS = 24 * 60 * 60 * 1_000;
/** A reviewer has five minutes in omni-ai, as on a channel; then the customer goes to a person. */
export const AGENT_WAIT_TTL_MS = 6 * 60 * 1_000;
const MAX_CRASHES = 3;
/** omni-core takes no more items in one batch. */
const MAX_BATCH = 20;
const MAX_SEND_ATTEMPTS = 8;
const MAX_BACKOFF_MS = 60_000;
const MAX_EXCERPT = 4_000;
/** These run code or an agent: whatever they throw ends the run. */
const FOREIGN = new Set(['action', 'condition', 'trigger_agent']);
/** These only change the run: done again after a crash they do the same, so they wait for the next save. */
const QUIET = new Set(['start', 'note', 'set_variable', 'condition']);
/**
 * These write or ask outside the run. The steps before them are saved first: done again after a crash, a
 * condition may have changed its mind and the run would go another way, past what was written.
 */
const OUTWARD = new Set([
  'action', 'cancel_timer', 'fire', 'grouped', 'initialize_conversation', 'jump', 'set_timer', 'trigger_agent',
]);

export class LostLock extends Error {
  constructor() {
    super('Another activation has taken the run');
    this.name = 'LostLock';
  }
}

export interface Activation {
  /** Runs created by this one. */
  spawned: string[];
  /** The run now belongs to a conversation and waits for that conversation's lock. */
  moved: boolean;
  /** Step rows to write with the next save. */
  steps: StepLog[];
  read?: TablesRead;
}

export const excerpt = (value: unknown): unknown => {
  if (value === undefined) return undefined;
  // Masked before it is cut: half a secret is still one.
  // And without the NULs that jsonb refuses, which would lose the step's rows.
  const safe = clean(mask(value));
  const text = JSON.stringify(safe);
  return text.length <= MAX_EXCERPT ? safe : { truncated: cut(text, MAX_EXCERPT / 2) };
};

export function finish(run: Run, status: EndStatus, now: Date, errorType?: ErrorType, message?: string) {
  Object.assign(run, {
    status,
    finishedAt: now,
    waitingStepId: null,
    wakeAt: null,
    expiresAt: null,
    errorType: errorType ?? run.errorType,
    errorMessage: message ? cut(scrub(clean(message) as string), 500) : run.errorMessage,
    state: {
      cursor: run.state.cursor,
      systemEvent: run.state.systemEvent,
      took: run.state.took,
      sub: run.state.sub,
      unanswered: run.state.unanswered,
    },
  });
}

/** What omni-core must hear when this run ends leaving its customer without an answer. */
function releaseOf(run: Run) {
  const { took, sub, unanswered } = run.state;
  const reason =
    run.status === 'failed' ? 'failed' : run.status === 'expired' && unanswered ? 'expired' : undefined;
  if (!reason || sub || took === undefined || run.conversationId === null) return undefined;
  const { accountId, conversationId, id: runId } = run;
  return { accountId, conversationId, runId, messageId: took, reason } as const;
}

export async function queueRelease(deps: EngineDeps, accountId: number, id: number): Promise<void> {
  // Without the job the sweeper asks.
  await deps.scheduler.release({ accountId, id }).catch(() => deps.log?.(`release job not queued: ${id}`));
}

export async function save(deps: EngineDeps, run: Run, fence: number, activation?: Activation): Promise<void> {
  run.updatedAt = deps.now!();
  const along = activation && { steps: activation.steps.splice(0), touch: run.status !== 'running' };
  const release = releaseOf(run);
  if (!release) {
    if (!(await deps.store.saveRun(run, fence, along))) throw new LostLock();
    return;
  }
  // Together: a run must not end without the record that it owes an answer.
  const id = await deps.store.exclusive(`${run.accountId}:release:${run.id}`, async (tx) => {
    if (!(await tx.saveRun(run, fence, along))) throw new LostLock();
    return tx.addRelease(release);
  });
  if (id !== undefined) await queueRelease(deps, run.accountId, id);
}

/** Where the run goes once a step is done and its messages have left. */
export function advance(run: Run, graph: GraphIndex, next: Next, now: Date): void {
  const { state } = run;
  delete state.pending;
  delete state.wait;
  run.wakeAt = null;
  switch (next.kind) {
    case 'port':
    case 'goto':
      state.cursor = next.kind === 'goto' ? next.stepId : graph.next(state.cursor!, next.port);
      delete state.offered;
      delete state.tries;
      if (state.cursor === null) finish(run, 'completed', now);
      return;
    case 'wait':
    case 'child':
      run.status = 'waiting';
      run.waitingStepId = state.cursor;
      state.wait = next.kind === 'wait' ? { for: next.for } : { for: 'child', childId: next.childId };
      // A parent waits for as long as its child runs.
      run.expiresAt =
        next.kind === 'wait'
          ? new Date(now.getTime() + (next.for === 'agent' ? AGENT_WAIT_TTL_MS : WAITING_TTL_MS))
          : null;
      return;
    case 'end':
      finish(run, next.status, now, next.errorType, next.message);
  }
}

/**
 * The settings a step log shows as its input, as written (templates, not values). Agents read
 * these through the Inbox, so it is a list of what may be shown: no code, body, query, header,
 * variable value or compared literal.
 */
const SHOWN: Record<string, string[]> = {
  user_input: ['question', 'parameter', 'regex'],
  condition: ['mode', 'rows'],
  api: ['method', 'url'],
  fire: ['trigger_key', 'trigger_value'],
  set_variable: ['variable'],
  set_timer: ['identifier', 'hours', 'minutes', 'seconds'],
  cancel_timer: ['identifier'],
  initialize_conversation: ['create', 'conversation_id', 'customer_id', 'channel_id'],
  jump: ['flow_id', 'step_id'],
  grouped: ['mode', 'flow_id'],
  trigger_agent: ['agent_id', 'message'],
};

function shownSettings(step: Step): Record<string, unknown> | undefined {
  const settings = (step.settings ?? {}) as Record<string, unknown>;
  const shown = (SHOWN[step.type] ?? []).flatMap((key): Array<[string, unknown]> => {
    const value = settings[key];
    if (value === undefined) return [];
    // An address without its user info, query and fragment: any of them may hold a secret.
    let safe = key === 'url' ? String(value).replace(/\/\/[^/?#]*@/, '//').replace(/[?#].*/s, '') : value;
    if (key === 'rows' && Array.isArray(value)) {
      safe = value.map((row: Record<string, unknown>) => ({ id: row.id, property: row.property, operator: row.operator }));
    }
    return [[key, safe]];
  });
  return shown.length ? Object.fromEntries(shown) : undefined;
}

const logRow = (run: Run, step: Step, event: StepLog['event'], status: StepLog['status']): StepLog => ({
  runId: run.id,
  accountId: run.accountId,
  ordinal: run.executedSteps,
  stepId: step.id,
  stepType: step.type,
  blockName: typeof step.name === 'string' ? step.name : '',
  event,
  status,
});

async function failRun(
  deps: EngineDeps,
  run: Run,
  fence: number,
  activation: Activation,
  step: Step | undefined,
  message: string,
  errorType: ErrorType = 'STEP_EXECUTION_ERROR',
) {
  finish(run, 'failed', deps.now!(), errorType, message);
  if (step) {
    activation.steps.push({ ...logRow(run, step, 'error', 'EXCUTED'), output: excerpt({ errorType, message }) });
  }
  await save(deps, run, fence, activation);
  deps.log?.(`run ${run.id} failed: ${errorType}`);
}

/** Sleeps the run until `ms` from now; messages queue behind it meanwhile. */
async function suspend(deps: EngineDeps, run: Run, fence: number, activation: Activation, ms: number) {
  run.wakeAt = new Date(deps.now!().getTime() + ms);
  await save(deps, run, fence, activation);
  const target =
    run.conversationId === null
      ? { accountId: run.accountId, runId: run.id }
      : { accountId: run.accountId, conversationId: run.conversationId };
  // Without the job the sweeper wakes it.
  await deps.scheduler.wake(target, run.wakeAt).catch(() => deps.log?.(`wake job not queued: ${run.id}`));
}

const backoff = (attempt: number) => Math.min(1_000 * 2 ** attempt, MAX_BACKOFF_MS);

/** Sends what a step left to send. False when the run now sleeps or has ended. */
async function deliver(
  deps: EngineDeps, run: Run, fence: number, activation: Activation, graph: GraphIndex, step: Step,
) {
  const pending = run.state.pending!;
  while (pending.chunks.length > 0) {
    const [first] = pending.chunks;
    if (first.delay > 0 && !pending.slept) {
      pending.slept = true;
      await suspend(deps, run, fence, activation, first.delay * 1_000);
      return false;
    }
    let count = 1;
    while (count < MAX_BATCH && pending.chunks[count]?.delay === 0) count++;
    if (run.conversationId === null) {
      await failRun(deps, run, fence, activation, step, 'This run has no conversation to send to');
      return false;
    }
    try {
      await deps.core.messages({
        accountId: run.accountId,
        conversationId: run.conversationId,
        runId: run.id,
        batchId: `${run.id}:${run.executedSteps}:${pending.part}`,
        items: pending.chunks.slice(0, count).map((c) => c.item),
        systemEvent: run.state.systemEvent,
      });
    } catch (err) {
      if (!(err instanceof CoreError)) throw err;
      // An answer, even a refusal, is not a crash: the sends have their own limit.
      run.state.crashes = 0;
      if (err.code === 'human_owns') {
        finish(run, 'cancelled', deps.now!(), undefined, 'A person holds the conversation');
        await save(deps, run, fence, activation);
      } else if (err.retriable && pending.attempts < MAX_SEND_ATTEMPTS) {
        await suspend(deps, run, fence, activation, backoff(pending.attempts++));
      } else {
        await failRun(deps, run, fence, activation, step, `The message was not sent: ${err.code}`);
      }
      return false;
    }
    pending.chunks.splice(0, count);
    Object.assign(pending, { part: pending.part + 1, slept: false, attempts: 0 });
    run.state.crashes = 0;
    run.wakeAt = null;
    if (pending.chunks.length === 0) advance(run, graph, pending.next, deps.now!());
    await save(deps, run, fence, activation);
  }
  return true;
}

/** Creates what a step spawned; false when the run may not start another. */
async function spawn(deps: EngineDeps, run: Run, outcome: Outcome, ids: string[]): Promise<boolean> {
  for (const [n, wanted] of (outcome.spawn ?? []).entries()) {
    const context = newContext(run.context.context);
    context.params = structuredClone(run.context.params);
    context.payload = run.context.payload;
    const created = await createRun(
      deps.store,
      {
        id: childId(run.id, run.executedSteps, n),
        accountId: run.accountId,
        candidate: wanted.candidate,
        key: wanted.key,
        value: wanted.value,
        conversationId: run.conversationId,
        contactId: run.contactId,
        inboxId: run.inboxId,
        context,
        parentRunId: run.id,
        systemEvent: run.state.systemEvent,
        // A called flow and a successor carry the customer on; a fired one does not.
        took: wanted.child || outcome.next.kind === 'end' ? run.state.took : undefined,
        sub: wanted.child,
        // A jump to another flow replaces this run: it is no deeper.
        depth: outcome.next.kind === 'end' ? run.depth : run.depth + 1,
      },
      deps.now!(),
    );
    if (!created) return false;
    ids.push(created.id);
    if (wanted.child && outcome.next.kind === 'child') outcome.next.childId = created.id;
  }
  return true;
}

/** `counted`: `state.crashes` has this start in it already. */
export async function execute(deps: EngineDeps, run: Run, fence: number, counted: boolean): Promise<Activation> {
  const done: Activation = { spawned: [], moved: false, steps: [] };
  const version = await deps.store.version(run.accountId, run.versionId);
  if (!version) {
    await failRun(deps, run, fence, done, undefined, 'The flow version is gone', 'FLOW_FORMAT_ERROR');
    return done;
  }
  const graph = indexGraph(version.graph);
  // Counted before anything runs: a step that takes the process down is not repeated for ever.
  const crashes = (run.state.crashes ?? 0) - Number(counted);
  if (crashes >= MAX_CRASHES) {
    await failRun(deps, run, fence, done, graph.step(run.state.cursor ?? ''), 'The step was interrupted too often');
    return done;
  }
  run.state.crashes = crashes + 1;
  run.wakeAt = null;
  if (!counted) await save(deps, run, fence);

  for (let ran = 0; run.status === 'running' && !done.moved; ) {
    const step = graph.step(run.state.cursor ?? '');
    if (!step) {
      await failRun(deps, run, fence, done, undefined, 'The next step is missing', 'FLOW_FORMAT_ERROR');
      break;
    }
    if (run.state.pending) {
      if (!(await deliver(deps, run, fence, done, graph, step))) break;
      continue;
    }
    if (ran >= MAX_STEPS_PER_ACTIVATION || run.executedSteps >= MAX_STEPS_PER_RUN) {
      await failRun(deps, run, fence, done, step, 'The flow ran too many steps (is there a loop?)');
      break;
    }
    ran++;
    await runStep(deps, run, fence, version, graph, step, done);
  }
  return done;
}

async function runStep(
  deps: EngineDeps,
  run: Run,
  fence: number,
  version: FlowVersion,
  graph: GraphIndex,
  step: Step,
  done: Activation,
) {
  // `agentWaiting` too reads from the saved run which step the agent is asked for.
  if (OUTWARD.has(step.type) && done.steps.length) await save(deps, run, fence, done);
  const now = deps.now!();
  const before = JSON.stringify(run.context);
  const scope = await loadScope(deps.store, run, version, now, deps.log, done);
  const input = run.state.input;
  const ordinal = run.executedSteps + 1;
  const ctx: StepContext = {
    run,
    step,
    settings: (step.settings ?? {}) as StepContext['settings'],
    scope,
    graph,
    version,
    deps,
    ordinal,
    now,
    logs: [],
    text: (template, extra) => render(template, extra ? { ...scope, ...extra } : scope),
    rank: rankFor(run.context.context.channel),
    beginCall: async () => {
      const interrupted = run.state.calling === ordinal;
      run.state.calling = ordinal;
      await save(deps, run, fence, done);
      return interrupted;
    },
    fail: (message, errorType = 'STEP_EXECUTION_ERROR') => ({
      next: { kind: 'end', status: 'failed', errorType, message },
    }),
  };

  let outcome: Outcome;
  try {
    const executor = EXECUTORS[step.type];
    if (!executor) throw new StepError(`Unknown step type: ${step.type}`, 'FLOW_FORMAT_ERROR');
    outcome = await executor(ctx, input);
    if (!(await spawn(deps, run, outcome, done.spawned))) {
      outcome = ctx.fail(`More than ${MAX_STARTS_PER_MINUTE} runs a minute in one conversation`);
    }
  } catch (err) {
    if (err instanceof LostLock) throw err;
    if (err instanceof CoreError && err.retriable) {
      const attempt = run.state.crashes ?? 1;
      // A step that began an outside call is not repeated: it may have done half its work.
      if (attempt < MAX_CRASHES && run.state.calling !== ordinal) {
        await suspend(deps, run, fence, done, backoff(attempt));
        done.moved = true;
        return;
      }
    } else if (!(err instanceof StepError || err instanceof CoreError || FOREIGN.has(step.type))) {
      // Our own trouble (database, Redis): the run stays as it is and is picked up again.
      throw err;
    }
    const known = err instanceof StepError || err instanceof CoreError || err instanceof CodeError;
    const reason = err instanceof CodeError ? `${err.code}: ${err.message}` : (err as Error).message;
    // As for a message: a person took the conversation, so the run steps aside.
    outcome =
      err instanceof CoreError && err.code === 'human_owns'
        ? { next: { kind: 'end', status: 'cancelled', message: 'A person holds the conversation' } }
        : ctx.fail(
            known ? reason : 'The step failed',
            err instanceof StepError ? err.errorType : 'STEP_EXECUTION_ERROR',
          );
  }

  if (Buffer.byteLength(JSON.stringify(run.context)) > MAX_CONTEXT_BYTES) {
    run.context = JSON.parse(before) as Run['context'];
    outcome = ctx.fail('The run holds more than 64 KB of data');
  }

  run.executedSteps = ordinal;
  const called = run.state.calling === ordinal;
  delete run.state.input;
  delete run.state.calling;
  run.state.crashes = 0;
  done.moved ||= outcome.moved === true;

  const failed = outcome.next.kind === 'end' && outcome.next.status === 'failed';
  const waits = outcome.next.kind === 'wait' || outcome.next.kind === 'child';
  const rows = done.steps;
  rows.push({ ...logRow(run, step, 'start', 'NEW'), input: excerpt(shownSettings(step)) });
  if (input) rows.push({ ...logRow(run, step, 'reply', 'EXCUTED'), input: excerpt({ text: input.text }) });
  if (ctx.logs.length) {
    rows.push({ ...logRow(run, step, 'log', 'EXCUTED'), output: excerpt({ lines: ctx.logs }) });
  }
  if (outcome.apiError) {
    run.errorType = 'API_ERROR';
    rows.push({ ...logRow(run, step, 'error', 'EXCUTED'), output: excerpt({ errorType: 'API_ERROR', message: outcome.apiError }) });
  }
  // What the step said, when it has nothing else to show for itself.
  const said = (outcome.send ?? []).map((c) => c.item).filter((item) => item.kind !== 'typing');
  const output = excerpt(
    failed && outcome.next.kind === 'end'
      ? { errorType: outcome.next.errorType, message: outcome.next.message }
      : (outcome.log ?? (said.length ? { items: said } : undefined)),
  );
  rows.push({
    ...logRow(run, step, failed ? 'error' : 'end', waits ? 'PENDING' : 'EXCUTED'),
    output,
    durationMs: Math.max(0, deps.now!().getTime() - now.getTime()),
  });

  // A text that rendered empty is nothing to say, and omni-core refuses it.
  const send = (outcome.send ?? []).filter((c) => c.item.kind !== 'text' || c.item.text.trim() !== '');
  if (send.length) {
    run.state.pending = { chunks: send, part: 0, slept: false, attempts: 0, next: outcome.next };
  } else {
    advance(run, graph, outcome.next, deps.now!());
    // Asked again and still waiting: the time to decide runs from the first time.
    if (run.state.approvalBy && run.status === 'waiting') run.expiresAt = new Date(run.state.approvalBy);
    delete run.state.approvalBy;
    if (done.moved && run.status === 'running') run.wakeAt = deps.now!();
    // An answer that a question took is still in the saved run, and is taken the same way again.
    const quiet = QUIET.has(step.type) || (input !== undefined && !FOREIGN.has(step.type));
    if (quiet && !called && !outcome.spawn?.length && !done.moved && run.status === 'running') return;
  }
  await save(deps, run, fence, done);
}
