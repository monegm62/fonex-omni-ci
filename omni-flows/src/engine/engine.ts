/**
 * The way in: omni-core's messages and events, timers and the sweeper. One activation per
 * conversation at a time (a Redis lock, with a Postgres fencing token behind it); who answers a
 * message is decided in one Postgres transaction, apart from that lock.
 */
import { rankFor, createRun, detectIntent, MAX_LAST_MESSAGE, messageTrigger, newContext } from './triggers.js';
import type { EngineDeps } from './ports.js';
import { advance, execute, finish, LostLock, MAX_CONTEXT_BYTES, queueRelease, save } from './runner.js';
import { CoreError } from './ports.js';
import { indexGraph } from './graph-index.js';
import { MAX_DEPTH } from './steps.js';
import { detectLanguage } from './scope.js';
import type { Arrival, DispatchResponse, InboxBody, InboxEntry, Store, Target } from './store.js';
import type { Channel, Contact, InboundMessage, Run } from './types.js';
import { clean, cut } from './values.js';

/** Stale means nobody has touched it for longer than any step can take. */
const STALE_MS = 60_000;
const MAX_PASSES = 1_000;
/** The runs' retention (design: 90 days). */
const RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;
/** A conversation that is over takes its waiting questions with it. */
const CLOSING_EVENTS = new Set(['conversation_resolved', 'bot_handover']);
/** omni-core lets their runs write where it refuses others: a queued or a resolved conversation. */
const NAMED_EVENTS = new Set(['handover_timeout', 'bot_handover', 'out_of_working_hours', 'conversation_resolved']);

export interface DispatchInput {
  accountId: number;
  conversationId: number;
  contactId: number | null;
  inboxId: number | null;
  channel: Channel;
  inboxChannelId: string;
  language: string;
  message: InboundMessage;
  contact: Contact;
  mayStart: boolean;
}

export interface EventInput {
  accountId: number;
  eventId: string;
  event: string;
  conversationId: number | null;
  contactId: number | null;
  inboxId: number | null;
  data: Record<string, unknown>;
  /** Runs started after it are not the event's to close. */
  occurredAt?: Date;
}

const conversationKey = (accountId: number, conversationId: number) => `${accountId}:c${conversationId}`;
const keyOf = (target: Target) =>
  'runId' in target ? `${target.accountId}:r${target.runId}` : conversationKey(target.accountId, target.conversationId);

const isExpired = (run: Run, now: Date) => run.status === 'waiting' && run.expiresAt !== null && run.expiresAt <= now;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const awaitsCustomer = (run: Run) => run.status === 'waiting' && run.state.wait?.for !== 'child';
const isDue = (run: Run, now: Date) => run.status === 'running' && (run.wakeAt === null || run.wakeAt <= now);

export class Engine {
  private readonly deps: EngineDeps;
  private readonly background = new Set<Promise<void>>();

  constructor(deps: EngineDeps) {
    this.deps = { now: () => new Date(), random: Math.random, ...deps };
  }

  private now() {
    return this.deps.now!();
  }

  /** Starts work the caller does not wait for; a failure is logged and left to the sweeper. */
  private later(work: () => Promise<unknown>): void {
    const task: Promise<void> = work()
      .then(() => {})
      .catch((err: Error) => this.deps.log?.(`engine work failed: ${err.name}`))
      .finally(() => this.background.delete(task));
    this.background.add(task);
  }

  private async companyActive(accountId: number): Promise<boolean> {
    return (await this.deps.core.active?.(accountId)) ?? true;
  }

  conversationRuns(accountId: number, conversationId: number) {
    return this.deps.store.conversationRuns(accountId, conversationId);
  }

  /**
   * Whether this run of the account is still on this Trigger Agent step, so a call held for it
   * may run. `running`: the agent is being asked, the first time (its number not yet saved) or
   * again. A cancelled, expired or ended run is not.
   */
  async agentWaiting(accountId: number, runId: string, ordinal: number): Promise<boolean> {
    const run = UUID.test(runId) ? await this.deps.store.getRun(accountId, runId) : undefined;
    if (!run) return false;
    if (run.status === 'running') return (run.state.agentCall ?? run.executedSteps + 1) === ordinal;
    // A finished run keeps neither: `finish` drops them.
    return run.state.wait?.for === 'agent' && run.state.agentCall === ordinal && !isExpired(run, this.now());
  }

