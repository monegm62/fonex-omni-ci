import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from 'kysely';
import { expect } from 'vitest';
import type { Database } from '../../src/db/schema.js';

export interface LoggedQuery {
  sql: string;
  params: readonly unknown[];
  /** Ran between BEGIN and COMMIT. */
  inTransaction?: boolean;
}

export type Responder = (query: LoggedQuery) => Record<string, unknown>[] | undefined;

/** A Kysely instance that compiles real Postgres SQL and answers from `respond`. */
export function createFakeDb(respond: Responder = () => []) {
  const log: LoggedQuery[] = [];

  let inTransaction = false;

  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      // The engine's store opens and ends its transactions itself.
      if (compiled.sql.startsWith('begin')) inTransaction = true;
      const query = { sql: compiled.sql, params: compiled.parameters, inTransaction };
      log.push(query);
      if (compiled.sql === 'commit' || compiled.sql === 'rollback') inTransaction = false;
      const rows = (respond(query) ?? []) as R[];
      return { rows, numAffectedRows: BigInt(rows.length) };
    },
    streamQuery() {
      throw new Error('not used');
    },
  };
  const driver: Driver = {
    async init() {},
    async acquireConnection() {
      return connection;
    },
    async beginTransaction() {
      inTransaction = true;
    },
    async commitTransaction() {
      inTransaction = false;
    },
    async rollbackTransaction() {
      inTransaction = false;
    },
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
  return { db, log };
}

/**
 * Fails when any statement can reach another workspace's rows: reads, updates and deletes
 * need `account_id = <this account>` in their WHERE, inserts need it among the values.
 * Selecting the account_id column is not enough.
 */
export function expectTenantScoped(log: LoggedQuery[], accountId: number): void {
  expect(log.length).toBeGreaterThan(0);
  for (const { sql: text, params } of log) {
    const sql = text.trim();
    if (sql.startsWith('insert into')) {
      expect(sql).toContain('account_id');
      expect(params, sql).toContain(accountId);
      continue;
    }
    expect(sql).toMatch(/\swhere\s/);
    const filters = [...sql.slice(sql.search(/\swhere\s/)).matchAll(/(?:"account_id"|\baccount_id)(?: \+ 0)? = \$(\d+)/g)];
    expect(filters.length, `no account_id filter: ${sql}`).toBeGreaterThan(0);
    for (const [, n] of filters) expect(params[Number(n) - 1], sql).toBe(accountId);
  }
}
