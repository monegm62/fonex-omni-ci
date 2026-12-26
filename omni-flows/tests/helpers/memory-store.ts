/** The engine's Store in memory, copying on the way in and out as a database would. */
import { MAX_TABLE_ROWS } from '../../src/engine/scope.js';
import type { Along, DispatchResponse, InboxEntry, Release, RunSummary, Settings, StartLimit, Store, Target, TimerRecord } from '../../src/engine/store.js';
import type { FlowVersion, Run, StepLog, TriggerCandidate, TriggerKey } from '../../src/engine/types.js';

export interface FlowSeed {
  id: number;
  accountId?: number;
  type?: FlowVersion['flowType'];
  graph: unknown;
  configurations?: Record<string, unknown>;
  configuration_schema?: FlowVersion['configurationSchema'];
  translations?: FlowVersion['translations'];
  triggers?: Array<{ key: TriggerKey; value?: string; priority?: number }>;
  active?: boolean;
}

export interface TableRow {
  data: unknown;
  active?: boolean;
  starts_at?: string;
  ends_at?: string;
}

interface State {
  inbox: Array<InboxEntry & { createdAt?: Date }>;
  runs: Map<string, { run: Run; fence: number }>;
  timers: Array<TimerRecord & { status: string }>;
  steps: StepLog[];
  releases: Array<Release & { createdAt: Date; doneAt: Date | null }>;
}

export class MemoryStore implements Store {
  state: State = { inbox: [], runs: new Map(), timers: [], steps: [], releases: [] };
  /** The database clock; the world sets it. */
  clock: () => Date = () => new Date();
  flows: FlowSeed[] = [];
  tables: Record<string, Record<string, TableRow[]>> = {};
  saved: Settings = { intentConfidenceThreshold: 40, languageDetection: false };
  private fence = 0;
  private readonly queues = new Map<string, Promise<unknown>>();

