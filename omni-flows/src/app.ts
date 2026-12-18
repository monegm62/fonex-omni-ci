import { createHash, randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import {
  ForbiddenError,
  hasMinimumRole,
  JwtVerifier,
  type AuthConfig,
  type AuthenticatedActor,
  type OmniRole,
} from './auth.js';
import { resolveAppConfig, type AppConfigOverrides } from './config.js';
import type { ApiKeysRepository, AutomationSettingsRepository } from './db/repositories.js';
import { encryptString } from './secret-box.js';
import {
  parseWorkspaceId,
  WorkspaceAccessClient,
  WorkspaceHttpError,
  type WorkspaceAccessFetcher,
  type WorkspaceActor,
} from './workspace.js';

export const SERVICE_NAME = 'omni-flows';
export const SERVICE_VERSION = '0.1.0';

const DEFAULT_INTENT_THRESHOLD = 40;
const DEFAULT_HANDOVER_TIMEOUT_SEC = 0;
const MAX_PG_INT4 = 2_147_483_647;
const POSITIVE_ID_RE = /^[1-9][0-9]{0,17}$/;

declare module 'fastify' {
  interface FastifyRequest {
    actor?: AuthenticatedActor;
    workspaceActor?: WorkspaceActor;
  }
}

export interface HealthChecks {
  database?: () => Promise<boolean>;
  redis?: () => Promise<boolean>;
}

export interface BuildAppOptions {
  config?: AppConfigOverrides;
  workspaceFetcher?: WorkspaceAccessFetcher;
  settingsRepo?: AutomationSettingsRepository;
  apiKeysRepo?: ApiKeysRepository;
  healthChecks?: HealthChecks;
}

function isBuildAppOptions(value: unknown): value is BuildAppOptions {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'config' in value ||
    'workspaceFetcher' in value ||
    'settingsRepo' in value ||
    'apiKeysRepo' in value ||
    'healthChecks' in value
  );
}

