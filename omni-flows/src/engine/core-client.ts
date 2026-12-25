/** omni-core's side of the wire contract: `/api/omni/internal/v1/flows`. */
import { issueServiceToken } from '../service-token.js';
import { CoreError, type CoreClient, type CoreConversation } from './ports.js';
import type { SendWorkspace } from './workspace-sync.js';

const PREFIX = '/api/omni/internal/v1/flows';
const TIMEOUT_MS = 10_000;
/** How long a company's state is taken as known. */
const STATE_CACHE_MS = 30_000;

export type CoreFetcher = (url: string, init: RequestInit) => Promise<{ status: number; json(): Promise<unknown> }>;

interface Options {
  omniCoreUrl: string;
  secret: string;
  fetcher?: CoreFetcher;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** A 200 that does not say what the contract says: worth another try, like a 502. */
const badResponse = () => new CoreError(502, 'bad_response');

export function createCoreClient({
  omniCoreUrl,
  secret,
  fetcher = fetch,
}: Options): CoreClient & { workspace: SendWorkspace } {
  const base = omniCoreUrl.replace(/\/+$/, '') + PREFIX;

  const states = new Map<number, { until: number; active: boolean }>();

  async function call(
    accountId: number,
    path: string,
    body?: object,
    method = body ? 'POST' : 'GET',
    root = base,
  ): Promise<Record<string, unknown>> {
    const token = await issueServiceToken(secret, { audience: 'omni-core', accountId });
    let response: Awaited<ReturnType<CoreFetcher>>;
    try {
      response = await fetcher(root + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body && JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new CoreError(0, 'unreachable');
    }
    const json = record(await response.json().catch(() => null));
    if (response.status !== 200) {
      const code = json['error'];
      throw new CoreError(response.status, typeof code === 'string' ? code : `http_${response.status}`);
    }
    return json;
  }

  return {
    async active(accountId) {
      const known = states.get(accountId);
      if (known && known.until > Date.now()) return known.active;
      try {
        const answer = await call(accountId, '/workspace-state', undefined, 'GET', base.slice(0, -'/flows'.length));
        if (typeof answer['active'] !== 'boolean') throw badResponse();
        states.set(accountId, { until: Date.now() + STATE_CACHE_MS, active: answer['active'] });
        return answer['active'];
      } catch (err) {
        // The last known answer; with none, the job is retried.
        if (known) return known.active;
        throw err;
      }
    },
    async workspace(accountId, active, handoverTimeoutSec, outOfHoursFlowTypes) {
      const state = {
        account_id: accountId,
        active,
        handover_timeout_sec: handoverTimeoutSec,
        out_of_hours_flow_types: outOfHoursFlowTypes,
      };
      await call(accountId, '/workspace', state, 'PUT');
    },
    async release(input) {
      await call(input.accountId, '/release', {
        account_id: input.accountId,
        conversation_id: input.conversationId,
        run_id: input.runId,
        message_id: input.messageId,
        reason: input.reason,
      });
    },
    async messages(input) {
      await call(input.accountId, '/messages', {
        account_id: input.accountId,
        conversation_id: input.conversationId,
        run_id: input.runId,
        batch_id: input.batchId,
        items: input.items,
        system_event: input.systemEvent,
      });
    },
    async conversation(accountId, ref) {
      const found = await call(accountId, '/conversations', { account_id: accountId, ...ref });
      if (!Number.isInteger(found['conversation_id'])) throw badResponse();
      // omni-core sends null for what it does not know.
      const contact = Object.fromEntries(Object.entries(record(found['contact'])).filter(([, value]) => value));
      return { ...found, contact } as unknown as CoreConversation;
    },
    async action(input) {
      const done = await call(input.accountId, `/actions/${input.key}`, {
        account_id: input.accountId,
        conversation_id: input.conversationId,
        run_id: input.runId,
        action_id: input.actionId,
        args: input.args,
        system_event: input.systemEvent,
      });
      return done['result'];
    },
    async lookups(accountId, kind) {
      const { items } = await call(accountId, `/lookups/${kind}?account_id=${accountId}`);
      if (!Array.isArray(items)) throw badResponse();
      return items as Array<{ id: number | string; name: string }>;
    },
  };
}
