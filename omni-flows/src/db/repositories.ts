import type { Kysely } from 'kysely';
import type { Database } from './schema.js';

export interface AutomationSettingsRecord {
  accountId: number;
  intentConfidenceThreshold: number;
  handoverTimeoutSec: number;
  languageDetection: boolean;
}

export interface AutomationSettingsRepository {
  getByAccount(accountId: number): Promise<AutomationSettingsRecord | null>;
  upsert(input: AutomationSettingsRecord): Promise<AutomationSettingsRecord>;
}

export interface ApiKeySummaryRecord {
  id: number;
  accountId: number;
  keyPrefix: string;
  createdBy: number | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiKeyRecord extends ApiKeySummaryRecord {
  keyHash: string;
  secretEnc: string;
}

export interface CreateApiKeyInput {
  accountId: number;
  keyHash: string;
  keyPrefix: string;
  secretEnc: string;
  createdBy: number | null;
}

export interface ApiKeysRepository {
  listByAccount(accountId: number): Promise<ApiKeySummaryRecord[]>;
  create(input: CreateApiKeyInput): Promise<ApiKeyRecord>;
  deleteByIdAndAccount(id: number, accountId: number): Promise<boolean>;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export class KyselyAutomationSettingsRepository implements AutomationSettingsRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async getByAccount(accountId: number): Promise<AutomationSettingsRecord | null> {
    const row = await this.db
      .selectFrom('omni_flows.automation_settings')
      .select([
        'account_id',
        'intent_confidence_threshold',
        'handover_timeout_sec',
        'language_detection',
      ])
      .where('account_id', '=', accountId)
      .executeTakeFirst();

    if (!row) return null;
    return {
      accountId: Number(row.account_id),
      intentConfidenceThreshold: Number(row.intent_confidence_threshold),
      handoverTimeoutSec: Number(row.handover_timeout_sec),
      languageDetection: Boolean(row.language_detection),
    };
  }

  async upsert(input: AutomationSettingsRecord): Promise<AutomationSettingsRecord> {
    const row = await this.db
      .insertInto('omni_flows.automation_settings')
      .values({
        account_id: input.accountId,
        intent_confidence_threshold: input.intentConfidenceThreshold,
        handover_timeout_sec: input.handoverTimeoutSec,
        language_detection: input.languageDetection,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc.column('account_id').doUpdateSet({
          intent_confidence_threshold: input.intentConfidenceThreshold,
          handover_timeout_sec: input.handoverTimeoutSec,
          language_detection: input.languageDetection,
          updated_at: new Date(),
        }),
      )
      .returning([
        'account_id',
        'intent_confidence_threshold',
        'handover_timeout_sec',
        'language_detection',
      ])
      .executeTakeFirstOrThrow();

    return {
      accountId: Number(row.account_id),
      intentConfidenceThreshold: Number(row.intent_confidence_threshold),
      handoverTimeoutSec: Number(row.handover_timeout_sec),
      languageDetection: Boolean(row.language_detection),
    };
  }
}

export class KyselyApiKeysRepository implements ApiKeysRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async listByAccount(accountId: number): Promise<ApiKeySummaryRecord[]> {
    const rows = await this.db
      .selectFrom('omni_flows.api_keys')
      .select(['id', 'account_id', 'key_prefix', 'created_by', 'created_at', 'last_used_at'])
      .where('account_id', '=', accountId)
      .orderBy('created_at', 'desc')
      .execute();

    return rows.map((row) => ({
      id: Number(row.id),
      accountId: Number(row.account_id),
      keyPrefix: row.key_prefix,
      createdBy: row.created_by === null ? null : Number(row.created_by),
      createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
      lastUsedAt: toIsoString(row.last_used_at),
    }));
  }

  async create(input: CreateApiKeyInput): Promise<ApiKeyRecord> {
    const row = await this.db
      .insertInto('omni_flows.api_keys')
      .values({
        account_id: input.accountId,
        key_hash: input.keyHash,
        key_prefix: input.keyPrefix,
        secret_enc: input.secretEnc,
        created_by: input.createdBy,
      })
      .returning([
        'id',
        'account_id',
        'key_hash',
        'key_prefix',
        'secret_enc',
        'created_by',
        'created_at',
        'last_used_at',
      ])
      .executeTakeFirstOrThrow();

    return {
      id: Number(row.id),
      accountId: Number(row.account_id),
      keyHash: row.key_hash,
      keyPrefix: row.key_prefix,
      secretEnc: row.secret_enc,
      createdBy: row.created_by === null ? null : Number(row.created_by),
      createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
      lastUsedAt: toIsoString(row.last_used_at),
    };
  }

  async deleteByIdAndAccount(id: number, accountId: number): Promise<boolean> {
    const deleted = await this.db
      .deleteFrom('omni_flows.api_keys')
      .where('id', '=', String(id))
      .where('account_id', '=', accountId)
      .returning('id')
      .executeTakeFirst();

    return deleted !== undefined;
  }
}
