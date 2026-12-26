import type { Transaction } from 'kysely';
import type { Database } from '../db/schema.js';
import { HttpError } from '../http/errors.js';
import type { ConfigurationEntry } from './schemas.js';

/** Keys of the tables whose rows would no longer fit: table gone, or a column gone or retyped. */
function reshaped(before: ConfigurationEntry[], after: ConfigurationEntry[]): string[] {
  const tables = new Map(after.filter((e) => e.type === 'table').map((e) => [e.key, e]));
  return before
    .filter((e) => e.type === 'table')
    .filter((old) => {
      const columns = tables.get(old.key)?.columns;
      return !old.columns?.every((c) => columns?.some((n) => n.key === c.key && n.type === c.type));
    })
    .map((e) => e.key);
}

/**
 * Refuses a schema that would strand table rows. Locks the flow row until the caller commits;
 * row writes share-lock it, so none can slip in between.
 */
export async function keepTablesWithRows(
  trx: Transaction<Database>,
  accountId: number,
  flowId: string,
  revision: number,
  schema: ConfigurationEntry[],
): Promise<void> {
  const flow = await trx
    .selectFrom('omni_flows.flows')
    .select(['draft_revision', 'draft_configuration_schema'])
    .where('account_id', '=', accountId)
    .where('id', '=', flowId)
    .forUpdate()
    .executeTakeFirst();
  // Unknown flow or stale save: the update that follows answers 404 or 409.
  if (!flow || flow.draft_revision !== revision) return;

  const keys = reshaped(flow.draft_configuration_schema as ConfigurationEntry[], schema);
  if (keys.length === 0) return;
  const used = await trx
    .selectFrom('omni_flows.flow_table_rows')
    .select('table_key')
    .where('account_id', '=', accountId)
    .where('flow_id', '=', flowId)
    .where('table_key', 'in', keys)
    .limit(1)
    .executeTakeFirst();
  if (used) {
    throw new HttpError(
      409,
      'table_has_rows',
      `The table "${used.table_key}" has rows. Delete them before removing it or changing its key or columns.`,
    );
  }
}
