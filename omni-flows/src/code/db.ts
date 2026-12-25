import type { Kysely } from 'kysely';
import type { Database } from '../db/schema.js';
import type { FunctionSource } from './index.js';

/** `functions.<name>` as the database knows it, always within one workspace. */
export const dbFunctions =
  (db: Kysely<Database>): FunctionSource =>
  (accountId, name) =>
    db
      .selectFrom('omni_flows.functions')
      .select(['params_schema', 'call_function'])
      .where('account_id', '=', accountId)
      .where('name', '=', name)
      .executeTakeFirst();
