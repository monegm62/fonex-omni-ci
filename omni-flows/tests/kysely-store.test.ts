import { describe, expect, it } from 'vitest';
import { KyselyStore } from '../src/engine/kysely-store.js';
import type { Run } from '../src/engine/types.js';
import { createFakeDb, expectTenantScoped, type LoggedQuery } from './helpers/fake-db.js';

const at = new Date('2026-12-22T10:00:00Z');
const runRow = {
  id: 'r1', account_id: '5', flow_id: '2', flow_version_id: '3', conversation_id: '7', contact_id: null,
  inbox_id: '8', trigger_key: 'NEW_MESSAGE', trigger_value: '', status: 'waiting', waiting_step_id: 'ask',
  context: {}, state: {}, parent_run_id: null, depth: 0, executed_steps: 2, error_type: null,
  error_message: null, started_at: at, finished_at: null, wake_at: null, expires_at: at, updated_at: at,
};
const timerRow = { id: '4', account_id: '5', conversation_id: '7', run_id: 'r1', identifier: 't', fires_at: at };
const inboxRow = {
  id: '9', account_id: '5', kind: 'message', external_id: 'm1', conversation_id: '7', body: {}, response: null, done: false,
};
const versionRow = {
  id: '3', flow_id: '2', type: 'general', graph: {}, configurations: null, configuration_schema: null, translations: null,
};

const releaseRow = {
  id: '6', account_id: '5', conversation_id: '7', run_id: 'r1', message_id: '41', reason: 'failed',
};

const rows = (query: LoggedQuery) => {
  if (query.sql.includes('"flow_releases"')) return [releaseRow];
  // The hand-written ones answer in one row; the live tests read their real answers.
  if (query.sql.includes('to_json(i)') || query.sql.includes('as work') || query.sql.includes('as busy')) {
    return [{ settings: null, triggers: null, busy: false, work: false, id: '9', runs: [runRow], oldest: inboxRow, next: inboxRow, fence: '11', counted: null }];
  }
  if (query.sql.includes('"flow_table_rows"')) return [{ table_key: 'offers', data: { title: 'A' } }];
  if (query.sql.includes('"flow_triggers"')) {
    return [{ flow_id: '2', type: 'general', trigger_value: '', priority: 0, version_id: '3', published_at: at }];
  }
  if (query.sql.includes('"flow_versions"')) return [versionRow];
  if (query.sql.includes('"flow_timers"')) return [timerRow];
  if (query.sql.includes('"flow_inbox"')) return [inboxRow];
  if (query.sql.includes('"flow_runs"')) return [runRow];
  return [];
};

const store = (respond = rows) => {
  const { db, log } = createFakeDb(respond);
  return { store: new KyselyStore(db), log };
};

const run: Run = {
  id: 'r1', accountId: 5, flowId: 2, versionId: 3, conversationId: 7, contactId: null, inboxId: 8,
  triggerKey: 'NEW_MESSAGE', triggerValue: '', status: 'completed', waitingStepId: null,
  context: { context: {} as Run['context']['context'], params: {}, payload: null }, state: { cursor: null },
  parentRunId: null, depth: 0, executedSteps: 2, errorType: null, errorMessage: null,
  startedAt: at, finishedAt: new Date(at.getTime() + 1_500), wakeAt: null, expiresAt: null, updatedAt: at,
};

