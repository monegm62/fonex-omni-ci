/**
 * Design 11, Debug Console and Test: the draft runs on an engine of its own whose world is
 * closed. Nothing is sent, no action is called, no conversation is touched and no AI agent is
 * asked; what would be sent goes to the caller's stream. The runs are stored with their mode and
 * a conversation id below zero, which the live engine's timers and sweeper skip.
 * API steps and `http()` in code do call out: that is what they are for.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { Engine } from '../engine/engine.js';
import { CoreError, type CoreClient, type EngineDeps, type Locks, type Scheduler } from '../engine/ports.js';
import { finish } from '../engine/runner.js';
import type { Store, Target } from '../engine/store.js';
import { createRun, newContext } from '../engine/triggers.js';
import type { FlowVersion, Run } from '../engine/types.js';
import { clean } from '../engine/values.js';
import type { DebugBus, DebugMessage } from './debug-bus.js';
import { mask } from './mask.js';

/** Design 11: a session lasts 30 minutes. */
const LIFETIME_MS = 30 * 60 * 1_000;
/** Each holds a stream open. */
export const MAX_PER_ACCOUNT = 10;

export type EndReason = 'finished' | 'expired' | 'aborted';

export interface SessionInput {
  accountId: number;
  userId: number;
  mode: 'debug' | 'test';
  /** The draft, as a version with id 0. */
  version: FlowVersion;
  /** The JSON event editor: the flow's `{{payload.*}}`. */
  event: unknown;
  emit: (name: 'run' | 'step' | 'message' | 'end', data: unknown) => void;
  /** After `end`: the stream may be closed. */
  closed: () => void;
}

interface Session {
  accountId: number;
  userId: number;
  send(text: string, payload: string | null): Promise<void>;
  stop(reason: EndReason): Promise<void>;
  idle(): Promise<void>;
}

/** The store of one session: the draft is its version 0, and its steps are also streamed. */
function sessionStore(
  inner: Store,
  input: SessionInput,
  cancelled: (identifier: string) => void,
  over: () => boolean,
): Store {
  const own: Partial<Store> = {
    exclusive: (key, work) => inner.exclusive(key, (tx) => work(sessionStore(tx, input, cancelled, over))),
    version: async (accountId, versionId) =>
      versionId === 0 ? structuredClone(input.version) : inner.version(accountId, versionId),
    // Once the session is over the engine writes nothing: its next save stops it.
    createRun: async (run, limit) => !over() && inner.createRun({ ...run, mode: input.mode }, limit),
    resume: async (...args) => !over() && inner.resume(...args),
    saveRun: async (run, fence, { steps = [] } = {}) => {
      // A test is not a use of the flow: it is not noted as its last run.
      if (over() || !(await inner.saveRun(run, fence, { steps }))) return false;
      const created_at = new Date().toISOString();
      for (const s of steps) {
        input.emit('step', {
          run_id: s.runId,
          ordinal: s.ordinal,
          step_id: s.stepId,
          step_type: s.stepType,
          block_name: s.blockName,
          event: s.event,
          step_status: s.status,
          input: s.input ?? null,
          output: s.output ?? null,
          duration_ms: s.durationMs ?? null,
          created_at,
        });
      }
      return true;
    },
    cancelTimer: async (accountId, conversationId, runId, identifier) => {
      await inner.cancelTimer(accountId, conversationId, runId, identifier);
      cancelled(identifier);
    },
    // It owes omni-core nothing.
    addRelease: async () => undefined,
  };
  return new Proxy(inner, {
    get(target, name: keyof Store) {
      return own[name] ?? (target[name] as (...args: unknown[]) => unknown).bind(target);
    },
  });
}

