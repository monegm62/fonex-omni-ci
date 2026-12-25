import type { AppConfig } from './config.js';
import { issueServiceToken } from './service-token.js';

const PROBE_TIMEOUT_MS = 1_000; // omni-core's own health probe of us gives up after 1.5 s
const CACHE_MS = 10_000;

export type CoreProbeFetcher = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{ status: number; json: () => Promise<unknown> }>;

/**
 * True when omni-core is reachable at OMNI_CORE_URL and accepts our service token: asking for a
 * subject that does not exist must answer its own `404 {error: 'not_found'}`.
 */
export function createCoreCheck(
  config: AppConfig,
  fetcher: CoreProbeFetcher = (url, init) => fetch(url, { ...init, redirect: 'error' }),
  now: () => number = Date.now,
): () => Promise<boolean> {
  let cached: { until: number; ok: boolean } | undefined;

  async function probe(): Promise<boolean> {
    try {
      const token = await issueServiceToken(config.omniFlowsServiceTokenSecret, {
        audience: 'omni-core',
        accountId: 1,
      });
      const query = new URLSearchParams({ iss: config.auth.issuer, sub: 'omni-flows-health' });
      const response = await fetcher(
        `${config.omniCoreUrl.replace(/\/+$/, '')}/api/omni/internal/v1/workspace-access?${query}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        },
      );
      const body = (await response.json()) as { error?: unknown } | null;
      // Workspace 1 may be a suspended company: that answer also proves our token was accepted.
      return response.status === 404 && (body?.error === 'not_found' || body?.error === 'workspace_suspended');
    } catch {
      return false;
    }
  }

  return async () => {
    if (!cached || cached.until <= now()) {
      cached = { until: now() + CACHE_MS, ok: await probe() };
    }
    return cached.ok;
  };
}

/** False when either secret is missing and the service would run on a built-in dev value. */
export function secretsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const set = (name: string) => (env[name] ?? '').trim() !== '';
  return (
    set('OMNI_FLOWS_SERVICE_TOKEN_SECRET') &&
    (set('OMNI_SECRETS_KEY_FILE') || set('OMNI_SECRETS_KEY'))
  );
}
