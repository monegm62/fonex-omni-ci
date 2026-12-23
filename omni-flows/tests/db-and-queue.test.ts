import { describe, expect, it, vi } from 'vitest';
import {
  CompiledQuery,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { down, up } from '../src/db/migrations/20261221000001_init_omni_flows.js';
import { createDb } from '../src/db/client.js';
import { ensureRunStepPartitions } from '../src/db/partitions.js';
import { createFakeDb, expectTenantScoped } from './helpers/fake-db.js';
import { KyselyApiKeysRepository, KyselyAutomationSettingsRepository } from '../src/db/repositories.js';
import { parseRedisUrl, QUEUE_NAMES } from '../src/queue.js';
import type { Database } from '../src/db/schema.js';

function createRecordingDb(rowsToReturn: Record<string, unknown>[] = []) {
  const executed: string[] = [];

  const connection: DatabaseConnection = {
    async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
      executed.push(compiledQuery.sql);
      return { rows: rowsToReturn as R[] };
    },
    streamQuery() {
      throw new Error('streamQuery not implemented in recording driver');
    },
  };

  const driver: Driver = {
    async init() {},
    async acquireConnection() {
      return connection;
    },
    async beginTransaction() {},
    async commitTransaction() {},
    async rollbackTransaction() {},
    async releaseConnection() {},
    async destroy() {},
  };

  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (inner) => new PostgresIntrospector(inner),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });

  return { db, executed };
}

