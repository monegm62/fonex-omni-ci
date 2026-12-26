import { CompiledQuery, sql, type Kysely, type Selectable } from 'kysely';
import pg from 'pg';
import { KyselyAutomationSettingsRepository } from '../db/repositories.js';
import type { Database, FlowRunsTable } from '../db/schema.js';
import { MAX_TABLE_ROWS } from './scope.js';
import type { Along, InboxEntry, Release, Settings, StartLimit, Store, Target, TimerRecord } from './store.js';
import type { FlowVersion, Run, StepLog, TriggerCandidate, TriggerKey } from './types.js';

/** A workspace with no saved settings (design: Intent Threshold 40). */
const DEFAULT_SETTINGS: Settings = { intentConfidenceThreshold: 40, languageDetection: false };
const SWEEP_LIMIT = 500;
const PURGE_BATCH = 5_000;
/** How exact a flow's "last run" is: its row must not be written by every message of a busy flow. */
const TOUCH_SECONDS = 10;

const date = (value: Date | string | null) => (value === null ? null : new Date(value));
const num = (value: string | number | null) => (value === null ? null : Number(value));

function toRun(row: Selectable<FlowRunsTable>): Run {
  return {
    id: row.id,
    accountId: Number(row.account_id),
    flowId: Number(row.flow_id),
    versionId: Number(row.flow_version_id),
    conversationId: num(row.conversation_id),
    contactId: num(row.contact_id),
    inboxId: num(row.inbox_id),
    triggerKey: row.trigger_key as TriggerKey,
    triggerValue: row.trigger_value,
    status: row.status,
    waitingStepId: row.waiting_step_id,
    context: row.context as Run['context'],
    state: row.state as Run['state'],
    parentRunId: row.parent_run_id,
    depth: row.depth,
    executedSteps: row.executed_steps,
    errorType: row.error_type,
    errorMessage: row.error_message,
    startedAt: new Date(row.started_at as string),
    finishedAt: date(row.finished_at),
    wakeAt: date(row.wake_at),
    expiresAt: date(row.expires_at),
    updatedAt: new Date(row.updated_at as string),
  };
}

/** The columns an activation changes. */
const changes = (run: Run) => ({
  conversation_id: run.conversationId,
  contact_id: run.contactId,
  inbox_id: run.inboxId,
  status: run.status,
  waiting_step_id: run.waitingStepId,
  context: JSON.stringify(run.context),
  state: JSON.stringify(run.state),
  executed_steps: run.executedSteps,
  error_type: run.errorType,
  error_message: run.errorMessage,
  finished_at: run.finishedAt,
  duration_ms: run.finishedAt
    ? Math.min(run.finishedAt.getTime() - run.startedAt.getTime(), 2_147_483_647)
    : null,
  wake_at: run.wakeAt,
  expires_at: run.expiresAt,
  updated_at: run.updatedAt,
});

type RunRow = Parameters<typeof toRun>[0];

/** `changes` as the assignments of an update, for the statements written by hand. */
const assignments = (run: Run) =>
  sql.join(Object.entries(changes(run)).map(([column, value]) => sql`${sql.ref(column)} = ${value}`));

/**
 * Every statement here that names a run, a message or a conversation compares the company as `account_id + 0`. It keeps
 * the company out of the choice of an index: PostgreSQL takes a company without statistics for a company with one run,
 * chose an index that starts with the company, and each message read all of its runs (tests/live-db.test.ts).
 */
const ACCOUNT = sql<number>`account_id + 0`;

/** A conversation's runs that have not ended, as rows of `r`. */
const activeOf = (accountId: number, conversationId: number) =>
  sql`r.conversation_id = ${conversationId} and r.account_id + 0 = ${accountId} and r.status in ('running', 'waiting')`;

/** The oldest message of a conversation that nobody has read, as JSON or null. */
const oldestUnread = (accountId: number, conversationId: number) => sql<InboxRow | null>`(
  select to_json(i) from omni_flows.flow_inbox i
  where i.account_id = ${accountId} and i.conversation_id = ${conversationId} and not i.done
  order by i.id limit 1)`;

