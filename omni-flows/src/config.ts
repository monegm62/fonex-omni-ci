import { resolveAuthConfig, type AuthConfig } from './auth.js';
import { resolveSecretsKey } from './secret-box.js';

/** `off`: user code does not run. `local`: without bubblewrap, for development only. */
export type SandboxMode = 'bwrap' | 'local' | 'off';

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
  workspaceAccessCacheSeconds?: number;
  auth?: Partial<AuthConfig>;
}

const DEV_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/chatwoot_development';
const DEV_REDIS_URL = 'redis://localhost:6379/2';
const DEV_OMNI_CORE_URL = 'http://localhost:3000';
const DEV_OMNI_AI_URL = 'http://localhost:8001';
const DEV_FLOWS_SERVICE_TOKEN_SECRET = 'omni-dev-flows-service-token-secret-0123456789';
const MIN_SERVICE_TOKEN_SECRET_LENGTH = 32;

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
    if (!['', 'off', 'bwrap'].includes(rawSandbox)) {
      throw new Error('OMNI_FLOWS_SANDBOX must be "bwrap" or unset in production');
    }
  }

  const secretsKey = overrides?.secretsKey ?? resolveSecretsKey(env, isProduction);
  // Anything that does not clearly ask for a sandbox runs no code.
  const sandboxMode: SandboxMode = rawSandbox === 'bwrap' || rawSandbox === 'local' ? rawSandbox : 'off';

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
    workspaceAccessCacheSeconds:
      Number.isFinite(cacheSeconds) && cacheSeconds > 0 ? cacheSeconds : 60,
    auth,
  };
}