describe('the Postgres store', () => {
  it('keeps every statement inside the workspace', async () => {
    const { store: s, log } = store();
    await s.addInbox({ accountId: 5, kind: 'message', externalId: 'm1', conversationId: 7, body: {} });
    await s.answerInbox(5, 9, { status: 'not_handled' }, true);
    await s.nextInbox(5, 7);
    await s.createRun(run);
    await s.getRun(5, 'r1');
    await s.activeRuns(5, 7);
    await s.createRun(run, { since: at, max: 30 });
    await s.arrival(5, 7, at);
    await s.receive({ accountId: 5, kind: 'message', externalId: 'm1', conversationId: 7, body: {} });
    await s.take(5, 7, null, at);
    await s.resume(run, 9, 11, at);
    await s.hasWork(5, 7, at);
    await s.claim(5, ['r1'], 11);
    await s.claim(5, 7, 11);
    await s.saveRun(run, 11);
    await s.saveRun(run, 11, {
      touch: true,
      steps: [{ runId: 'r1', accountId: 5, ordinal: 1, stepId: 's', stepType: 'start', blockName: '', event: 'start', status: 'NEW' }],
    });
    await s.conversationRuns(5, 7);
    await s.version(5, 3);
    await s.liveVersion(5, 2);
    await s.triggers(5, 'NEW_MESSAGE');
    await s.tableRows(5, 2, ['offers'], at);
    await s.settings(5);
    await s.setTimer({ accountId: 5, conversationId: 7, runId: 'r1', identifier: 't', firesAt: at });
    await s.cancelTimer(5, null, 'r1', 't');
    await s.fireTimer(5, 4, at);
    await s.addRelease({ accountId: 5, conversationId: 7, runId: 'r1', messageId: '41', reason: 'failed' });
    await s.pendingRelease(5, 6);
    await s.releaseDone(5, 6);
    expectTenantScoped(log, 5);
  });

  it('reads a published version once, per workspace, inside transactions too', async () => {
    const { store: s, log } = store();
    await s.version(5, 3);
    await s.exclusive('5:c7', (tx) => tx.version(5, 3));
    const reads = () => log.filter((q) => q.sql.includes('"flow_versions"')).length;
    expect(reads()).toBe(1);
    await s.version(6, 3);
    expect(reads()).toBe(2);
  });

  it('reads rows as the engine knows them', async () => {
    const { store: s } = store();
    await expect(s.getRun(5, 'r1')).resolves.toMatchObject({
      accountId: 5, flowId: 2, versionId: 3, conversationId: 7, contactId: null, inboxId: 8, expiresAt: at,
    });
    await expect(s.version(5, 3)).resolves.toMatchObject({ id: 3, configurations: {}, configurationSchema: [] });
    await expect(s.triggers(5, 'NEW_MESSAGE')).resolves.toMatchObject([{ flowId: 2, versionId: 3, publishedAt: at }]);
    await expect(s.tableRows(5, 2, ['offers', 'none'], at)).resolves.toEqual({ offers: [{ title: 'A' }], none: [] });
    await expect(s.pendingTimers()).resolves.toMatchObject([{ id: 4, accountId: 5, firesAt: at }]);
  });

  it('keeps releases until answered and purges by age', async () => {
    const { store: s, log } = store();
    await expect(s.pendingRelease(5, 6)).resolves.toEqual({
      id: 6, accountId: 5, conversationId: 7, runId: 'r1', messageId: '41', reason: 'failed',
    });
    await expect(s.stuckReleases(at)).resolves.toHaveLength(1);
    await s.purge(at);
    const purges = log.filter((q) => q.sql.trim().startsWith('delete'));
    expect(purges.map((q) => /flow_\w+/.exec(q.sql.replace(/"/g, ''))![0])).toEqual([
      'flow_runs', 'flow_timers', 'flow_inbox', 'flow_releases',
    ]);
    // A live run that still waits is kept however old it is.
    expect(purges[0]!.sql).toContain("mode <> 'live' or (status not in ('running', 'waiting')");
    // A finished run whose timer is still to come gives that timer its params and contact.
    expect(purges[0]!.sql).toContain('not exists');
    expect(purges[0]!.sql).toContain("t.status = 'pending'");
    expect(purges[1]!.sql).toContain('"status" != ');
    expect(purges[3]!.sql).toContain('"done_at" is not null');
  });

  it('answers what it kept for a message it has seen', async () => {
    const { store: s } = store((q) => (q.sql.startsWith('insert') ? [] : [inboxRow]));
    await expect(
      s.addInbox({ accountId: 5, kind: 'message', externalId: 'm1', conversationId: 7, body: {} }),
    ).resolves.toMatchObject({ id: 9, duplicate: true });
  });

  it('takes turns inside a transaction', async () => {
    const { store: s, log } = store();
    await s.exclusive('5:c7', (tx) => tx.nextInbox(5, 7));
    expect(log[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(log.every((q) => q.inTransaction)).toBe(true);
  });

  it('reads only the timers that are due when asked for them', async () => {
    const { store: s, log } = store();
    await s.pendingTimers(at);
    expect(log[0]!.sql).toContain('"fires_at" <=');
    expect(log[0]!.sql).toContain('limit');
  });

  it('turns stalled rows into conversations or single runs', async () => {
    const { store: s } = store(() => [
      { account_id: '5', conversation_id: '7', run_id: 'r1' },
      { account_id: '6', conversation_id: null, run_id: 'r2' },
    ]);
    await expect(s.stalled(at, at)).resolves.toEqual([
      { accountId: 5, conversationId: 7 },
      { accountId: 6, runId: 'r2' },
    ]);
  });
});
