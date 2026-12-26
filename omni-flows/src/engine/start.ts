/** The engine with its real parts, for service.ts. */
import { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import type { CodeSandbox } from '../code/index.js';
import { shareOf, type AppConfig } from '../config.js';
import type { Database } from '../db/schema.js';
import { PublicOnlyHttpClient } from '../net.js';
import { createRedisWebhookGuard, type WebhookGuard } from '../webhooks/guard.js';
import { createDebugBus } from '../observe/debug-bus.js';
import { createDebugSessions, MAX_PER_ACCOUNT, type DebugSessions } from '../observe/sessions.js';
import type { QueueHandle } from '../queue.js';
import { createAgentCaller, createIntentDetector } from './ai-client.js';
import { createCoreClient } from './core-client.js';
import { Engine } from './engine.js';
import { createScheduler, startWorkers } from './jobs.js';
import type { EngineDeps } from './ports.js';
import { createSandboxRunner } from './sandbox-runner.js';
import { KyselyStore } from './kysely-store.js';
import { createRedisLocks } from './locks.js';
import { settleWithin } from './shutdown.js';
import { createWorkspaceSync } from './workspace-sync.js';

const SWEEP_MS = 10_000;
const PURGE_MS = 24 * 60 * 60 * 1_000;
const SHUTDOWN_MS = 10_000;

export function startEngine(
  config: AppConfig,
  db: Kysely<Database>,
  queues: QueueHandle,
  log: (line: string) => void,
  sandbox: () => CodeSandbox,
): {
  engine: Engine;
  debugSessions: DebugSessions;
  webhookGuard: WebhookGuard;
  workspaceChanged(accountId: number): unknown;
  close(): Promise<void>;
} {
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
  redis.on('error', () => {}); // A failed command reports itself.
  const core = createCoreClient({ omniCoreUrl: config.omniCoreUrl, secret: config.omniFlowsServiceTokenSecret });
  const workspaces = createWorkspaceSync(db, core.workspace, log);
  const ai = { omniAiUrl: config.omniAiUrl, secret: config.omniFlowsServiceTokenSecret };
  const deps: EngineDeps = {
    store: new KyselyStore(db),
    locks: createRedisLocks(redis),
    core,
    agent: createAgentCaller(ai),
    intent: createIntentDetector(ai),
    scheduler: createScheduler(queues),
    http: new PublicOnlyHttpClient(),
    runner: createSandboxRunner(sandbox),
    log,
  };
  const engine = new Engine(deps);
  const debugBus = createDebugBus(redis);
  const debugSessions = createDebugSessions(deps, { bus: debugBus, maxPerAccount: shareOf(MAX_PER_ACCOUNT) });
  const workers = startWorkers(config.redisUrl, engine);
  const failed = (what: string) => (err: Error) => log(`${what} failed: ${err.name}`);
  engine.rebuildTimers().catch(failed('rebuilding timer jobs'));

  workspaces.all().catch(failed('telling omni-core about the workspaces'));

  let sweeping: Promise<unknown> | undefined;
  const sweep = () => {
    // A slow sweep must not be joined by the next one.
    if (sweeping) return;
    void workspaces.flush().catch(failed('workspace sync'));
    sweeping = engine
      .sweep()
      .catch(failed('sweep'))
      .finally(() => (sweeping = undefined));
  };
  const timer = setInterval(sweep, SWEEP_MS);
  timer.unref();
  const purge = () => void engine.purge().catch(failed('purge'));
  purge();
  const purger = setInterval(purge, PURGE_MS);
  purger.unref();

  return {
    engine,
    debugSessions,
    webhookGuard: createRedisWebhookGuard(redis),
    workspaceChanged: (accountId) => workspaces.changed(accountId).catch(failed('workspace sync')),
    async close() {
      clearInterval(timer);
      clearInterval(purger);
      // Runs under way finish their step; what takes longer is picked up after the restart.
      await settleWithin(SHUTDOWN_MS, [workers.close(), sweeping ?? Promise.resolve(), engine.idle()]);
      debugBus.close();
      redis.disconnect();
    },
  };
}