export function createDebugSessions(
  base: EngineDeps,
  {
    lifetimeMs = LIFETIME_MS,
    maxPerAccount = MAX_PER_ACCOUNT,
    bus,
  }: { lifetimeMs?: number; maxPerAccount?: number; bus?: DebugBus } = {},
) {
  /** The sessions of this process; the bus finds those of the others. */
  const open = new Map<string, Session>();
  const deliver = async ({ runId, accountId, userId, message }: DebugMessage) => {
    const found = open.get(runId);
    if (!found || found.accountId !== accountId || found.userId !== userId) return false;
    await found.send(message.text, message.payload);
    return true;
  };
  bus?.listen(deliver);
  const now = () => base.now?.() ?? new Date();

  function session(input: SessionInput, runId: string): Session {
    const { accountId } = input;
    const conversationId = -randomInt(1, 2 ** 47);
    const target: Target = { accountId, conversationId };
    /** The pending Set Timers, by name. */
    const timers = new Map<string, NodeJS.Timeout>();
    const drop = (identifier: string) => {
      const timeout = timers.get(identifier);
      if (!timeout) return;
      clearTimeout(timeout);
      timeouts.delete(timeout);
      timers.delete(identifier);
    };
    const store = sessionStore(base.store, input, drop, () => over);
    /** The locks this session's engine holds now. */
    const held = new Set<Promise<void>>();
    const locks: Locks = {
      ping: () => base.locks.ping(),
      async acquire(name) {
        if (over) return null;
        const lock = await base.locks.acquire(name);
        if (!lock || over) {
          await lock?.release();
          return null;
        }
        let freed!: () => void;
        const busy = new Promise<void>((resolve) => (freed = resolve));
        held.add(busy);
        return {
          async release() {
            await lock.release();
            held.delete(busy);
            freed();
          },
        };
      },
    };
    const expiresAt = now().getTime() + lifetimeMs;
    const flowType = input.version.flowType;
    const channel = flowType === 'general' ? 'web_chat' : flowType;
    const timeouts = new Set<NodeJS.Timeout>();
    const work = new Set<Promise<void>>();
    let over = false;
    let created: Promise<Run | null> = Promise.resolve(null);

    const track = (task: () => Promise<unknown>) => {
      const running: Promise<void> = task()
        .then(() => settle())
        .catch(async (err: Error) => {
          base.log?.(`debug session failed: ${err.name}`);
          await stop('aborted').catch(() => {});
        })
        .finally(() => work.delete(running));
      work.add(running);
    };
    const at = (when: Date, task: () => Promise<unknown>) => {
      const timeout = setTimeout(
        () => {
          timeouts.delete(timeout);
          track(task);
        },
        // A little late: the engine refuses a timer that is not due yet.
        Math.max(0, when.getTime() - now().getTime()) + 20,
      );
      timeout.unref();
      timeouts.add(timeout);
      return timeout;
    };

    const sent = new Set<string>();
    const core: CoreClient = {
      async messages({ batchId, items }) {
        if (sent.has(batchId)) return;
        sent.add(batchId);
        input.emit('message', { items: mask(items) });
      },
      action: async () => ({}),
      async conversation() {
        throw new CoreError(404, 'not_found');
      },
      lookups: (...args) => base.core.lookups(...args),
      release: async () => {},
    };
    const scheduler: Scheduler = {
      wake: async (_target, when) => void at(when, () => engine.drive(target)),
      async timer(timer, when) {
        drop(timer.identifier);
        // Due after the session: it could never fire here, and must not hold the session open.
        if (when.getTime() >= expiresAt) return;
        timers.set(timer.identifier, at(when, () => engine.fireTimer(accountId, timer.id)));
      },
      release: async () => {},
    };
    const engine = new Engine({ ...base, store, locks, core, scheduler, agent: undefined, intent: undefined });

    const expiry = setTimeout(() => void stop('expired').catch(() => {}), lifetimeMs);
    expiry.unref();

    async function end(reason: EndReason) {
      if (over) return;
      over = true;
      clearTimeout(expiry);
      for (const timeout of timeouts) clearTimeout(timeout);
      open.delete(runId);
      void bus?.drop(runId).catch(() => {});
      try {
        await finishRuns(reason);
      } finally {
        // Whatever failed, the stream must not stay open.
        input.closed();
      }
    }

    async function finishRuns(reason: EndReason) {
      if (reason !== 'finished') {
        // An early abort: the run must exist before it can be cancelled.
        await created.catch(() => {});
        // And whatever the engine was doing must be done, so that nothing appears afterwards.
        await Promise.all(held);
        const fence = await base.store.nextFence();
        await base.store.claim(accountId, conversationId, fence);
        for (const run of await base.store.activeRuns(accountId, conversationId)) {
          finish(run, 'cancelled', now(), undefined, 'The debug session ended');
          run.updatedAt = now();
          await base.store.saveRun(run, fence);
        }
      }
      const root = await base.store.getRun(accountId, runId);
      input.emit('end', {
        status: root?.status ?? 'cancelled',
        reason,
        error_type: root?.errorType ?? null,
        error_message: root?.errorMessage ?? null,
      });
    }
    const stop = (reason: EndReason) => end(reason);

    async function settle() {
      await engine.idle();
      if (over || timeouts.size > 0) return;
      if ((await store.activeRuns(accountId, conversationId)).length === 0) await end('finished');
    }

    const start = async () => {
      const context = newContext({ conversationId: null, channel, platform: channel, language: 'en' });
      context.payload = clean(input.event ?? {});
      created = createRun(
        store,
        {
          id: runId,
          accountId,
          candidate: { flowId: input.version.flowId, versionId: 0 },
          key: 'NEW_MESSAGE',
          value: '',
          conversationId,
          contactId: null,
          inboxId: null,
          context,
        },
        now(),
      );
      if (!(await created)) return end('aborted');
      if (!over) await engine.drive(target);
    };
    input.emit('run', { run_id: runId });
    track(start);

    return {
      accountId,
      userId: input.userId,
      stop,
      async send(text, payload) {
        await engine.dispatch({
          accountId,
          conversationId,
          contactId: null,
          inboxId: null,
          channel,
          inboxChannelId: '',
          language: 'en',
          message: { id: `debug-${randomUUID()}`, text, payload, attachments: [] },
          contact: {},
          mayStart: false,
        });
        track(async () => {});
      },
      async idle() {
        while (work.size > 0) await Promise.all(work);
      },
    };
  }

  return {
    /** The run's id, or null when the workspace has its sessions open already. */
    async start(input: SessionInput): Promise<string | null> {
      const mine = [...open.values()].filter((s) => s.accountId === input.accountId);
      if (mine.length >= maxPerAccount) return null;
      const runId = randomUUID();
      // Without Redis nothing runs anyway.
      if (bus) await bus.hold(runId, lifetimeMs + 60_000);
      // Registered before its first await, so that an early abort finds it.
      open.set(runId, session(input, runId));
      return runId;
    },
    /** The next message of the preview chat; false when this person has no such session. */
    async send(runId: string, accountId: number, userId: number, message: { text: string; payload: string | null }) {
      const asked = { runId, accountId, userId, message };
      return open.has(runId) || !bus ? deliver(asked) : bus.pass(asked);
    },
    async abort(runId: string) {
      await open.get(runId)?.stop('aborted');
    },
    async closeAll() {
      await Promise.all([...open.values()].map((s) => s.stop('aborted')));
    },
    /** Resolves when no open session has work under way. */
    async idle() {
      await Promise.all([...open.values()].map((s) => s.idle()));
    },
  };
}

export type DebugSessions = ReturnType<typeof createDebugSessions>;
