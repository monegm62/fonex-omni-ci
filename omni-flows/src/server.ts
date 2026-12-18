import { buildApp } from './app.js';
import { resolveAppConfig } from './config.js';
import { createDb } from './db/client.js';
import { KyselyApiKeysRepository, KyselyAutomationSettingsRepository } from './db/repositories.js';
import { createQueueHandle } from './queue.js';

const config = resolveAppConfig();
const dbHandle = createDb(config.databaseUrl);
const queueHandle = createQueueHandle(config.redisUrl);

const app = buildApp({
  config,
  settingsRepo: new KyselyAutomationSettingsRepository(dbHandle.db),
  apiKeysRepo: new KyselyApiKeysRepository(dbHandle.db),
  healthChecks: {
    database: () => dbHandle.ping(),
    redis: () => queueHandle.ping(),
  },
});

app.addHook('onClose', async () => {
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