const stepRows = (steps: StepLog[]) =>
  steps.map((s) => ({
    run_id: s.runId,
    account_id: s.accountId,
    ordinal: s.ordinal,
    step_id: s.stepId,
    step_type: s.stepType,
    block_name: s.blockName,
    event: s.event,
    step_status: s.status,
    input_excerpt: s.input,
    output_excerpt: s.output,
    duration_ms: s.durationMs,
  }));

interface TriggerRow {
  key: string;
  flow_id: string | number;
  type: TriggerCandidate['flowType'];
  trigger_value: string;
  priority: number;
  version_id: string | number;
  published_at: Date | string | null;
}
const toCandidate = (row: Omit<TriggerRow, 'key'>): TriggerCandidate => ({
  flowId: Number(row.flow_id),
  flowType: row.type,
  value: row.trigger_value,
  priority: row.priority,
  versionId: Number(row.version_id),
  publishedAt: new Date(row.published_at as string),
});

const TIMER_COLUMNS = ['id', 'account_id', 'conversation_id', 'run_id', 'identifier', 'fires_at'] as const;

const toTimer = (row: {
  id: string;
  account_id: string | number;
  conversation_id: string | number | null;
  run_id: string | null;
  identifier: string;
  fires_at: Date | string;
}): TimerRecord => ({
  id: Number(row.id),
  accountId: Number(row.account_id),
  conversationId: num(row.conversation_id),
  runId: row.run_id,
  identifier: row.identifier,
  firesAt: new Date(row.fires_at),
});

const toVersion = (row: {
  id: string;
  flow_id: string;
  type: FlowVersion['flowType'];
  graph: unknown;
  configurations: unknown;
  configuration_schema: unknown;
  translations: unknown;
}): FlowVersion => ({
  id: Number(row.id),
  flowId: Number(row.flow_id),
  flowType: row.type,
  graph: row.graph as FlowVersion['graph'],
  configurations: (row.configurations ?? {}) as FlowVersion['configurations'],
  configurationSchema: (row.configuration_schema ?? []) as FlowVersion['configurationSchema'],
  translations: (row.translations ?? {}) as FlowVersion['translations'],
});

interface InboxRow {
  id: string | number;
  account_id: string | number;
  kind: InboxEntry['kind'];
  external_id: string;
  conversation_id: string | number | null;
  body: unknown;
  response: unknown;
  done: boolean;
}
const toInbox = (row: InboxRow): InboxEntry => ({
  id: Number(row.id),
  accountId: Number(row.account_id),
  kind: row.kind,
  externalId: row.external_id,
  conversationId: num(row.conversation_id),
  body: row.body as InboxEntry['body'],
  response: row.response as InboxEntry['response'],
  done: row.done,
});

const toRelease = (row: {
  id: string;
  account_id: string | number;
  conversation_id: string | number;
  run_id: string;
  message_id: string;
  reason: string;
}): Release => ({
  id: Number(row.id),
  accountId: Number(row.account_id),
  conversationId: Number(row.conversation_id),
  runId: row.run_id,
  messageId: row.message_id,
  reason: row.reason as Release['reason'],
});

/** Graphs can be large: the cache starts over when it is full. */
const MAX_CACHED_VERSIONS = 100;

export class KyselyStore implements Store {
  /**
   * `published`: versions already read. A published version is never changed, its flow's type cannot
   * be, and a flow with waiting runs cannot be deleted; so a version is read and parsed once.
   */
  constructor(
    private readonly db: Kysely<Database>,
    private readonly published = new Map<string, FlowVersion>(),
  ) {}

