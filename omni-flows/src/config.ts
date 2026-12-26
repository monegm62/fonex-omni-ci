import { resolveAuthConfig, type AuthConfig } from './auth.js';
import { resolveSecretsKey } from './secret-box.js';

/**
 * `off`: user code does not run. `container`: in the sandbox container of the server's compose file. `bwrap`: in
 * bubblewrap, where the service may use it (not inside Docker). `local`: in neither, for development only.
 */
export type SandboxMode = 'container' | 'bwrap' | 'local' | 'off';

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  omniCoreUrl: string;
  omniAiUrl: string;
  omniFlowsServiceTokenSecret: string;
  secretsKey: Buffer;
  sandboxMode: SandboxMode;
  /** The sandbox container's socket. */
  sandboxSocket: string;
  workspaceAccessCacheSeconds: number;
  auth: AuthConfig;
}

export interface AppConfigOverrides {
  nodeEnv?: string;
  port?: number;
  databaseUrl?: string;
  redisUrl?: string;
  omniCoreUrl?: string;
  omniAiUrl?: string;
  omniFlowsServiceTokenSecret?: string;
  secretsKey?: Buffer;
  sandboxMode?: SandboxMode;
  sandboxSocket?: string;
  workspaceAccessCacheSeconds?: number;
  auth?: Partial<AuthConfig>;
}

const DEV_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/chatwoot_development';
const DEV_REDIS_URL = 'redis://localhost:6379/2';
const DEV_OMNI_CORE_URL = 'http://localhost:3000';
const DEV_OMNI_AI_URL = 'http://localhost:8001';
const DEV_FLOWS_SERVICE_TOKEN_SECRET = 'omni-dev-flows-service-token-secret-0123456789';
const MIN_SERVICE_TOKEN_SECRET_LENGTH = 32;

/** More would not serve one server: each has its own database connections and code workers. */
const MAX_PROCESSES = 16;

/** OMNI_FLOWS_PROCESSES; anything that is not a number from 1 to 16 stops the start. */
export function processCount(env: NodeJS.ProcessEnv = process.env): number {
  const text = (env.OMNI_FLOWS_PROCESSES ?? '').trim() || '1';
  const count = Number(text);
  if (!Number.isInteger(count) || count < 1 || count > MAX_PROCESSES) {
    throw new Error(`OMNI_FLOWS_PROCESSES must be a whole number from 1 to ${MAX_PROCESSES}`);
  }
  return count;
}

/** What one of the processes may use of a limit of the whole service; at least one. */
export const shareOf = (limit: number, env?: NodeJS.ProcessEnv) => Math.max(1, Math.floor(limit / processCount(env)));

export function resolveAppConfig(
  overrides?: AppConfigOverrides,
  env: NodeJS.ProcessEnv = process.env,
): AppConfig {
  const nodeEnv = (overrides?.nodeEnv ?? env.NODE_ENV ?? 'development').trim().toLowerCase();
  const isProduction = nodeEnv === 'production';

  const auth = resolveAuthConfig(overrides?.auth, { ...env, NODE_ENV: nodeEnv });
  const databaseUrl = (overrides?.databaseUrl ?? env.DATABASE_URL ?? '').trim();
  const redisUrl = (overrides?.redisUrl ?? env.REDIS_URL ?? '').trim();
  const omniCoreUrl = (overrides?.omniCoreUrl ?? env.OMNI_CORE_URL ?? '').trim();
  const omniAiUrl = (overrides?.omniAiUrl ?? env.OMNI_AI_URL ?? '').trim();
  const omniFlowsServiceTokenSecret = (
    overrides?.omniFlowsServiceTokenSecret ??
    env.OMNI_FLOWS_SERVICE_TOKEN_SECRET ??
    ''
  ).trim();
  const rawSandbox = (overrides?.sandboxMode ?? env.OMNI_FLOWS_SANDBOX ?? '').trim().toLowerCase();

  const port = overrides?.port ?? Number(env.PORT ?? 8002);
  const cacheSeconds =
    overrides?.workspaceAccessCacheSeconds ??
    Number(env.OMNI_WORKSPACE_ACCESS_CACHE_SECONDS ?? 60);

  if (isProduction) {
    const missing: string[] = [];
    if (!databaseUrl) missing.push('DATABASE_URL');
    if (!redisUrl) missing.push('REDIS_URL');
    if (!omniCoreUrl) missing.push('OMNI_CORE_URL');
    if (!omniAiUrl) missing.push('OMNI_AI_URL');
    if (!omniFlowsServiceTokenSecret) missing.push('OMNI_FLOWS_SERVICE_TOKEN_SECRET');
    if (missing.length > 0) {
      throw new Error(`Missing required env vars in production: ${missing.join(', ')}`);
    }
    if (omniFlowsServiceTokenSecret.length < MIN_SERVICE_TOKEN_SECRET_LENGTH) {
      throw new Error(
        `OMNI_FLOWS_SERVICE_TOKEN_SECRET must be at least ${MIN_SERVICE_TOKEN_SECRET_LENGTH} characters in production`,
      );
    }
    try {
      const parsedCore = new URL(omniCoreUrl);
      if (parsedCore.protocol !== 'http:' && parsedCore.protocol !== 'https:') {
        throw new Error('OMNI_CORE_URL must use http or https');
      }
    } catch {
      throw new Error('OMNI_CORE_URL must be a valid http(s) URL in production');
    }
    if (!/^https?:\/\//.test(omniAiUrl) || !URL.canParse(omniAiUrl)) {
      throw new Error('OMNI_AI_URL must be a valid http(s) URL in production');
    }
    if (!['', 'off', 'bwrap', 'container'].includes(rawSandbox)) {
      throw new Error('OMNI_FLOWS_SANDBOX must be "container", "bwrap" or unset in production');
    }
  }

  const secretsKey = overrides?.secretsKey ?? resolveSecretsKey(env, isProduction);
  // Anything that does not clearly ask for a sandbox runs no code.
  const sandboxMode = (['container', 'bwrap', 'local'] as const).find((mode) => mode === rawSandbox) ?? 'off';

  return {
    nodeEnv,
    isProduction,
    port: Number.isFinite(port) && port > 0 ? port : 8002,
    databaseUrl: databaseUrl || DEV_DATABASE_URL,
    redisUrl: redisUrl || DEV_REDIS_URL,
    omniCoreUrl: omniCoreUrl || DEV_OMNI_CORE_URL,
    omniAiUrl: omniAiUrl || DEV_OMNI_AI_URL,
    omniFlowsServiceTokenSecret: omniFlowsServiceTokenSecret || DEV_FLOWS_SERVICE_TOKEN_SECRET,
    secretsKey,
    sandboxMode,
    sandboxSocket: overrides?.sandboxSocket ?? (env.OMNI_FLOWS_SANDBOX_SOCKET || '/run/omni-code/code.sock'),
    workspaceAccessCacheSeconds:
      Number.isFinite(cacheSeconds) && cacheSeconds > 0 ? cacheSeconds : 60,
    auth,
  };
}