  /** Resolves when nothing this process started is still running. */
  async idle(): Promise<void> {
    while (this.background.size > 0) await Promise.all(this.background);
  }

  async dispatch(input: DispatchInput): Promise<DispatchResponse> {
    const { accountId, conversationId, message } = input;
    // A message answered "handled" must be one that can be run: without Redis omni-core moves on.
    const look = async () =>
      (await Promise.all([this.deps.store.arrival(accountId, conversationId, this.now()), this.deps.locks.ping()]))[0];
    let arrival = await look();
    const { settings } = arrival;
    // With detection on, what the customer writes beats the default omni-core sends.
    const detected = settings.languageDetection ? detectLanguage(message.text) : undefined;
    // A waiting run keeps its language when the reply shows none.
    const reply = settings.languageDetection ? detected : input.language || undefined;
    const body: InboxBody = {
      message,
      mayStart: input.mayStart,
      contactId: input.contactId,
      inboxId: input.inboxId,
      inboxChannelId: input.inboxChannelId,
      channel: input.channel,
      language: detected ?? (input.language || 'en'),
      replyLanguage: reply,
      contact: input.contact,
    };
    // Before the transaction: an intent model may be slow. A model costs money, so it is not asked
    // while a run is under way: the message is that run's answer.
    let intent: string | null = null;
    if (input.mayStart && !(this.deps.intent && arrival.busy)) {
      intent = await detectIntent(this.deps, accountId, message.text, arrival);
      // The model may have taken seconds.
      if (this.deps.intent && arrival.intents.length > 0) arrival = await look();
    }
    const store = this.deps.store;
    const response = await store.exclusive(conversationKey(accountId, conversationId), async (tx) => {
      const received = await tx.receive({
        accountId,
        kind: 'message',
        externalId: message.id,
        conversationId,
        body,
      });
      const { entry, oldest } = received;
      if (entry.duplicate) return entry.response ?? ({ status: 'not_handled' } as const);
      const active = received.active.filter((r) => !isExpired(r, this.now()));
      // Behind a run, or behind an older message that nobody has read yet.
      if (active.length > 0 || oldest.id !== entry.id) {
        const run = active.filter(awaitsCustomer).at(-1) ?? active.at(-1);
        const answer: DispatchResponse = { status: 'handled', run_id: run?.id ?? oldest.response!.run_id! };
        await tx.answerInbox(accountId, entry.id, answer, false);
        return answer;
      }
      const run = input.mayStart ? await this.startForMessage(tx, entry, intent, arrival) : null;
      const answer: DispatchResponse = run ? { status: 'handled', run_id: run.id } : { status: 'not_handled' };
      await tx.answerInbox(accountId, entry.id, answer, true);
      return answer;
    });
    if (response.status === 'handled') this.later(() => this.drive({ accountId, conversationId }));
    return response;
  }

  private async startForMessage(
    store: Store, entry: InboxEntry, intent: string | null, arrival: Arrival,
  ): Promise<Run | null> {
    const { accountId, conversationId, body } = entry;
    const channel = body.channel ?? null;
    const trigger = messageTrigger(arrival, channel, body.inboxChannelId ?? '', intent);
    if (!trigger) return null;
    return createRun(
      store,
      {
        accountId,
        ...trigger,
        conversationId,
        took: body.message?.id,
        contactId: body.contactId ?? null,
        inboxId: body.inboxId ?? null,
        context: newContext({
          lastMessage: cut(body.message?.text ?? '', MAX_LAST_MESSAGE),
          conversationId,
          contactId: body.contactId ?? null,
          channel,
          platform: channel,
          language: body.language ?? 'en',
          userInfo: body.contact ?? {},
        }),
      },
      this.now(),
    );
  }

