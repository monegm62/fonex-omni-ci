import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

const MONTHS_AHEAD = 3;

/**
 * Creates the monthly flow_run_steps partitions for this month and the next ones. A row that
 * lands in the DEFAULT partition blocks that month's partition for good, so they are made
 * ahead: by the migration, at start-up and daily.
 */
export async function ensureRunStepPartitions(
  db: Kysely<Database>,
  now = new Date(),
): Promise<void> {
  const monthStart = (offset: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  const bound = (date: Date) => sql.lit(`${date.toISOString().slice(0, 10)} 00:00:00+00`);

  const failed: string[] = [];
  for (let offset = 0; offset <= MONTHS_AHEAD; offset += 1) {
    const from = monthStart(offset);
    const [year, month] = from.toISOString().split('-');
    try {
      await sql`
        CREATE TABLE IF NOT EXISTS ${sql.raw(`omni_flows.flow_run_steps_y${year}m${month}`)}
          PARTITION OF omni_flows.flow_run_steps
          FOR VALUES FROM (${bound(from)}) TO (${bound(monthStart(offset + 1))})
      `.execute(db);
    } catch (err) {
      // Carry on: one blocked month must not stop the later ones.
      const { code, name } = err as { code?: string; name: string };
      failed.push(`${year}-${month} (${code ?? name})`);
    }
  }
  // Months and error codes only, so callers may log the message.
  if (failed.length) throw new Error(`flow_run_steps partitions not created: ${failed.join(', ')}`);
}
