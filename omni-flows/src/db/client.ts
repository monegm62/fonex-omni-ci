import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { Database } from './schema.js';

export interface DbHandle {
  db: Kysely<Database>;
  pool: Pool;
  ping: () => Promise<boolean>;
  close: () => Promise<void>;
}

export function createDb(databaseUrl: string): DbHandle {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  // Without a listener, a database restart kills the process. pg errors can carry row values,
  // so only the code is logged.
  pool.on('error', (err: Error & { code?: string }) => {
    console.error(`omni-flows: database pool error (${err.code ?? err.name})`);
  });

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });

  return {
    db,
    pool,
    async ping(): Promise<boolean> {
      try {
        await sql`SELECT 1`.execute(db);
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await db.destroy();
    },
  };
}