  exclusive<T>(key: string, work: (tx: Store) => Promise<T>): Promise<T> {
    return this.db.connection().execute(async (connection) => {
      // `begin` and the lock in one trip. What follows sees everything the last holder wrote.
      const name = pg.escapeLiteral(`omni_flows.engine:${key}`);
      try {
        await connection.executeQuery(
          CompiledQuery.raw(`begin; select pg_advisory_xact_lock(hashtextextended(${name}, 0))`),
        );
        const done = await work(new KyselyStore(connection, this.published));
        await connection.executeQuery(CompiledQuery.raw('commit'));
        return done;
      } catch (err) {
        await connection.executeQuery(CompiledQuery.raw('rollback')).catch(() => {});
        throw err;
      }
    });
  }

  async arrival(accountId: number, conversationId: number, now: Date) {
    const { rows } = await sql<{ settings: unknown[] | null; triggers: TriggerRow[] | null; busy: boolean }>`
      select
        (select json_build_array(s.intent_confidence_threshold, s.language_detection)
          from omni_flows.automation_settings s where s.account_id = ${accountId}) as settings,
        (select json_agg(json_build_object('key', t.trigger_key, 'flow_id', t.flow_id, 'type', f.type,
            'trigger_value', t.trigger_value, 'priority', t.priority, 'version_id', v.id, 'published_at', v.published_at))
          from omni_flows.flow_triggers t
          join omni_flows.flows f on f.id = t.flow_id and f.account_id = t.account_id
          join omni_flows.flow_versions v on v.id = f.live_version_id and v.account_id = f.account_id
          where t.account_id = ${accountId} and t.trigger_key in ('INTENT', 'NEW_MESSAGE') and f.active) as triggers,
        exists (select 1 from omni_flows.flow_runs r where ${activeOf(accountId, conversationId)}
          and not (r.status = 'waiting' and coalesce(r.expires_at <= ${now}, false))) as busy
    `.execute(this.db);
    const { settings, triggers, busy } = rows[0]!;
    const of = (key: string) => (triggers ?? []).filter((t) => t.key === key).map(toCandidate);
    const [threshold, detection] = (settings ?? []) as [number?, boolean?];
    return {
      settings: settings
        ? { intentConfidenceThreshold: threshold!, languageDetection: detection! }
        : DEFAULT_SETTINGS,
      intents: of('INTENT'),
      newMessage: of('NEW_MESSAGE'),
      busy,
    };
  }

  async receive(entry: Parameters<Store['receive']>[0]) {
    const { accountId, conversationId } = entry;
    // The new row is not in the snapshot the other two read.
    const { rows } = await sql<{ id: string | null; runs: RunRow[] | null; oldest: InboxRow | null }>`
      with added as (
        insert into omni_flows.flow_inbox (account_id, kind, external_id, conversation_id, body)
        values (${accountId}, ${entry.kind}, ${entry.externalId}, ${conversationId}, ${JSON.stringify(entry.body)}::jsonb)
        on conflict (account_id, kind, external_id) do nothing returning id)
      select (select id from added) as id,
        (select json_agg(r order by r.started_at, r.depth, r.id) from omni_flows.flow_runs r
          where ${activeOf(accountId, conversationId)}) as runs,
        ${oldestUnread(accountId, conversationId)} as oldest
    `.execute(this.db);
    const { id, runs, oldest } = rows[0]!;
    const added: InboxEntry & { duplicate: boolean } =
      id === null
        ? await this.addInbox(entry)
        : { ...entry, id: Number(id), response: null, done: false, duplicate: false };
    return { entry: added, active: (runs ?? []).map(toRun), oldest: oldest ? toInbox(oldest) : added };
  }

