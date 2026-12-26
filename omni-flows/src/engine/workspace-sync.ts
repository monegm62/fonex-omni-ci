/**
 * omni-core sends nothing for a workspace until it is told a flow is active there
 * (`PUT /flows/workspace`). The state is read when the call is made, so a repeat sends the latest.
 */
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { CoreError } from './ports.js';

/** omni-core takes no longer a Handover Timeout than a day. */
const MAX_HANDOVER_SEC = 86_400;
const CHANGING = /^\/v1\/(settings|flows\/:id(\/publish|\/activation|\/triggers)?)$/;

export const needsSync = (method: string, route: string) => method !== 'GET' && CHANGING.test(route);

export type SendWorkspace = (
  accountId: number,
  active: boolean,
  handoverTimeoutSec: number,
  outOfHoursFlowTypes: string[],
) => Promise<unknown>;

export function createWorkspaceSync(db: Kysely<Database>, send: SendWorkspace, log: (line: string) => void = () => {}) {
  const dirty = new Set<number>();
  let running: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | undefined;

  /** One process at a time for a workspace: an older state must not land after a newer one. */
  const sendOne = (accountId: number) =>
    db.transaction().execute(async (trx) => {
      const name = `omni_flows.workspace:${accountId}`;
      await sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`.execute(trx);
      await readAndSend(trx, accountId);
    });

  async function readAndSend(db: Kysely<Database>, accountId: number) {
    const live = await db
      .selectFrom('omni_flows.flows')
      .select('id')
      .where('account_id', '=', accountId)
      .where('active', '=', true)
      .where('live_version_id', 'is not', null)
      .limit(1)
      .executeTakeFirst();
    const settings = await db
      .selectFrom('omni_flows.automation_settings')
      .select('handover_timeout_sec')
      .where('account_id', '=', accountId)
      .executeTakeFirst();
    // omni-core keeps its stock out-of-hours text back where one of these flows answers.
    const outOfHours = await db
      .selectFrom('omni_flows.flow_triggers as t')
      .innerJoin('omni_flows.flows as f', (join) =>
        join.onRef('f.id', '=', 't.flow_id').onRef('f.account_id', '=', 't.account_id'),
      )
      .select('f.type')
      .distinct()
      .where('t.account_id', '=', accountId)
      .where('t.trigger_key', '=', 'SYSTEM_EVENT')
      .where('t.trigger_value', '=', 'out_of_working_hours')
      .where('f.active', '=', true)
      .where('f.live_version_id', 'is not', null)
      .execute();
    await send(
      accountId,
      live !== undefined,
      Math.min(settings?.handover_timeout_sec ?? 0, MAX_HANDOVER_SEC),
      outOfHours.map((row) => row.type),
    );
  }

  async function drain() {
    for (const accountId of [...dirty]) {
      // Taken out first: a change during the call puts it back.
      dirty.delete(accountId);
      try {
        await sendOne(accountId);
      } catch (err) {
        // A refusal would be refused again; the start-up call repairs it once the cause is gone.
        if (!(err instanceof CoreError) || err.retriable) dirty.add(accountId);
        log(`workspace ${accountId} not told to omni-core: ${(err as Error).name}`);
      }
    }
  }

  /**
   * One drain at a time, so an older state never lands after a newer one, and at most one more
   * waiting: it takes everything that is dirty by then.
   */
  function flush(): Promise<void> {
    waiting ??= running.then(() => {
      waiting = undefined;
      running = drain();
      return running;
    });
    return waiting;
  }

  return {
    flush,
    changed(accountId: number) {
      dirty.add(accountId);
      return flush();
    },
    /** At start-up: repairs whatever was missed, deletions included (their categories remain). */
    async all() {
      const { rows } = await sql<{ account_id: string }>`
        (select account_id from omni_flows.flows)
        union (select account_id from omni_flows.categories)
        union (select account_id from omni_flows.automation_settings)
      `.execute(db);
      for (const row of rows) dirty.add(Number(row.account_id));
      await flush();
    },
  };
}