  exclusive<T>(key: string, work: (tx: Store) => Promise<T>): Promise<T> {
    const turn = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      const before = structuredClone(this.state);
      try {
        return await work(this);
      } catch (err) {
        this.state = before;
        throw err;
      }
    });
    this.queues.set(key, turn.catch(() => {}));
    return turn;
  }

  async addRelease(release: Omit<Release, 'id'>) {
    const same = this.state.releases.some(
      (r) => r.accountId === release.accountId && r.runId === release.runId && r.messageId === release.messageId,
    );
    if (same) return undefined;
    const id = this.state.releases.length + 1;
    this.state.releases.push({ ...release, id, createdAt: this.clock(), doneAt: null });
    return id;
  }

  async pendingRelease(accountId: number, id: number) {
    const found = this.state.releases.find((r) => r.accountId === accountId && r.id === id && !r.doneAt);
    return found && structuredClone(found);
  }

  async stuckReleases(createdBefore: Date) {
    return this.state.releases.filter((r) => !r.doneAt && r.createdAt < createdBefore).map((r) => ({ ...r }));
  }

  async releaseDone(accountId: number, id: number) {
    for (const r of this.state.releases) if (r.accountId === accountId && r.id === id) r.doneAt = this.clock();
  }

  async purge(before: Date) {
    for (const [id, { run }] of this.state.runs) {
      const active =
        run.status === 'running' || run.status === 'waiting' ||
        this.state.timers.some((t) => t.runId === id && t.status === 'pending');
      if (run.startedAt < before && (run.mode !== undefined && run.mode !== 'live' ? true : !active)) {
        this.state.runs.delete(id);
        this.state.steps = this.state.steps.filter((s) => s.runId !== id);
      }
    }
    this.state.releases = this.state.releases.filter((r) => !r.doneAt || r.createdAt >= before);
    this.state.inbox = this.state.inbox.filter((e) => e.createdAt! >= before);
  }

  async addInbox(entry: Parameters<Store['addInbox']>[0]) {
    const found = this.state.inbox.find(
      (e) => e.accountId === entry.accountId && e.kind === entry.kind && e.externalId === entry.externalId,
    );
    if (found) return { ...structuredClone(found), duplicate: true };
    const id = (this.state.inbox.at(-1)?.id ?? 0) + 1;
    const added = { ...structuredClone(entry), id, response: null, done: false, createdAt: this.clock() };
    this.state.inbox.push(added);
    return { ...structuredClone(added), duplicate: false };
  }

  async answerInbox(accountId: number, id: number, response: DispatchResponse | null, done: boolean) {
    const entry = this.state.inbox.find((e) => e.id === id && e.accountId === accountId);
    if (!entry) return;
    if (response) entry.response = response;
    entry.done = done;
  }

  async nextInbox(accountId: number, conversationId: number) {
    return structuredClone(
      this.state.inbox.find((e) => e.accountId === accountId && e.conversationId === conversationId && !e.done),
    );
  }

  // The combined methods are made of the single ones, so that a test can stop or watch each of these.

  async arrival(accountId: number, conversationId: number, now: Date) {
    const [settings, intents, newMessage, active] = await Promise.all([
      this.settings(), this.triggers(accountId, 'INTENT'), this.triggers(accountId, 'NEW_MESSAGE'),
      this.activeRuns(accountId, conversationId),
    ]);
    const busy = active.some((r) => !(r.status === 'waiting' && r.expiresAt !== null && r.expiresAt <= now));
    return { settings, intents, newMessage, busy };
  }

  async receive(input: Parameters<Store['receive']>[0]) {
    const entry = await this.addInbox(input);
    const active = await this.activeRuns(input.accountId, input.conversationId);
    return { entry, active, oldest: (await this.nextInbox(input.accountId, input.conversationId)) ?? entry };
  }

  async take(accountId: number, conversationId: number, given: number | null, now: Date) {
    const fence = given ?? (await this.nextFence());
    const due = (await this.activeRuns(accountId, conversationId)).find(
      (r) => r.status === 'running' && (r.wakeAt === null || r.wakeAt <= now),
    );
    const found = due && this.state.runs.get(due.id);
    const counted = found && found.fence < fence ? due!.id : undefined;
    if (found && counted) found.run.state.crashes = (found.run.state.crashes ?? 0) + 1;
    await this.claim(accountId, conversationId, fence);
    const runs = await this.activeRuns(accountId, conversationId);
    return { fence, runs, counted, next: await this.nextInbox(accountId, conversationId) };
  }

  async resume(run: Run, inboxId: number, fence: number, now: Date) {
    const kept = this.state.runs.get(run.id)?.run;
    const waits = kept?.status === 'waiting' && (kept.expiresAt === null || kept.expiresAt > now);
    if (!waits || this.state.inbox.find((e) => e.id === inboxId)?.done !== false) return false;
    return this.exclusive(`resume:${run.id}`, async () => {
      if (!(await this.saveRun(run, fence))) return false;
      await this.answerInbox(run.accountId, inboxId, null, true);
      return true;
    });
  }

  async hasWork(accountId: number, conversationId: number, now: Date) {
    const runs = await this.activeRuns(accountId, conversationId);
    const running = runs.filter((r) => r.status === 'running');
    if (running.length) return running.some((r) => r.wakeAt === null || r.wakeAt <= now);
    return (await this.nextInbox(accountId, conversationId)) !== undefined;
  }

  async createRun(run: Run, limit?: StartLimit) {
    if (this.state.runs.has(run.id)) return false;
    if (limit && this.starts(run, limit) >= limit.max) return false;
    this.state.runs.set(run.id, { run: structuredClone(run), fence: 0 });
    return true;
  }

  async getRun(accountId: number, id: string) {
    const found = this.state.runs.get(id);
    return found?.run.accountId === accountId ? structuredClone(found.run) : undefined;
  }

  get runs(): Run[] {
    return [...this.state.runs.values()].map((r) => r.run);
  }

  async activeRuns(accountId: number, conversationId: number) {
    return structuredClone(
      this.runs
        .filter((r) => r.accountId === accountId && r.conversationId === conversationId)
        .filter((r) => r.status === 'running' || r.status === 'waiting')
        .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.depth - b.depth),
    );
  }

  private starts({ accountId, conversationId, flowId }: Run, { since, origin }: StartLimit) {
    return this.runs.filter(
      (r) =>
        r.accountId === accountId &&
        r.conversationId === conversationId &&
        (conversationId !== null ||
          (r.flowId === flowId &&
            (origin === 'spawned' ? r.parentRunId !== null : r.parentRunId === null && r.triggerKey === 'WEBHOOK'))) &&
        r.startedAt > since,
    ).length;
  }

  async nextFence() {
    return ++this.fence;
  }

  async claim(accountId: number, which: number | string[], fence: number) {
    for (const found of this.state.runs.values()) {
      const { run } = found;
      const wanted = Array.isArray(which)
        ? which.includes(run.id)
        : run.conversationId === which && (run.status === 'running' || run.status === 'waiting');
      if (wanted && run.accountId === accountId && found.fence < fence) found.fence = fence;
    }
  }

  async saveRun(run: Run, fence: number, { steps = [] }: Along = {}) {
    const found = this.state.runs.get(run.id);
    if (!found || found.run.accountId !== run.accountId || found.fence > fence) return false;
    this.state.runs.set(run.id, { run: structuredClone(run), fence });
    this.state.steps.push(...structuredClone(steps));
    return true;
  }

  async conversationRuns(accountId: number, conversationId: number): Promise<RunSummary[]> {
    return this.runs
      .filter((r) => r.accountId === accountId && r.conversationId === conversationId)
      .map((r) => ({
        id: r.id,
        flow_id: r.flowId,
        flow_name: `flow ${r.flowId}`,
        status: r.status,
        started_at: r.startedAt,
        finished_at: r.finishedAt,
        executed_steps: r.executedSteps,
        error_type: r.errorType,
      }))
      .reverse();
  }

  private toVersion(flow: FlowSeed): FlowVersion {
    return structuredClone({
      id: flow.id * 10,
      flowId: flow.id,
      flowType: flow.type ?? 'web_chat',
      graph: flow.graph as FlowVersion['graph'],
      configurations: flow.configurations ?? {},
      configurationSchema: flow.configuration_schema ?? [],
      translations: flow.translations ?? {},
    });
  }

  private of(accountId: number) {
    return this.flows.filter((f) => (f.accountId ?? 1) === accountId);
  }

  async version(accountId: number, versionId: number) {
    const flow = this.of(accountId).find((f) => f.id * 10 === versionId);
    return flow && this.toVersion(flow);
  }

  async liveVersion(accountId: number, flowId: number) {
    const flow = this.of(accountId).find((f) => f.id === flowId);
    return flow && this.toVersion(flow);
  }

  async triggers(accountId: number, key: TriggerKey): Promise<TriggerCandidate[]> {
    return this.of(accountId)
      .filter((f) => f.active !== false)
      .flatMap((f) =>
        (f.triggers ?? [])
          .filter((t) => t.key === key)
          .map((t) => ({
            flowId: f.id,
            flowType: f.type ?? 'web_chat',
            value: t.value ?? '',
            priority: t.priority ?? 0,
            versionId: f.id * 10,
            publishedAt: new Date(f.id * 1_000),
          })),
      );
  }

  async tableRows(_accountId: number, flowId: number, keys: string[], now: Date) {
    const rows = (key: string) =>
      (this.tables[flowId]?.[key] ?? [])
        .filter((r) => r.active !== false)
        .filter((r) => (!r.starts_at || new Date(r.starts_at) <= now) && (!r.ends_at || new Date(r.ends_at) > now))
        .slice(0, MAX_TABLE_ROWS + 1)
        .map((r) => r.data);
    return Object.fromEntries(keys.map((k) => [k, rows(k)]));
  }

  async settings() {
    return this.saved;
  }

  async setTimer(timer: Omit<TimerRecord, 'id'>) {
    await this.cancelTimer(timer.accountId, timer.conversationId, timer.runId!, timer.identifier);
    const added = { ...structuredClone(timer), id: this.state.timers.length + 1, status: 'pending' };
    this.state.timers.push(added);
    return added;
  }

  async cancelTimer(accountId: number, conversationId: number | null, runId: string, identifier: string) {
    for (const t of this.state.timers) {
      const same = conversationId === null ? t.runId === runId : t.conversationId === conversationId;
      if (t.accountId === accountId && t.identifier === identifier && same && t.status === 'pending') {
        t.status = 'cancelled';
      }
    }
  }

  async fireTimer(accountId: number, id: number, now: Date) {
    const timer = this.state.timers.find((t) => t.id === id && t.accountId === accountId);
    if (!timer || timer.status !== 'pending' || timer.firesAt > now) return undefined;
    timer.status = 'fired';
    return structuredClone(timer);
  }

  async pendingTimers(dueBy?: Date) {
    return structuredClone(
      this.state.timers.filter(
        (t) => t.status === 'pending' && (t.conversationId ?? 1) > 0 && (!dueBy || t.firesAt <= dueBy),
      ),
    );
  }

  async stalled(now: Date, staleBefore: Date): Promise<Target[]> {
    const terminal = (id: string) => !['running', 'waiting'].includes(this.state.runs.get(id)!.run.status);
    const runs = this.runs.filter((r) => (r.mode ?? 'live') === 'live').filter(
      (r) =>
        (r.status === 'running' && (r.wakeAt ? r.wakeAt <= now : r.updatedAt < staleBefore)) ||
        (r.status === 'waiting' && r.expiresAt !== null && r.expiresAt <= now) ||
        (r.status === 'waiting' && r.state.wait?.for === 'child' && terminal(r.state.wait.childId)),
    );
    const queued = this.state.inbox.filter((e) => !e.done && (e.conversationId ?? 0) > 0);
    return [
      ...runs.map((r) =>
        r.conversationId === null
          ? { accountId: r.accountId, runId: r.id }
          : { accountId: r.accountId, conversationId: r.conversationId },
      ),
      ...queued.map((e) => ({ accountId: e.accountId, conversationId: e.conversationId! })),
    ];
  }
}