  async take(accountId: number, conversationId: number, fence: number | null, now: Date) {
    const { rows } = await sql<{
      fence: string; runs: RunRow[] | null; counted: string | null; next: InboxRow | null;
    }>`
      with turn as materialized (select coalesce(${fence}::bigint, nextval('omni_flows.run_fence')) as fence),
      due as (
        select r.id from omni_flows.flow_runs r
        where ${activeOf(accountId, conversationId)} and r.status <> 'waiting' and (r.wake_at is null or r.wake_at <= ${now})
        order by r.started_at, r.depth, r.id limit 1),
      taken as (
        update omni_flows.flow_runs r
        set fence = turn.fence,
          state = case when r.id = (select id from due)
            then r.state || jsonb_build_object('crashes', coalesce((r.state->>'crashes')::int, 0) + 1) else r.state end
        from turn where ${activeOf(accountId, conversationId)} and r.fence < turn.fence
        returning r.*)
      select turn.fence,
        (select json_agg(a order by a.started_at, a.depth, a.id) from (
          select * from taken union all
          -- Not one that changed while the update waited for it: this statement still sees it as it was.
          select r.* from omni_flows.flow_runs r
          where ${activeOf(accountId, conversationId)} and r.fence >= turn.fence and not exists (select 1 from taken t where t.id = r.id)) a) as runs,
        (select t.id from taken t join due on due.id = t.id) as counted,
        ${oldestUnread(accountId, conversationId)} as next
      from turn
    `.execute(this.db);
    const row = rows[0]!;
    return {
      fence: Number(row.fence),
      runs: (row.runs ?? []).map(toRun),
      next: row.next ? toInbox(row.next) : undefined,
      counted: row.counted ?? undefined,
    };
  }

  async resume(run: Run, inboxId: number, fence: number, now: Date): Promise<boolean> {
    const { rows } = await sql<{ id: string }>`
      with saved as (
        update omni_flows.flow_runs r set ${assignments(run)}, fence = ${fence}
        where r.id = ${run.id} and r.account_id + 0 = ${run.accountId} and r.fence <= ${fence} and r.status = 'waiting'
          and (r.expires_at is null or r.expires_at > ${now})
          and exists (select 1 from omni_flows.flow_inbox i
            where i.id = ${inboxId} and i.account_id + 0 = ${run.accountId} and not i.done)
        returning r.id),
      read as (
        update omni_flows.flow_inbox i set done = true
        where i.id = ${inboxId} and i.account_id + 0 = ${run.accountId} and exists (select 1 from saved))
      select id from saved
    `.execute(this.db);
    return rows.length > 0;
  }

  async hasWork(accountId: number, conversationId: number, now: Date): Promise<boolean> {
    // Behind a sleeping run messages wait for its wake job.
    const { rows } = await sql<{ work: boolean }>`
      select exists (select 1 from omni_flows.flow_runs r where ${activeOf(accountId, conversationId)}
          and r.status <> 'waiting' and (r.wake_at is null or r.wake_at <= ${now}))
        or (exists (select 1 from omni_flows.flow_inbox i
            where i.account_id = ${accountId} and i.conversation_id = ${conversationId} and not i.done)
          and not exists (select 1 from omni_flows.flow_runs r
            where ${activeOf(accountId, conversationId)} and r.status <> 'waiting')) as work
    `.execute(this.db);
    return rows[0]!.work;
  }

