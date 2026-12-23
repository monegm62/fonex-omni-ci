import type { AuthenticatedActor, OmniRole } from './auth.js';
import { issueServiceToken } from './service-token.js';

/**
 * Resolves a browser caller's workspace membership and role via omni-core's
 * internal workspace-access API, mirroring omni-ai/app/workspace.py and
 * applying the ADR-0009 Keycloak role ceiling.
 */

const WORKSPACE_ID_RE = /^[0-9]{1,18}$/;
const MAX_CACHE_ENTRIES = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;

const ROLE_RANK: Record<OmniRole, number> = {
  agent: 1,
  supervisor: 2,
  admin: 3,
};

export interface WorkspaceActor {
  accountId: number;
  userId: number;
  role: OmniRole;
  email: string;
}

export class WorkspaceHttpError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;

  constructor(statusCode: number, errorCode: string, message: string) {
    super(message);
    this.name = 'WorkspaceHttpError';
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}

export function parseWorkspaceId(raw: string | string[] | undefined): number {
  if (Array.isArray(raw)) {
    throw new WorkspaceHttpError(400, 'bad_request', 'X-Omni-Workspace-Id header is required');
  }
  if (!raw || !WORKSPACE_ID_RE.test(raw)) {
    throw new WorkspaceHttpError(400, 'bad_request', 'X-Omni-Workspace-Id header is required');
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new WorkspaceHttpError(400, 'bad_request', 'X-Omni-Workspace-Id header is required');
  }
  return parsed;
}

function isOmniRole(value: unknown): value is OmniRole {
  return value === 'admin' || value === 'supervisor' || value === 'agent';
}

/**
 * ADR-0009 Amendment (2026-12-18): effective role is the lower of the
 * workspace membership role and the caller's current Keycloak role.
 */
export function effectiveWorkspaceRole(
  workspaceRole: OmniRole,
  keycloakRole: OmniRole,
): OmniRole {
  return ROLE_RANK[workspaceRole] <= ROLE_RANK[keycloakRole] ? workspaceRole : keycloakRole;
}

export interface WorkspaceAccessFetchResponse {
  status: number;
  json: () => Promise<unknown>;
}

export type WorkspaceAccessFetcher = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<WorkspaceAccessFetchResponse>;

export interface WorkspaceAccessClientOptions {
  omniCoreUrl: string;
  oidcIssuer: string;
  serviceTokenSecret: string;
  cacheSeconds?: number;
  fetcher?: WorkspaceAccessFetcher;
  now?: () => number;
}

export class WorkspaceAccessClient {
  private readonly omniCoreUrl: string;
  private readonly oidcIssuer: string;
  private readonly serviceTokenSecret: string;
  private readonly cacheMs: number;
  private readonly fetcher: WorkspaceAccessFetcher;
  private readonly now: () => number;
  private readonly cache = new Map<string, { expiresAt: number; actor: WorkspaceActor }>();

  // Counts announced changes, so a lookup that was in flight is not cached.
  private generation = 0;

  constructor(options: WorkspaceAccessClientOptions) {
    this.omniCoreUrl = options.omniCoreUrl.replace(/\/+$/, '');
    this.oidcIssuer = options.oidcIssuer;
    this.serviceTokenSecret = options.serviceTokenSecret;
    this.cacheMs = (options.cacheSeconds ?? 60) * 1000;
    this.now = options.now ?? (() => Date.now());
    this.fetcher =
      options.fetcher ??
      (async (url, init) => {
        const res = await fetch(url, { ...init, redirect: 'error' });
        return {
          status: res.status,
          json: () => res.json(),
        };
      });
  }

  invalidate(accountId: number, userId: number): void {
    this.generation += 1;
    for (const [key, { actor }] of this.cache) {
      if (actor.accountId === accountId && actor.userId === userId) {
        this.cache.delete(key);
      }
    }
  }

  clear(): void {
    this.generation += 1;
    this.cache.clear();
  }

  async resolve(actor: AuthenticatedActor, workspaceId: number): Promise<WorkspaceActor | null> {
    const cacheKey = `${actor.subject}:${workspaceId}`;
    const currentMs = this.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > currentMs) {
      return {
        ...cached.actor,
        role: effectiveWorkspaceRole(cached.actor.role, actor.role),
      };
    }

    const generation = this.generation;
    const fetched = await this.fetchAccess(actor, workspaceId);
    if (fetched === null) {
      this.cache.delete(cacheKey);
      return null;
    }

    if (generation !== this.generation) {
      return { ...fetched, role: effectiveWorkspaceRole(fetched.role, actor.role) };
    }

    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of this.cache.entries()) {
        if (v.expiresAt <= currentMs) {
          this.cache.delete(k);
        }
      }
      if (this.cache.size >= MAX_CACHE_ENTRIES) {
        this.cache.clear();
      }
    }

    this.cache.set(cacheKey, {
      expiresAt: currentMs + this.cacheMs,
      actor: fetched,
    });

    return {
      ...fetched,
      role: effectiveWorkspaceRole(fetched.role, actor.role),
    };
  }

  private async fetchAccess(
    actor: AuthenticatedActor,
    workspaceId: number,
  ): Promise<WorkspaceActor | null> {
    const token = await issueServiceToken(this.serviceTokenSecret, {
      issuer: 'omni-flows',
      audience: 'omni-core',
      accountId: workspaceId,
    });

    const params = new URLSearchParams({
      iss: this.oidcIssuer,
      sub: actor.subject,
    });
    const url = `${this.omniCoreUrl}/api/omni/internal/v1/workspace-access?${params.toString()}`;

    let response: WorkspaceAccessFetchResponse;
    try {
      response = await this.fetcher(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new WorkspaceHttpError(503, 'service_unavailable', 'Workspace service unavailable');
    }

    if (response.status === 404) {
      return null;
    }
    if (response.status !== 200) {
      throw new WorkspaceHttpError(503, 'service_unavailable', 'Workspace service unavailable');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new WorkspaceHttpError(503, 'service_unavailable', 'Workspace service unavailable');
    }

    if (typeof body !== 'object' || body === null) {
      throw new WorkspaceHttpError(503, 'service_unavailable', 'Workspace service unavailable');
    }

    const record = body as Record<string, unknown>;
    const accountId = Number(record['account_id']);
    const userId = Number(record['user_id']);
    const role = record['role'];

    if (
      !Number.isSafeInteger(accountId) ||
      accountId !== workspaceId ||
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !(isOmniRole(role) || role === 'collaborator')
    ) {
      throw new WorkspaceHttpError(503, 'service_unavailable', 'Workspace service unavailable');
    }
    // A Collaborator has no rights in this service (Phase 11 design §6): as a non-member.
    if (role === 'collaborator') {
      return null;
    }

    return {
      accountId,
      userId,
      role,
      email: actor.email,
    };
  }
}
