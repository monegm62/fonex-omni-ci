import { describe, expect, it } from 'vitest';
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
import { migrateDownAll, migrateToLatest } from '../src/db/migrate.js';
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
    const { db: settingsDb, executed: settingsSql } = createRecordingDb([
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
    expect(settingsSql.every((sql) => sql.includes('"account_id"'))).toBe(true);

    const now = new Date('2026-12-21T00:00:00.000Z');
    const { db: keysDb, executed: keysSql } = createRecordingDb([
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
    expect(keysSql.every((sql) => sql.includes('"account_id"'))).toBe(true);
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

  const liveDbUrl = process.env.DATABASE_URL;
  it.skipIf(!liveDbUrl)('runs reversible migrations up -> down -> up against live Postgres', async () => {
    const handle = createDb(liveDbUrl!);
    try {
      await migrateToLatest(handle.db);
      await migrateDownAll(handle.db);
      await migrateToLatest(handle.db);

      const settingsRepo = new KyselyAutomationSettingsRepository(handle.db);
      const saved = await settingsRepo.upsert({
        accountId: 999_001,
        intentConfidenceThreshold: 65,
        handoverTimeoutSec: 300,
        languageDetection: true,
      });
      expect(saved.intentConfidenceThreshold).toBe(65);
      expect(saved.handoverTimeoutSec).toBe(300);
      expect(saved.languageDetection).toBe(true);

      const fetched = await settingsRepo.getByAccount(999_001);
      expect(fetched).toEqual(saved);
    } finally {
      await handle.close();
    }
  });
});