  async addRelease(release: Omit<Release, 'id'>) {
    const inserted = await this.db
      .insertInto('omni_flows.flow_releases')
      .values({
        account_id: release.accountId,
        conversation_id: release.conversationId,
        run_id: release.runId,
        message_id: release.messageId,
        reason: release.reason,
      })
      .onConflict((oc) => oc.columns(['account_id', 'run_id', 'message_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    return inserted && Number(inserted.id);
  }

  async pendingRelease(accountId: number, id: number) {
    const row = await this.db
      .selectFrom('omni_flows.flow_releases')
      .selectAll()
      .where('account_id', '=', accountId)
      .where('id', '=', String(id))
      .where('done_at', 'is', null)
      .executeTakeFirst();
    return row && toRelease(row);
  }

  async stuckReleases(createdBefore: Date) {
    const rows = await this.db
      .selectFrom('omni_flows.flow_releases')
      .selectAll()
      .where('done_at', 'is', null)
      .where('created_at', '<', createdBefore)
      .orderBy('created_at')
      .limit(SWEEP_LIMIT)
      .execute();
    return rows.map(toRelease);
  }

  async releaseDone(accountId: number, id: number): Promise<void> {
    await this.db
      .updateTable('omni_flows.flow_releases')
      .set({ done_at: new Date() })
      .where('account_id', '=', accountId)
      .where('id', '=', String(id))
      .execute();
  }

  async purge(before: Date): Promise<void> {
    // In batches: the first purge of a busy service must not hold one huge transaction.
    for (let gone = PURGE_BATCH; gone === PURGE_BATCH; ) {
      // Steps go with their run. A live run that still waits or runs is kept however old, and so is
      // one whose timer is still to come: the flow it starts reads this run's params and contact.
      const deleted = await sql`
        delete from omni_flows.flow_runs where id in (
          select id from omni_flows.flow_runs
          where started_at < ${before} and (mode <> 'live' or (status not in ('running', 'waiting')
            and not exists (select 1 from omni_flows.flow_timers t
              where t.account_id = flow_runs.account_id and t.run_id = flow_runs.id and t.status = 'pending')))
          limit ${PURGE_BATCH})
      `.execute(this.db);
      gone = Number(deleted.numAffectedRows ?? 0);
    }
    await this.db
      .deleteFrom('omni_flows.flow_timers')
      // Also a debug session's, which nothing fires once the session is over.
      .where((eb) => eb.or([eb('status', '!=', 'pending'), eb('conversation_id', '<', 0)]))
      .where('fires_at', '<', before)
      .execute();
    await this.db.deleteFrom('omni_flows.flow_inbox').where('created_at', '<', before).execute();
    await this.db
      .deleteFrom('omni_flows.flow_releases')
      .where('created_at', '<', before)
      .where('done_at', 'is not', null)
      .execute();
  }

  async addInbox(entry: Parameters<Store['addInbox']>[0]) {
    const inserted = await this.db
      .insertInto('omni_flows.flow_inbox')
      .values({
        account_id: entry.accountId,
        kind: entry.kind,
        external_id: entry.externalId,
        conversation_id: entry.conversationId,
        body: JSON.stringify(entry.body),
        response: null,
      })
      .onConflict((oc) => oc.columns(['account_id', 'kind', 'external_id']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (inserted) {
      return { ...entry, id: Number(inserted.id), response: null, done: false, duplicate: false };
    }
    const row = await this.db
      .selectFrom('omni_flows.flow_inbox')
      .selectAll()
      .where('account_id', '=', entry.accountId)
      .where('kind', '=', entry.kind)
      .where('external_id', '=', entry.externalId)
      .executeTakeFirstOrThrow();
    return { ...toInbox(row), duplicate: true };
  }

  async answerInbox(accountId: number, id: number, response: InboxEntry['response'], done: boolean) {
    await this.db
      .updateTable('omni_flows.flow_inbox')
      .set({ ...(response ? { response: JSON.stringify(response) } : {}), done })
      .where(ACCOUNT, '=', accountId)
      .where('id', '=', String(id))
      .execute();
  }

  async nextInbox(accountId: number, conversationId: number) {
    const row = await this.db
      .selectFrom('omni_flows.flow_inbox')
      .selectAll()
      .where('account_id', '=', accountId)
      .where('conversation_id', '=', conversationId)
      .where('done', '=', false)
      .orderBy('id')
      .limit(1)
      .executeTakeFirst();
    return row ? toInbox(row) : undefined;
  }

  async createRun(run: Run, limit?: StartLimit): Promise<boolean> {
    const values = {
      ...changes(run),
      id: run.id,
      account_id: run.accountId,
      flow_id: run.flowId,
      // Null for a draft under Debug or Test.
      flow_version_id: run.versionId || null,
      mode: run.mode ?? 'live',
      trigger_key: run.triggerKey,
      trigger_value: run.triggerValue,
      parent_run_id: run.parentRunId,
      depth: run.depth,
      started_at: run.startedAt,
    };
    const allowed = limit
      ? sql`(${this.starts(run.accountId, run.conversationId, limit.since, run.flowId, limit.origin)}) < ${limit.max}`
      : sql`true`;
    const { rows } = await sql<{ id: string }>`
      insert into omni_flows.flow_runs (${sql.join(Object.keys(values).map((column) => sql.ref(column)))})
      select ${sql.join(Object.values(values))} where ${allowed}
      on conflict (id) do nothing returning id
    `.execute(this.db);
    return rows.length > 0;
  }

  async getRun(accountId: number, id: string) {
    const row = await this.db
      .selectFrom('omni_flows.flow_runs')
      .selectAll()
      .where(ACCOUNT, '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toRun(row) : undefined;
  }

  async activeRuns(accountId: number, conversationId: number) {
    const rows = await this.db
      .selectFrom('omni_flows.flow_runs')
      .selectAll()
      .where(ACCOUNT, '=', accountId)
      .where('conversation_id', '=', conversationId)
      .where('status', 'in', ['running', 'waiting'])
      .orderBy('started_at')
      .orderBy('depth')
      .execute();
    return rows.map(toRun);
  }

  /**
   * Runs of the conversation started since then. Without one: the flow's runs that have none and
   * are of that origin (spawned by a run, or started by a webhook).
   */
  private starts(
    accountId: number, conversationId: number | null, since: Date, flowId: number, origin?: 'spawned' | 'webhook',
  ) {
    const spawned = sql`c.parent_run_id is not null`;
    const webhook = sql`c.parent_run_id is null and c.trigger_key = 'WEBHOOK'`;
    const which =
      conversationId !== null
        ? sql`c.conversation_id = ${conversationId} and c.account_id + 0 = ${accountId}`
        : sql`c.account_id = ${accountId} and c.flow_id = ${flowId} and c.conversation_id is null
            and ${origin === 'spawned' ? spawned : webhook}`;
    return sql`select count(*) from omni_flows.flow_runs c where c.started_at > ${since} and ${which}`;
  }

  async nextFence(): Promise<number> {
    const { rows } = await sql<{ fence: string }>`select nextval('omni_flows.run_fence') as fence`.execute(this.db);
    return Number(rows[0].fence);
  }

  async claim(accountId: number, which: number | string[], fence: number): Promise<void> {
    if (Array.isArray(which) && which.length === 0) return;
    const update = this.db
      .updateTable('omni_flows.flow_runs')
      .set({ fence })
      .where(ACCOUNT, '=', accountId)
      .where('fence', '<', fence);
    await (Array.isArray(which)
      ? update.where('id', 'in', which)
      : update.where('conversation_id', '=', which).where('status', 'in', ['running', 'waiting'])
    ).execute();
  }

  async saveRun(run: Run, fence: number, { steps = [], touch = false }: Along = {}): Promise<boolean> {
    const logged = sql`, logged as (
      insert into omni_flows.flow_run_steps (run_id, account_id, ordinal, step_id, step_type, block_name, event,
        step_status, input_excerpt, output_excerpt, duration_ms)
      select s.* from jsonb_to_recordset(${JSON.stringify(stepRows(steps))}::jsonb) as s(run_id uuid, account_id bigint,
        ordinal integer, step_id text, step_type text, block_name text, event text, step_status text,
        input_excerpt jsonb, output_excerpt jsonb, duration_ms integer)
      where exists (select 1 from saved))`;
    const touched = sql`, touched as (
      update omni_flows.flows f set last_run_at = ${run.updatedAt}
      where f.account_id = ${run.accountId} and f.id = ${run.flowId} and exists (select 1 from saved)
        and (f.last_run_at is null or f.last_run_at < ${run.updatedAt}::timestamptz - make_interval(secs => ${TOUCH_SECONDS})))`;
    const { rows } = await sql<{ id: string }>`
      with saved as (
        update omni_flows.flow_runs r set ${assignments(run)}, fence = ${fence}
        where r.id = ${run.id} and r.account_id + 0 = ${run.accountId} and r.fence <= ${fence}
        returning r.id)${steps.length ? logged : sql``}${touch ? touched : sql``}
      select id from saved
    `.execute(this.db);
    return rows.length > 0;
  }

  async conversationRuns(accountId: number, conversationId: number) {
    const rows = await this.db
      .selectFrom('omni_flows.flow_runs as r')
      .innerJoin('omni_flows.flows as f', (join) =>
        join.onRef('f.id', '=', 'r.flow_id').onRef('f.account_id', '=', 'r.account_id'),
      )
      .select([
        'r.id', 'r.flow_id', 'f.name as flow_name', 'r.status', 'r.started_at', 'r.finished_at',
        'r.executed_steps', 'r.error_type',
      ])
      .where(sql<number>`r.account_id + 0`, '=', accountId)
      .where('r.conversation_id', '=', conversationId)
      .orderBy('r.started_at', 'desc')
      .limit(50)
      .execute();
    return rows.map((row) => ({
      ...row,
      flow_id: Number(row.flow_id),
      started_at: new Date(row.started_at as string),
      finished_at: date(row.finished_at),
    }));
  }

  private versions(accountId: number) {
    return this.db
      .selectFrom('omni_flows.flow_versions as v')
      .innerJoin('omni_flows.flows as f', (join) =>
        join.onRef('f.id', '=', 'v.flow_id').onRef('f.account_id', '=', 'v.account_id'),
      )
      .select([
        'v.id', 'v.flow_id', 'f.type', 'v.graph', 'v.configurations', 'v.configuration_schema',
        'v.translations',
      ])
      .where('v.account_id', '=', accountId);
  }

  async version(accountId: number, versionId: number) {
    const key = `${accountId}:${versionId}`;
    const known = this.published.get(key);
    if (known) return known;
    const row = await this.versions(accountId).where('v.id', '=', String(versionId)).executeTakeFirst();
    if (!row) return undefined;
    if (this.published.size >= MAX_CACHED_VERSIONS) this.published.clear();
    const version = toVersion(row);
    this.published.set(key, version);
    return version;
  }

  async liveVersion(accountId: number, flowId: number) {
    const row = await this.versions(accountId)
      .where('f.id', '=', String(flowId))
      .whereRef('v.id', '=', 'f.live_version_id')
      .executeTakeFirst();
    return row && toVersion(row);
  }

  async triggers(accountId: number, key: TriggerKey) {
    const rows = await this.db
      .selectFrom('omni_flows.flow_triggers as t')
      .innerJoin('omni_flows.flows as f', (join) =>
        join.onRef('f.id', '=', 't.flow_id').onRef('f.account_id', '=', 't.account_id'),
      )
      .innerJoin('omni_flows.flow_versions as v', (join) =>
        join.onRef('v.id', '=', 'f.live_version_id').onRef('v.account_id', '=', 'f.account_id'),
      )
      .select(['t.flow_id', 'f.type', 't.trigger_value', 't.priority', 'v.id as version_id', 'v.published_at'])
      .where('t.account_id', '=', accountId)
      .where('t.trigger_key', '=', key)
      .where('f.active', '=', true)
      .execute();
    return rows.map(toCandidate);
  }

  async tableRows(accountId: number, flowId: number, keys: string[], now: Date) {
    const tables: Record<string, unknown[]> = Object.fromEntries(keys.map((k) => [k, []]));
    if (keys.length === 0) return tables;
    const numbered = this.db
      .selectFrom('omni_flows.flow_table_rows')
      .select(['table_key', 'data'])
      // Numbered within its table: the limit is each table's own.
      .select(sql<number>`row_number() over (partition by table_key order by position, id)`.as('n'))
      .where('account_id', '=', accountId)
      .where('flow_id', '=', String(flowId))
      .where('table_key', 'in', keys)
      .where('active', '=', true)
      .where((eb) => eb.or([eb('starts_at', 'is', null), eb('starts_at', '<=', now)]))
      .where((eb) => eb.or([eb('ends_at', 'is', null), eb('ends_at', '>', now)]));
    const rows = await this.db
      .selectFrom(numbered.as('t'))
      .select(['table_key', 'data'])
      .where('n', '<=', MAX_TABLE_ROWS + 1)
      .orderBy('table_key')
      .orderBy('n')
      .execute();
    for (const row of rows) tables[row.table_key].push(row.data);
    return tables;
  }

  async settings(accountId: number): Promise<Settings> {
    const saved = await new KyselyAutomationSettingsRepository(this.db).getByAccount(accountId);
    return saved ?? DEFAULT_SETTINGS;
  }

  async setTimer(timer: Omit<TimerRecord, 'id'>): Promise<TimerRecord> {
    await this.cancelTimer(timer.accountId, timer.conversationId, timer.runId!, timer.identifier);
    const row = await this.db
      .insertInto('omni_flows.flow_timers')
      .values({
        account_id: timer.accountId,
        conversation_id: timer.conversationId,
        run_id: timer.runId,
        identifier: timer.identifier,
        event_name: 'REMINDER_EXPIRATION',
        fires_at: timer.firesAt,
        bullmq_job_id: null,
      })
      .returning(TIMER_COLUMNS)
      .executeTakeFirstOrThrow();
    return toTimer(row);
  }

  async cancelTimer(accountId: number, conversationId: number | null, runId: string, identifier: string) {
    const pending = this.db
      .updateTable('omni_flows.flow_timers')
      .set({ status: 'cancelled' })
      .where('account_id', '=', accountId)
      .where('identifier', '=', identifier)
      .where('status', '=', 'pending');
    // Without a conversation a timer's name belongs to its run.
    await (conversationId === null
      ? pending.where('run_id', '=', runId)
      : pending.where('conversation_id', '=', conversationId)
    ).execute();
  }

  async fireTimer(accountId: number, id: number, now: Date) {
    const row = await this.db
      .updateTable('omni_flows.flow_timers')
      .set({ status: 'fired' })
      .where('account_id', '=', accountId)
      .where('id', '=', String(id))
      .where('status', '=', 'pending')
      .where('fires_at', '<=', now)
      .returning(TIMER_COLUMNS)
      .executeTakeFirst();
    return row && toTimer(row);
  }

  async pendingTimers(dueBy?: Date) {
    let query = this.db
      .selectFrom('omni_flows.flow_timers')
      .select(TIMER_COLUMNS)
      .where('status', '=', 'pending')
      // Below zero: a debug session's, fired by the session itself.
      .where((eb) => eb.or([eb('conversation_id', 'is', null), eb('conversation_id', '>', 0)]))
      .orderBy('fires_at');
    if (dueBy) query = query.where('fires_at', '<=', dueBy).limit(SWEEP_LIMIT);
    const rows = await query.execute();
    return rows.map(toTimer);
  }

  async stalled(now: Date, staleBefore: Date): Promise<Target[]> {
    const { rows } = await sql<{ account_id: string; conversation_id: string | null; run_id: string | null }>`
      (select account_id, conversation_id, id as run_id from omni_flows.flow_runs
        where mode = 'live' and status = 'running' and (wake_at <= ${now} or (wake_at is null and updated_at < ${staleBefore}))
        limit ${SWEEP_LIMIT})
      union all
      (select account_id, conversation_id, id from omni_flows.flow_runs
        where mode = 'live' and status = 'waiting' and expires_at <= ${now} limit ${SWEEP_LIMIT})
      union all
      (select p.account_id, p.conversation_id, p.id from omni_flows.flow_runs p
        join omni_flows.flow_runs c
          on c.account_id = p.account_id and c.id = (p.state->'wait'->>'childId')::uuid
        where p.mode = 'live' and p.status = 'waiting' and p.expires_at is null and c.status not in ('running', 'waiting') limit ${SWEEP_LIMIT})
      union all
      (select account_id, conversation_id, null from omni_flows.flow_inbox
        where not done and conversation_id > 0 and created_at < ${staleBefore}
        limit ${SWEEP_LIMIT})
    `.execute(this.db);
    return rows.map((row) =>
      row.conversation_id === null
        ? { accountId: Number(row.account_id), runId: row.run_id! }
        : { accountId: Number(row.account_id), conversationId: Number(row.conversation_id) },
    );
  }
}
