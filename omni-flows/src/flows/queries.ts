import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import { notFound } from '../http/errors.js';

export const SUMMARY_COLUMNS = [
  'f.id', 'f.category_id', 'f.name', 'f.description', 'f.type', 'f.version_label', 'f.active',
  'f.source', 'f.draft_revision', 'f.live_version_id', 'f.last_run_at', 'f.created_at',
  'f.updated_at', 'c.name as category_name',
] as const;

export const DRAFT_COLUMNS = [
  'f.draft', 'f.draft_configurations', 'f.draft_configuration_schema', 'f.draft_translations',
] as const;

/** A workspace's flows joined to their folder; both sides are pinned to the workspace. */
export const flowsWithCategory = (db: Kysely<Database>, accountId: number) =>
  db
    .selectFrom('omni_flows.flows as f')
    .leftJoin('omni_flows.categories as c', (join) =>
      join.onRef('c.id', '=', 'f.category_id').onRef('c.account_id', '=', 'f.account_id'),
    )
    .where('f.account_id', '=', accountId);

/** Ids leave the service as numbers. */
export function toFlow<T extends { id: string; category_id: string | null; live_version_id: string | null }>(
  row: T,
) {
  return {
    ...row,
    id: Number(row.id),
    category_id: row.category_id === null ? null : Number(row.category_id),
    live_version_id: row.live_version_id === null ? null : Number(row.live_version_id),
  };
}

export async function findFlow(db: Kysely<Database>, accountId: number, id: string) {
  const row = await flowsWithCategory(db, accountId)
    .select([...SUMMARY_COLUMNS, ...DRAFT_COLUMNS])
    .where('f.id', '=', id)
    .executeTakeFirst();
  if (!row) throw notFound('Flow not found');
  return row;
}

export async function flowExists(db: Kysely<Database>, accountId: number, id: string) {
  const row = await db
    .selectFrom('omni_flows.flows')
    .select('id')
    .where('account_id', '=', accountId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row !== undefined;
}