  async event(input: EventInput): Promise<void> {
    const { accountId, conversationId, eventId } = input;
    const candidates = (await this.deps.store.triggers(accountId, 'SYSTEM_EVENT')).filter(
      (t) => t.value === input.event,
    );
    // Its channel and language; a failure here is a 5xx and omni-core sends the event again.
    const conversation =
      candidates.length && conversationId !== null
        ? await this.deps.core.conversation(accountId, { conversation_id: conversationId })
        : undefined;
    const key =
      conversationId === null ? `${accountId}:e${eventId}` : conversationKey(accountId, conversationId);

    const run = await this.deps.store.exclusive(key, async (tx) => {
      const entry = await tx.addInbox({
        accountId,
        kind: 'event',
        externalId: eventId,
        conversationId,
        body: {},
      });
      if (entry.duplicate) return null;
      await tx.answerInbox(accountId, entry.id, null, true);
      if (CLOSING_EVENTS.has(input.event) && conversationId !== null) {
        const fence = await tx.nextFence();
        const until = input.occurredAt ?? this.now();
        const older = (r: Run) => r.status === 'waiting' && r.startedAt <= until;
        for (const waiting of (await tx.activeRuns(accountId, conversationId)).filter(older)) {
          finish(waiting, 'cancelled', this.now(), undefined, `The event ${input.event} closed it`);
          await tx.saveRun(waiting, fence);
        }
      }
      const channel = conversation?.channel ?? null;
      const [candidate] = rankFor(channel)(candidates);
      if (!candidate) return null;
      const contactId = input.contactId ?? conversation?.contact_id ?? null;
      const context = newContext({
        conversationId,
        contactId,
        channel,
        platform: channel,
        language: conversation?.language ?? 'en',
        userInfo: (clean(conversation?.contact ?? {}) as Contact),
      });
      context.payload = clean(input.data);
      return createRun(
        tx,
        {
          accountId,
          candidate,
          key: 'SYSTEM_EVENT',
          value: input.event,
          conversationId,
          contactId,
          inboxId: input.inboxId ?? conversation?.inbox_id ?? null,
          context,
          systemEvent: NAMED_EVENTS.has(input.event) ? input.event : undefined,
        },
        this.now(),
      );
    });
    if (run) this.later(() => this.drive(targetOf(run)));
    // What queued behind a closed run must not wait for the sweeper.
    if (conversationId !== null && CLOSING_EVENTS.has(input.event)) {
      this.later(() => this.drive({ accountId, conversationId }));
    }
  }

  /**
   * Design 8.7: starts the flow's live version by its WEBHOOK trigger of this name. No run id
   * when no active flow of the account has one, or (`busy`) its starts are used up.
   */
  async webhook(input: {
    accountId: number;
    flowId: number;
    name: string;
    payload: unknown;
  }): Promise<{ runId?: string; busy?: boolean; tooLarge?: boolean }> {
    const { accountId, flowId, name } = input;
    const candidate = (await this.deps.store.triggers(accountId, 'WEBHOOK')).find(
      (t) => t.flowId === flowId && t.value === name,
    );
    if (!candidate || !(await this.companyActive(accountId))) return {};
    const context = newContext();
    context.payload = clean(input.payload);
    // Such a run could only fail: better that the sender hears of it.
    if (Buffer.byteLength(JSON.stringify(context)) > MAX_CONTEXT_BYTES) return { tooLarge: true };
    // The count of this second's starts and the new run, in turn.
    const run = await this.deps.store.exclusive(`${accountId}:w${flowId}`, (tx) =>
      createRun(
        tx,
        {
          accountId,
          candidate,
          key: 'WEBHOOK',
          value: name,
          conversationId: null,
          contactId: null,
          inboxId: null,
          context,
        },
        this.now(),
      ),
    );
    if (!run) return { busy: true };
    this.later(() => this.drive(targetOf(run)));
    return { runId: run.id };
  }

  /**
   * omni-ai's approval in a conversation is decided or has expired: the runs waiting for it ask
   * their agent again (design 8.5). Gives the number of runs woken.
   */
  async agentDecided(accountId: number, conversationId: number): Promise<number> {
    const woken = await this.deps.store.exclusive(conversationKey(accountId, conversationId), async (tx) => {
      const fence = await tx.nextFence();
      const waiting = (await tx.activeRuns(accountId, conversationId)).filter(
        (r) => r.status === 'waiting' && r.state.wait?.for === 'agent' && !isExpired(r, this.now()),
      );
      for (const run of waiting) {
        run.state.approvalBy = run.expiresAt?.toISOString();
        Object.assign(run, { status: 'running', waitingStepId: null, expiresAt: null, updatedAt: this.now() });
        delete run.state.wait;
        if (!(await tx.saveRun(run, fence))) throw new LostLock();
      }
      return waiting.length;
    });
    if (woken > 0) this.later(() => this.drive({ accountId, conversationId }));
    return woken;
  }