export function buildApp(optionsOrAuth?: BuildAppOptions | Partial<AuthConfig>): FastifyInstance {
  const options: BuildAppOptions = isBuildAppOptions(optionsOrAuth)
    ? optionsOrAuth
    : { config: optionsOrAuth ? { auth: optionsOrAuth } : undefined };

  const config = resolveAppConfig(options.config);
  const app = Fastify({ logger: false });
  const verifier = new JwtVerifier(config.auth);
  const workspaceClient = new WorkspaceAccessClient({
    omniCoreUrl: config.omniCoreUrl,
    oidcIssuer: config.auth.issuer,
    serviceTokenSecret: config.omniFlowsServiceTokenSecret,
    cacheSeconds: config.workspaceAccessCacheSeconds,
    fetcher: options.workspaceFetcher,
  });

  async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) {
      await reply.code(401).send({ error: 'unauthorized', message: 'Missing bearer token' });
      return;
    }
    try {
      request.actor = await verifier.verify(header.slice(7).trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid token';
      if (err instanceof ForbiddenError) {
        await reply.code(403).send({ error: 'forbidden', message });
        return;
      }
      await reply.code(401).send({ error: 'unauthorized', message });
    }
  }

  function requireRole(minimumRole: OmniRole) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      await authenticate(request, reply);
      if (reply.sent || !request.actor) return;
      if (!hasMinimumRole(request.actor.role, minimumRole)) {
        await reply.code(403).send({
          error: 'forbidden',
          message: `Requires at least '${minimumRole}' role`,
        });
      }
    };
  }

  function requireWorkspaceRole(minimumRole: OmniRole) {
    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      await authenticate(request, reply);
      if (reply.sent || !request.actor) return;

      let workspaceId: number;
      try {
        workspaceId = parseWorkspaceId(request.headers['x-omni-workspace-id']);
      } catch (err) {
        if (err instanceof WorkspaceHttpError) {
          await reply.code(err.statusCode).send({ error: err.errorCode, message: err.message });
          return;
        }
        throw err;
      }

      let resolved: WorkspaceActor | null;
      try {
        resolved = await workspaceClient.resolve(request.actor, workspaceId);
      } catch (err) {
        if (err instanceof WorkspaceHttpError) {
          await reply.code(err.statusCode).send({ error: err.errorCode, message: err.message });
          return;
        }
        throw err;
      }

      if (!resolved) {
        await reply.code(403).send({
          error: 'forbidden',
          message: 'Access to requested workspace denied',
        });
        return;
      }

      if (!hasMinimumRole(resolved.role, minimumRole)) {
        await reply.code(403).send({
          error: 'forbidden',
          message: `Requires at least '${minimumRole}' role`,
        });
        return;
      }

      request.workspaceActor = resolved;
    };
  }

  app.get('/health', async (_request, reply) => {
    const dbCheck = options.healthChecks?.database;
    const redisCheck = options.healthChecks?.redis;
    const [dbOk, redisOk] = await Promise.all([
      dbCheck ? dbCheck().catch(() => false) : Promise.resolve(true),
      redisCheck ? redisCheck().catch(() => false) : Promise.resolve(true),
    ]);
    const healthy = dbOk && redisOk;
    const payload = {
      status: healthy ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      timestamp: new Date().toISOString(),
      checks: {
        database: dbCheck ? (dbOk ? 'ok' : 'error') : 'skipped',
        redis: redisCheck ? (redisOk ? 'ok' : 'error') : 'skipped',
      },
    };
    return reply.code(healthy ? 200 : 503).send(payload);
  });

  app.get('/v1/info', { preHandler: authenticate }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_email: request.actor?.email,
    actor_role: request.actor?.role,
  }));

  app.get('/v1/admin/status', { preHandler: requireRole('admin') }, async (request) => ({
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: 'omni_flows',
    actor_role: request.actor?.role,
  }));

  app.get('/v1/settings', { preHandler: requireWorkspaceRole('admin') }, async (request, reply) => {
    if (!options.settingsRepo) {
      return reply
        .code(503)
        .send({ error: 'service_unavailable', message: 'Database not configured' });
    }
    const accountId = request.workspaceActor!.accountId;
    const existing = await options.settingsRepo.getByAccount(accountId);
    return {
      account_id: accountId,
      intent_confidence_threshold: existing?.intentConfidenceThreshold ?? DEFAULT_INTENT_THRESHOLD,
      handover_timeout_sec: existing?.handoverTimeoutSec ?? DEFAULT_HANDOVER_TIMEOUT_SEC,
      language_detection: existing?.languageDetection ?? false,
    };
  });

  app.put('/v1/settings', { preHandler: requireWorkspaceRole('admin') }, async (request, reply) => {
    if (!options.settingsRepo) {
      return reply
        .code(503)
        .send({ error: 'service_unavailable', message: 'Database not configured' });
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const threshold = body['intent_confidence_threshold'];
    const handoverTimeout = body['handover_timeout_sec'];
    const languageDetection = body['language_detection'];

    if (
      typeof threshold !== 'number' ||
      !Number.isInteger(threshold) ||
      threshold < 0 ||
      threshold > 100
    ) {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: 'intent_confidence_threshold must be an integer between 0 and 100',
      });
    }
    if (
      typeof handoverTimeout !== 'number' ||
      !Number.isInteger(handoverTimeout) ||
      handoverTimeout < 0 ||
      handoverTimeout > MAX_PG_INT4
    ) {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: `handover_timeout_sec must be an integer between 0 and ${MAX_PG_INT4}`,
      });
    }
    if (typeof languageDetection !== 'boolean') {
      return reply.code(422).send({
        error: 'unprocessable_entity',
        message: 'language_detection must be a boolean',
      });
    }

    const accountId = request.workspaceActor!.accountId;
    const saved = await options.settingsRepo.upsert({
      accountId,
      intentConfidenceThreshold: threshold,
      handoverTimeoutSec: handoverTimeout,
      languageDetection,
    });
    return {
      account_id: saved.accountId,
      intent_confidence_threshold: saved.intentConfidenceThreshold,
      handover_timeout_sec: saved.handoverTimeoutSec,
      language_detection: saved.languageDetection,
    };
  });

  app.get('/v1/api-keys', { preHandler: requireWorkspaceRole('admin') }, async (request, reply) => {
    if (!options.apiKeysRepo) {
      return reply
        .code(503)
        .send({ error: 'service_unavailable', message: 'Database not configured' });
    }
    const accountId = request.workspaceActor!.accountId;
    const records = await options.apiKeysRepo.listByAccount(accountId);
    return {
      items: records.map((row) => ({
        id: row.id,
        key_prefix: row.keyPrefix,
        created_by: row.createdBy,
        created_at: row.createdAt,
        last_used_at: row.lastUsedAt,
      })),
      total: records.length,
    };
  });

  app.post('/v1/api-keys', { preHandler: requireWorkspaceRole('admin') }, async (request, reply) => {
    if (!options.apiKeysRepo) {
      return reply
        .code(503)
        .send({ error: 'service_unavailable', message: 'Database not configured' });
    }
    const actor = request.workspaceActor!;
    const rawKey = `fxk_${randomBytes(32).toString('base64url')}`;
    const keyHash = createHash('sha256').update(rawKey, 'utf8').digest('hex');
    const keyPrefix = rawKey.slice(0, 8);
    const secretEnc = encryptString(rawKey, config.secretsKey);

    const created = await options.apiKeysRepo.create({
      accountId: actor.accountId,
      keyHash,
      keyPrefix,
      secretEnc,
      createdBy: actor.userId,
    });

    return reply.code(201).send({
      id: created.id,
      key: rawKey,
      key_prefix: created.keyPrefix,
      created_by: created.createdBy,
      created_at: created.createdAt,
    });
  });

  app.delete<{ Params: { id: string } }>(
    '/v1/api-keys/:id',
    { preHandler: requireWorkspaceRole('admin') },
    async (request, reply) => {
      if (!options.apiKeysRepo) {
        return reply
          .code(503)
          .send({ error: 'service_unavailable', message: 'Database not configured' });
      }
      if (!POSITIVE_ID_RE.test(request.params.id)) {
        return reply.code(400).send({ error: 'bad_request', message: 'Invalid API key id' });
      }
      const id = Number(request.params.id);
      const deleted = await options.apiKeysRepo.deleteByIdAndAccount(
        id,
        request.workspaceActor!.accountId,
      );
      if (!deleted) {
        return reply.code(404).send({ error: 'not_found', message: 'API key not found' });
      }
      return reply.code(204).send();
    },
  );

  return app;
}
