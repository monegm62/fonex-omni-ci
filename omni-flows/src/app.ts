import Fastify, { type FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { listenForAccessInvalidation } from './access-invalidation.js';
import { createAudit, type AuditOptions } from './audit.js';
import { JwtVerifier, type AuthConfig } from './auth.js';
import { attachCodeSandbox } from './code/app-sandbox.js';
import { resolveAppConfig, type AppConfigOverrides } from './config.js';
import { needsSync } from './engine/workspace-sync.js';
import type { ApiKeysRepository, AutomationSettingsRepository } from './db/repositories.js';
import type { Database } from './db/schema.js';
import { logSerializers, registerErrorHandlers } from './http/errors.js';
import { createGuards } from './http/guards.js';
import { assertSafe } from './http/input.js';
import { apiKeyRoutes } from './routes/api-keys.js';
import { internalRoutes, type InternalEngine } from './routes/internal.js';
import { categoryRoutes } from './routes/categories.js';
import { flowContentRoutes } from './routes/flow-content.js';
import { functionRoutes } from './routes/functions.js';
import { flowRoutes } from './routes/flows.js';
import { platformRoutes } from './routes/platforms.js';
import { settingsRoutes } from './routes/settings.js';
import { tableRowRoutes } from './routes/table-rows.js';
import { transferRoutes } from './routes/transfer.js';
import { triggerRoutes } from './routes/triggers.js';
import { versionRoutes } from './routes/versions.js';
import { observeRoutes } from './routes/observe.js';
import { webhookRoutes, type Webhooks } from './routes/webhooks.js';
import type { DebugSessions } from './observe/sessions.js';
import { WorkspaceAccessClient, type WorkspaceAccessFetcher } from './workspace.js';

export const SERVICE_NAME = 'omni-flows';
export const SERVICE_VERSION = '0.1.0';

export interface HealthChecks {
  database?: () => Promise<boolean>;
  redis?: () => Promise<boolean>;
  core?: () => Promise<boolean>;
  secrets?: () => Promise<boolean>;
}

export interface BuildAppOptions {
  config?: AppConfigOverrides;
  workspaceFetcher?: WorkspaceAccessFetcher;
  /** Redis on which omni-core announces role changes; without it cached access only ages out. */
  accessInvalidationUrl?: string;
  settingsRepo?: AutomationSettingsRepository;
  apiKeysRepo?: ApiKeysRepository;
  /** Studio routes (categories, flows, tables, import/export). */
  db?: Kysely<Database>;
  healthChecks?: HealthChecks;
  /** How studio changes reach omni-core's audit log. */
  audit?: AuditOptions;
  /** The run-time endpoints omni-core calls. */
  engine?: InternalEngine;
  /** The Debug Console and Test; without it those routes are absent. */
  debugSessions?: DebugSessions;
  /** The public webhook ingress (design 8.7); needs `db`. */
  webhooks?: Webhooks;
  /** A successful write that may change whether a workspace has an active flow. */
  workspaceChanged?: (accountId: number) => unknown;
  /** Where log lines go; stdout when unset. */
  logStream?: { write: (line: string) => void };
}

function isBuildAppOptions(value: unknown): value is BuildAppOptions {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'config' in value ||
    'workspaceFetcher' in value ||
    'accessInvalidationUrl' in value ||
    'settingsRepo' in value ||
    'apiKeysRepo' in value ||
    'db' in value ||
    'healthChecks' in value ||
    'audit' in value ||
    'engine' in value ||
    'debugSessions' in value ||
    'webhooks' in value ||
    'workspaceChanged' in value ||
    'logStream' in value
  );
}

export function buildApp(optionsOrAuth?: BuildAppOptions | Partial<AuthConfig>): FastifyInstance {
  const options: BuildAppOptions = isBuildAppOptions(optionsOrAuth)
    ? optionsOrAuth
    : { config: optionsOrAuth ? { auth: optionsOrAuth } : undefined };

  const config = resolveAppConfig(options.config);
  const app = Fastify({
    logger: {
      // Quiet under tests unless one asks for the lines.
      level: process.env.LOG_LEVEL ?? (config.nodeEnv === 'test' && !options.logStream ? 'silent' : 'info'),
      serializers: logSerializers,
      stream: options.logStream,
    },
    // Fastify's defaults would turn "5" into 5 and silently drop unknown keys.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  const verifier = new JwtVerifier(config.auth);
  const workspaceClient = new WorkspaceAccessClient({
    omniCoreUrl: config.omniCoreUrl,
    oidcIssuer: config.auth.issuer,
    serviceTokenSecret: config.omniFlowsServiceTokenSecret,
    cacheSeconds: config.workspaceAccessCacheSeconds,
    fetcher: options.workspaceFetcher,
  });

  if (options.accessInvalidationUrl) {
    const stop = listenForAccessInvalidation(options.accessInvalidationUrl, workspaceClient, (line) =>
      app.log.warn(line),
    );
    app.addHook('onClose', async () => stop());
  }

  const guards = createGuards(verifier, workspaceClient);
  const { authenticate, requireRole } = guards;
  registerErrorHandlers(app);

  const sandbox = attachCodeSandbox(app, config, options.db);

  app.get('/health', async (_request, reply) => {
    const results = await Promise.all(
      (['database', 'redis', 'core', 'secrets'] as const).map(async (name) => {
        const check = options.healthChecks?.[name];
        if (!check) return [name, 'skipped'] as const;
        const ok = await check().catch(() => false);
        return [name, ok ? 'ok' : 'error'] as const;
      }),
    );
    const healthy = results.every(([, state]) => state !== 'error');
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      timestamp: new Date().toISOString(),
      // Reported only: without it the service still serves everything but user code.
      checks: { ...Object.fromEntries(results), sandbox: sandbox.status() },
    });
  });

  app.get('/v1/info', { onRequest: authenticate }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_email: request.actor?.email,
    actor_role: request.actor?.role,
  }));

  app.get('/v1/admin/status', { onRequest: requireRole('admin') }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_role: request.actor?.role,
  }));

  app.addHook('preValidation', async (request) => {
    assertSafe(request.query);
    if (!Buffer.isBuffer(request.body)) assertSafe(request.body);
  });

  const { workspaceChanged } = options;
  if (workspaceChanged) {
    app.addHook('onResponse', async (request, reply) => {
      const account = request.workspaceActor?.accountId;
      if (account && reply.statusCode < 300 && needsSync(request.method, request.routeOptions.url ?? '')) {
        void workspaceChanged(account);
      }
    });
  }

  const audit = createAudit(config, options.audit);
  platformRoutes(app, guards);
  if (options.engine) internalRoutes(app, options.engine, config.omniFlowsServiceTokenSecret, options.db);
  if (options.settingsRepo) settingsRoutes(app, guards, audit, options.settingsRepo);
  if (options.apiKeysRepo) apiKeyRoutes(app, guards, audit, config.secretsKey, options.apiKeysRepo);
  if (options.db) {
    categoryRoutes(app, guards, audit, options.db);
    flowRoutes(app, guards, audit, options.db);
    flowContentRoutes(app, guards, audit, options.db);
    versionRoutes(app, guards, audit, options.db);
    triggerRoutes(app, guards, audit, options.db);
    tableRowRoutes(app, guards, audit, options.db);
    transferRoutes(app, guards, audit, options.db, config.secretsKey);
    functionRoutes(app, guards, audit, options.db, config, sandbox);
    observeRoutes(app, guards, options.db, options.debugSessions);
    if (options.webhooks) webhookRoutes(app, options.db, config.secretsKey, options.webhooks);
  }

  return app;
}