  /** A Set Timer has expired (BullMQ job or sweeper). Marking it and starting its flow is one step. */
  async fireTimer(accountId: number, id: number): Promise<void> {
    // For a company that is not active the timer is used up and starts nothing.
    const active = await this.companyActive(accountId);
    const run = await this.deps.store.exclusive(`${accountId}:t${id}`, async (tx) => {
      const timer = await tx.fireTimer(accountId, id, this.now());
      if (!timer || !active) return null;
      const origin = timer.runId ? await tx.getRun(accountId, timer.runId) : undefined;
      const context = origin ? structuredClone(origin.context) : newContext();
      const all = await tx.triggers(accountId, 'REMINDER_EXPIRATION');
      const [candidate] = rankFor(context.context.channel)(all.filter((t) => t.value === timer.identifier));
      if (!candidate) return null;
      // A flow that sets its own timer again is a chain like any other.
      const depth = origin ? origin.depth + 1 : 0;
      if (depth > MAX_DEPTH) {
        this.deps.log?.(`timer ${id} started nothing: flows fire each other too deeply`);
        return null;
      }
      const started = await createRun(
        tx,
        {
          accountId,
          candidate,
          key: 'REMINDER_EXPIRATION',
          value: timer.identifier,
          conversationId: timer.conversationId,
          contactId: context.context.contactId,
          inboxId: origin?.inboxId ?? null,
          context,
          depth,
        },
        this.now(),
      );
      if (!started) this.deps.log?.(`timer ${id} started nothing: flow ${candidate.flowId} is over its rate or has no start`);
      return started;
    });
    if (run) this.later(() => this.drive(targetOf(run)));
  }