describe('omni_flows Kysely migration and repositories', () => {
  it('creates all 11 omni_flows tables, indexes, and partitions in up() and reverses cleanly in down()', async () => {
    const { db, executed } = createRecordingDb();

    await up(db);
    const upSql = executed.join('\n');

    expect(upSql).toContain('CREATE SCHEMA IF NOT EXISTS omni_flows');
    for (const table of [
      'categories',
      'flows',
      'flow_versions',
      'flow_triggers',
      'flow_table_rows',
      'functions',
      'api_keys',
      'automation_settings',
      'flow_runs',
      'flow_run_steps',
      'flow_run_steps_default',
      'flow_timers',
    ]) {
      expect(upSql).toContain(`omni_flows.${table}`);
    }
    expect(upSql).toContain('PARTITION BY RANGE (created_at)');
    expect(upSql).toContain("WHERE status = 'waiting'");
    expect(upSql).toContain("WHERE status = 'failed'");
    expect(upSql).toContain("WHERE status = 'pending'");

    executed.length = 0;
    await down(db);
    const downSql = executed.join('\n');
    expect(downSql).toContain('DROP TABLE IF EXISTS omni_flows.flow_timers');
    expect(downSql).toContain('DROP TABLE IF EXISTS omni_flows.flow_run_steps');
    expect(downSql).toContain('DROP TABLE IF EXISTS omni_flows.categories');
    // Dependent tables must drop before parent tables
    expect(downSql.indexOf('DROP TABLE IF EXISTS omni_flows.flow_timers')).toBeLessThan(
      downSql.indexOf('DROP TABLE IF EXISTS omni_flows.flow_runs'),
    );
    expect(downSql.indexOf('DROP TABLE IF EXISTS omni_flows.flow_runs')).toBeLessThan(
      downSql.indexOf('DROP TABLE IF EXISTS omni_flows.flows'),
    );
    expect(downSql.indexOf('DROP TABLE IF EXISTS omni_flows.flows')).toBeLessThan(
      downSql.indexOf('DROP TABLE IF EXISTS omni_flows.categories'),
    );
  });

  it('scopes all Kysely repository queries by account_id and maps returned rows', async () => {
    const { db: settingsDb, log: settingsLog } = createFakeDb(() => [
      {
        account_id: '42',
        intent_confidence_threshold: 55,
        handover_timeout_sec: 120,
        language_detection: true,
      },
    ]);
    const settingsRepo = new KyselyAutomationSettingsRepository(settingsDb);
    const fetched = await settingsRepo.getByAccount(42);
    expect(fetched).toEqual({
      accountId: 42,
      intentConfidenceThreshold: 55,
      handoverTimeoutSec: 120,
      languageDetection: true,
    });
    const upserted = await settingsRepo.upsert({
      accountId: 42,
      intentConfidenceThreshold: 60,
      handoverTimeoutSec: 180,
      languageDetection: false,
    });
    expect(upserted.accountId).toBe(42);
    expectTenantScoped(settingsLog, 42);

    const now = new Date('2026-12-21T00:00:00.000Z');
    const { db: keysDb, log: keysLog } = createFakeDb(() => [
      {
        id: '9',
        account_id: '42',
        key_hash: 'abc',
        key_prefix: 'fxk_1234',
        secret_enc: 'v1:enc',
        created_by: '101',
        created_at: now,
        last_used_at: null,
      },
    ]);
    const keysRepo = new KyselyApiKeysRepository(keysDb);
    const list = await keysRepo.listByAccount(42);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: 9,
      accountId: 42,
      keyPrefix: 'fxk_1234',
      createdBy: 101,
      createdAt: now.toISOString(),
      lastUsedAt: null,
    });

    const created = await keysRepo.create({
      accountId: 42,
      keyHash: 'abc',
      keyPrefix: 'fxk_1234',
      secretEnc: 'v1:enc',
      createdBy: 101,
    });
    expect(created.id).toBe(9);

    const deleted = await keysRepo.deleteByIdAndAccount(9, 42);
    expect(deleted).toBe(true);
    expectTenantScoped(keysLog, 42);
  });

  it('constrains tenant and parent with composite (account_id, id) foreign keys', async () => {
    const { db, executed } = createRecordingDb();
    await up(db);
    const upSql = executed.join('\n').replace(/\s+/g, ' ');
    for (const [child, column, parent] of [
      ['flows', 'category_id', 'categories'],
      ['flows', 'live_version_id', 'flow_versions'],
      ['flow_versions', 'flow_id', 'flows'],
      ['flow_triggers', 'flow_id', 'flows'],
      ['flow_table_rows', 'flow_id', 'flows'],
      ['flow_runs', 'flow_id', 'flows'],
      ['flow_runs', 'flow_version_id', 'flow_versions'],
      ['flow_runs', 'parent_run_id', 'flow_runs'],
      ['flow_run_steps', 'run_id', 'flow_runs'],
      ['flow_timers', 'run_id', 'flow_runs'],
    ]) {
      expect(upSql, `${child}.${column}`).toContain(
        `FOREIGN KEY (account_id, ${column}) REFERENCES omni_flows.${parent}(account_id, id)`,
      );
    }
    expect(upSql).toContain('ON omni_flows.flow_runs (account_id, parent_run_id)');
    expect(upSql).toContain('ON omni_flows.flow_timers (account_id, run_id)');
  });

  it('creates monthly flow_run_steps partitions ahead, with UTC bounds, across a year end', async () => {
    const { db, log } = createFakeDb();
    await ensureRunStepPartitions(db, new Date('2026-11-30T23:30:00Z'));
    const statements = log.map((q) => q.sql.replace(/\s+/g, ' ').trim());
    expect(statements).toHaveLength(4);
    expect(statements[0]).toContain(
      "omni_flows.flow_run_steps_y2026m11 PARTITION OF omni_flows.flow_run_steps FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00')",
    );
    expect(statements[2]).toContain("FROM ('2027-01-01 00:00:00+00') TO ('2027-02-01 00:00:00+00')");
    expect(statements[3]).toContain('flow_run_steps_y2027m02');
  });

  it('creates the later partitions when one month fails, then reports it', async () => {
    const { db, log } = createFakeDb((q) => {
      if (q.sql.includes('y2026m12')) throw Object.assign(new Error('raw row text'), { code: '23514' });
      return undefined;
    });
    await expect(ensureRunStepPartitions(db, new Date('2026-11-05T00:00:00Z'))).rejects.toThrow(
      /^flow_run_steps partitions not created: 2026-12 \(23514\)$/,
    );
    expect(log).toHaveLength(4);
  });

  it('survives a database restart: an idle client error is logged, not thrown', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handle = createDb('postgres://postgres:postgres@127.0.0.1:1/nonexistent');
    const error = Object.assign(new Error('terminating connection: secret-row-value'), {
      code: '57P01',
    });
    expect(() => handle.pool.emit('error', error, {} as never)).not.toThrow();
    expect(spy).toHaveBeenCalledWith('omni-flows: database pool error (57P01)');
    spy.mockRestore();
    await handle.close();
  });

  it('handles unreachable Postgres and Redis cleanly in createDb and createQueueHandle', async () => {
    const dbHandle = createDb('postgres://postgres:postgres@127.0.0.1:1/nonexistent');
    expect(await dbHandle.ping()).toBe(false);
    await dbHandle.close();

    const { createQueueHandle } = await import('../src/queue.js');
    const queueHandle = createQueueHandle('redis://127.0.0.1:1/2');
    expect(await queueHandle.ping()).toBe(false);
    await queueHandle.close();
  });

  it('parses Redis URLs for BullMQ connection options', () => {
    expect(QUEUE_NAMES).toEqual({
      timers: 'omni-flows-timers',
      delays: 'omni-flows-delays',
      resumes: 'omni-flows-resumes',
    });

    const parsed = parseRedisUrl('redis://:secretpass@redis.internal:6380/2');
    expect(parsed).toMatchObject({
      host: 'redis.internal',
      port: 6380,
      password: 'secretpass',
      db: 2,
      maxRetriesPerRequest: null,
    });

    const tlsParsed = parseRedisUrl('rediss://cache.example.com:6379/0');
    expect(tlsParsed.tls).toEqual({});
  });
});
