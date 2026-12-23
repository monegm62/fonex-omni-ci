import { buildApp } from './app.js';
import { deliverAudit, describeEntry, type AuditEntry } from './audit.js';
import { resolveAppConfig } from './config.js';
import { startEngine } from './engine/start.js';
import { createDb } from './db/client.js';
import { KyselyApiKeysRepository, KyselyAutomationSettingsRepository } from './db/repositories.js';
import { ensureRunStepPartitions } from './db/partitions.js';
import { createCoreCheck, secretsConfigured } from './health.js';
import { createQueueHandle } from './queue.js';

const config = resolveAppConfig();
const dbHandle = createDb(config.databaseUrl);
const queueHandle = createQueueHandle(config.redisUrl);

// `app` is read when a flow runs code, which is after it is built below.
const runtime = startEngine(
  config,
  dbHandle.db,
  queueHandle,
  (line) => app.log.error(line),
  () => app.codeSandbox,
);

const app = buildApp({
  config,
  accessInvalidationUrl: config.redisUrl,
  engine: runtime.engine,
  debugSessions: runtime.debugSessions,
  webhooks: { engine: runtime.engine, guard: runtime.webhookGuard },
  workspaceChanged: runtime.workspaceChanged,
  db: dbHandle.db,
  audit: { retry: (entry) => queueHandle.queueAudit(entry) },
  settingsRepo: new KyselyAutomationSettingsRepository(dbHandle.db),
  apiKeysRepo: new KyselyApiKeysRepository(dbHandle.db),
  healthChecks: {
    database: () => dbHandle.ping(),
    redis: () => queueHandle.ping(),
    core: createCoreCheck(config),
    secrets: async () => secretsConfigured(),
  },
});

const logAudit = (line: string) => app.log.error(line);
queueHandle.onAudit(
  (entry: AuditEntry) => deliverAudit(config, entry, undefined, logAudit),
  (entry: AuditEntry) => logAudit(`audit entry lost after the last retry: ${describeEntry(entry)}`),
);

// Next months' flow_run_steps partitions, at start-up and daily. A failure must not stop the API.
const createPartitions = () =>
  ensureRunStepPartitions(dbHandle.db).catch((err: Error) => {
    app.log.error(err.message);
  });
void createPartitions();
setInterval(() => void createPartitions(), 24 * 60 * 60 * 1000).unref();

app.addHook('onClose', async () => {
  await runtime.close();
  await Promise.allSettled([queueHandle.close(), dbHandle.close()]);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}, shutting down omni-flows...`);
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

app.listen({ host: '0.0.0.0', port: config.port }).catch((err) => {
  console.error('Failed to start omni-flows:', err);
  process.exit(1);
});
