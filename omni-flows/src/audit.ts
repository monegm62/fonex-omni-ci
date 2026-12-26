/**
 * Admin audit log for studio changes (design item 36). The log itself lives in omni-core; this
 * sends one entry after the change has committed. Metadata is ids, names and counts only, never
 * draft content, table data, keys or secrets.
 */
import type { FastifyRequest } from 'fastify';
import type { AppConfig } from './config.js';
import { issueServiceToken } from './service-token.js';

const SEND_TIMEOUT_MS = 2_000;

export interface AuditEntry {
  account_id: number;
  actor_user_id: number;
  action: `flows.${string}`;
  target_type: `flows.${string}`;
  target_id: string | null;
  metadata: Record<string, string | number>;
}

export type AuditFetcher = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ status: number }>;

export interface AuditOptions {
  fetcher?: AuditFetcher;
  /** Queues an entry that could not be delivered. */
  retry?: (entry: AuditEntry) => Promise<unknown>;
}

const defaultFetcher: AuditFetcher = (url, init) => fetch(url, { ...init, redirect: 'error' });

/** `rejected`: omni-core judged the entry invalid, so sending it again cannot help. */
async function send(
  config: AppConfig,
  entry: AuditEntry,
  fetcher: AuditFetcher,
): Promise<'sent' | 'rejected' | 'failed'> {
  try {
    const token = await issueServiceToken(config.omniFlowsServiceTokenSecret, {
      audience: 'omni-core',
      accountId: entry.account_id,
    });
    const { status } = await fetcher(
      `${config.omniCoreUrl.replace(/\/+$/, '')}/api/omni/internal/v1/audit-logs`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
    if (status === 201) return 'sent';
    return status === 422 ? 'rejected' : 'failed';
  } catch {
    return 'failed';
  }
}

/** An entry for the logs: ids only, names stay out. */
export const describeEntry = (entry: AuditEntry) =>
  `${entry.action} account=${entry.account_id} actor=${entry.actor_user_id} target=${entry.target_id}`;

/** The retry job: throwing makes the queue try again. */
export async function deliverAudit(
  config: AppConfig,
  entry: AuditEntry,
  fetcher: AuditFetcher = defaultFetcher,
  log: (line: string) => void = console.error,
): Promise<void> {
  const outcome = await send(config, entry, fetcher);
  if (outcome === 'rejected') log(`audit entry rejected by omni-core: ${describeEntry(entry)}`);
  if (outcome === 'failed') throw new Error('omni-core did not take the audit entry');
}

export type Audit = (
  request: FastifyRequest,
  action: AuditEntry['action'],
  targetType: AuditEntry['target_type'],
  targetId: string | number | null,
  metadata?: AuditEntry['metadata'],
) => Promise<void>;

/** Never throws: the change it describes has already happened. */
export function createAudit(config: AppConfig, options: AuditOptions = {}): Audit {
  const { fetcher = defaultFetcher, retry } = options;

  return async (request, action, targetType, targetId, metadata = {}) => {
    const actor = request.workspaceActor!;
    const entry: AuditEntry = {
      account_id: actor.accountId,
      actor_user_id: actor.userId,
      action,
      target_type: targetType,
      target_id: targetId === null ? null : String(targetId),
      metadata,
    };
    const outcome = await send(config, entry, fetcher);
    if (outcome === 'sent') return;

    const what = describeEntry(entry);
    if (outcome === 'rejected') {
      request.log.error(`audit entry rejected by omni-core: ${what}`);
      return;
    }
    request.log.error(`audit entry not delivered: ${what}`);
    const lost = () => request.log.error(`audit entry lost, no retry possible: ${what}`);
    if (!retry) return lost();
    // omni-core stamps the time it receives an entry, so a late one carries its own.
    const later = { ...entry, metadata: { ...metadata, occurred_at: new Date().toISOString() } };
    // Not awaited: with Redis down too, BullMQ waits for it to come back.
    void retry(later).catch(lost);
  };
}