  /** Runs everything due for a conversation (or a run without one). One holder at a time. */
  async drive(target: Target): Promise<void> {
    const key = keyOf(target);
    let lost = 0;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const lock = await this.deps.locks.acquire(key);
      // The holder looks again after releasing.
      if (!lock) return;
      try {
        if (!(await this.companyActive(target.accountId))) return await this.halt(target);
        await this.work(target);
      } catch (err) {
        if (!(err instanceof LostLock)) throw err;
        // Once more: the other holder is done, or holds the lock we then miss.
        if (++lost > 1) return;
      } finally {
        await lock.release();
      }
      if (!(await this.hasWork(target))) return;
    }
  }

  /**
   * A company that is not active: what would have run now is cancelled and what waits to be read
   * is put aside, so that nothing old goes out when it is active again.
   */
  private async halt(target: Target): Promise<void> {
    const { store } = this.deps;
    const { accountId } = target;
    const fence = await store.nextFence();
    await store.claim(accountId, 'runId' in target ? [target.runId] : target.conversationId, fence);
    const runs =
      'runId' in target ? [await store.getRun(accountId, target.runId)] : await store.activeRuns(accountId, target.conversationId);
    for (const run of runs) {
      if (run?.status !== 'running') continue;
      finish(run, 'cancelled', this.now(), undefined, 'The company is suspended');
      await save(this.deps, run, fence);
    }
    if ('runId' in target) return;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const entry = await store.nextInbox(accountId, target.conversationId);
      if (!entry) return;
      await store.answerInbox(accountId, entry.id, entry.response ?? null, true);
    }
  }

  private async hasWork(target: Target): Promise<boolean> {
    if ('runId' in target) return false;
    return this.deps.store.hasWork(target.accountId, target.conversationId, this.now());
  }

  private async work(target: Target): Promise<void> {
    const { store } = this.deps;
    const { accountId } = target;
    let fence: number | null = null;
    const family = 'runId' in target ? [target.runId] : [];
    /** Runs whose start here is counted already. */
    const counted = new Set<string>();

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const now = this.now();
      let runs: Run[];
      let entry: InboxEntry | undefined;
      // First the claim: what is read after it cannot be changed by an older holder.
      if ('runId' in target) {
        fence ??= await store.nextFence();
        await store.claim(accountId, family, fence);
        runs = (await Promise.all(family.map((id) => store.getRun(accountId, id)))).filter(
          (r): r is Run => r?.status === 'running' || r?.status === 'waiting',
        );
      } else {
        const taken = await store.take(accountId, target.conversationId, fence, now);
        ({ fence, runs, next: entry } = taken);
        if (taken.counted) counted.add(taken.counted);
      }

      const expired = runs.find((r) => isExpired(r, now));
      if (expired) {
        expired.state.unanswered = expired.state.wait?.for === 'agent';
        finish(expired, 'expired', now);
        await save(this.deps, expired, fence);
        continue;
      }
      if (await this.resumeParent(runs, fence)) continue;

      let due = runs.find((r) => counted.has(r.id) && isDue(r, now)) ?? runs.find((r) => isDue(r, now));
      const waiting = runs.filter(awaitsCustomer).at(-1);
      if (!due && entry && waiting && !runs.some((r) => r.status === 'running')) {
        // Nobody else may change these runs now, except an event that closes them.
        if (!(await this.answer(entry, waiting, fence))) throw new LostLock();
        due = waiting;
        counted.add(due.id);
      }
      if (due) {
        const { spawned, moved } = await execute(this.deps, due, fence, counted.delete(due.id));
        family.push(...spawned);
        if (moved && due.conversationId !== null && 'runId' in target) {
          const conversationId = due.conversationId;
          this.later(() => this.drive({ accountId, conversationId }));
          return;
        }
        // It was alone: the caller looks once more after the lock is released, and that is enough.
        if (!('runId' in target) && runs.length === 1 && spawned.length === 0) return;
        continue;
      }
      if (runs.some((r) => r.status === 'running') || 'runId' in target || !entry) return;
      await this.consume(entry);
    }
  }

  /** Puts a finished child's parent back to work, or ends it the way the child ended. */
  private async resumeParent(runs: Run[], fence: number): Promise<boolean> {
    for (const parent of runs) {
      if (parent.status !== 'waiting' || parent.state.wait?.for !== 'child') continue;
      const child = await this.deps.store.getRun(parent.accountId, parent.state.wait.childId);
      if (child && (child.status === 'running' || child.status === 'waiting')) continue;
      const version = await this.deps.store.version(parent.accountId, parent.versionId);
      parent.status = 'running';
      parent.waitingStepId = null;
      // The parent answers for what the flow it called took or left.
      parent.state.took = child?.state.took ?? parent.state.took;
      parent.state.unanswered = child?.state.unanswered;
      if (child?.status === 'completed' && version) {
        advance(parent, indexGraph(version.graph), { kind: 'port', port: 'out' }, this.now());
      } else {
        const status = !child || child.status === 'completed' ? 'failed' : child.status;
        const type = status === 'failed' ? 'STEP_EXECUTION_ERROR' : undefined;
        finish(parent, status as Exclude<Run['status'], 'running' | 'waiting'>, this.now(), type, `The flow it ran ${status}`);
      }
      await save(this.deps, parent, fence);
      return true;
    }
    return false;
  }

  /** The oldest queued message answers the run that waits for it. False when that is no longer so. */
  private answer(entry: InboxEntry, run: Run, fence: number): Promise<boolean> {
    const { body } = entry;
    const message = body.message!;
    // An agent's approval is not the customer's to give: the agent is asked again with what it had,
    // and the time to decide does not start over.
    const approval = run.state.wait?.for === 'agent';
    if (!approval) run.context.context.lastMessage = cut(message.text, MAX_LAST_MESSAGE);
    if (approval) run.state.approvalBy = run.expiresAt?.toISOString();
    if (approval) run.state.interjection = message.text;
    Object.assign(run, { status: 'running', waitingStepId: null, expiresAt: null });
    delete run.state.wait;
    run.state.input = message;
    run.state.took = message.id;
    // Counted before it runs (see `execute`), in the same write.
    run.state.crashes = (run.state.crashes ?? 0) + 1;
    run.context.context.language = body.replyLanguage ?? run.context.context.language;
    run.updatedAt = this.now();
    return this.deps.store.resume(run, entry.id, fence, this.now());
  }

  /** The oldest queued message, with no run left to answer: it starts a flow. Done once. */
  private async consume(entry: InboxEntry): Promise<void> {
    const { accountId, conversationId, body } = entry;
    const message = body.message!;
    const arrival = await this.deps.store.arrival(accountId, conversationId!, this.now());
    const intent = body.mayStart ? await detectIntent(this.deps, accountId, message.text, arrival) : null;
    const release = await this.deps.store.exclusive(conversationKey(accountId, conversationId!), async (tx) => {
      // Since the caller looked, another holder may have read the message, or the runs changed.
      // Then nothing is done here and the caller looks again.
      if ((await tx.nextInbox(accountId, conversationId!))?.id !== entry.id) return undefined;
      if ((await tx.activeRuns(accountId, conversationId!)).length > 0) return undefined;
      const held = entry.response?.run_id;
      // The run this message waited behind gave the customer away (release, or a person): no second owner.
      const ended = held ? (await tx.getRun(accountId, held))?.status : undefined;
      const started =
        body.mayStart && ended !== 'failed' && ended !== 'handed_over'
          ? await this.startForMessage(tx, entry, intent, arrival)
          : null;
      await tx.answerInbox(accountId, entry.id, null, true);
      if (started || !held) return undefined;
      // omni-core was told a run had it, and none takes it after all.
      return tx.addRelease({
        accountId,
        conversationId: conversationId!,
        runId: held,
        messageId: message.id,
        reason: 'not_taken',
      });
    });
    if (release !== undefined) await queueRelease(this.deps, accountId, release);
  }

  /** A release job: retried until omni-core takes it (200), says no (409) or has no such conversation. */
  async deliverRelease(accountId: number, id: number): Promise<void> {
    const release = await this.deps.store.pendingRelease(accountId, id);
    if (!release) return;
    const { conversationId, runId, messageId, reason } = release;
    try {
      const numeric = /^\d{1,15}$/.test(messageId) ? Number(messageId) : messageId;
      await this.deps.core.release({ accountId, conversationId, runId, messageId: numeric, reason });
    } catch (err) {
      // Anything else may be our own token, address or omni-core failing: the customer still waits.
      // omni-core's own `not_found` is an answer; a bare 404 is a wrong address.
      if (!(err instanceof CoreError) || (err.status !== 409 && err.code !== 'not_found')) {
        const code = err instanceof CoreError ? `${err.status} ${err.code}` : (err as Error).name;
        this.deps.log?.(`error: release of run ${runId} failed, will be retried: ${code}`);
        throw err;
      }
      this.deps.log?.(`release of run ${runId} refused: ${err.code}`);
    }
    await this.deps.store.releaseDone(accountId, id);
  }

  /** Daily. */
  purge(): Promise<void> {
    return this.deps.store.purge(new Date(this.now().getTime() - RETENTION_MS));
  }

  /** At start and every few seconds: what a crash or a lost job left behind. */
  async sweep(): Promise<void> {
    const now = this.now();
    for (const timer of await this.deps.store.pendingTimers(now)) {
      await this.fireTimer(timer.accountId, timer.id).catch((err: Error) =>
        this.deps.log?.(`timer ${timer.id} not fired: ${err.name}`),
      );
    }
    for (const release of await this.deps.store.stuckReleases(new Date(now.getTime() - STALE_MS))) {
      await queueRelease(this.deps, release.accountId, release.id);
    }
    const targets = await this.deps.store.stalled(now, new Date(now.getTime() - STALE_MS));
    const unique = new Map(targets.map((t) => [keyOf(t), t]));
    for (const target of unique.values()) {
      // One broken run must not stop the others.
      await this.drive(target).catch((err: Error) => this.deps.log?.(`sweep failed: ${err.name}`));
    }
  }

  /** Redis may have lost the jobs; Postgres has the timers. */
  async rebuildTimers(): Promise<void> {
    for (const timer of await this.deps.store.pendingTimers()) {
      await this.deps.scheduler.timer(timer, timer.firesAt);
    }
  }
}

const targetOf = (run: Run): Target =>
  run.conversationId === null
    ? { accountId: run.accountId, runId: run.id }
    : { accountId: run.accountId, conversationId: run.conversationId };
