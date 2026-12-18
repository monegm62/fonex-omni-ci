import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedActor } from '../src/auth.js';
import { verifyServiceToken } from '../src/service-token.js';
import {
  effectiveWorkspaceRole,
  parseWorkspaceId,
  WorkspaceAccessClient,
  WorkspaceHttpError,
} from '../src/workspace.js';

const SECRET = 'test-service-secret-for-workspace-access';
const ISSUER = 'https://auth.example.com/realms/fonex-omni';

const ADMIN_ACTOR: AuthenticatedActor = {
  subject: 'kc-sub-1',
  email: 'admin@demo.local',
  role: 'admin',
};

describe('workspace access client (mirrors omni-ai/app/workspace.py + ADR-0009)', () => {
  it('validates X-Omni-Workspace-Id header strictly', () => {
    expect(parseWorkspaceId('42')).toBe(42);
    expect(() => parseWorkspaceId(undefined)).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId('')).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId('0')).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId('-5')).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId('abc')).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId(['1', '2'])).toThrow(WorkspaceHttpError);
    expect(() => parseWorkspaceId('1234567890123456789')).toThrow(WorkspaceHttpError);
  });

  it('applies ADR-0009 Keycloak role ceiling', () => {
    expect(effectiveWorkspaceRole('admin', 'admin')).toBe('admin');
    expect(effectiveWorkspaceRole('admin', 'supervisor')).toBe('supervisor');
    expect(effectiveWorkspaceRole('admin', 'agent')).toBe('agent');
    expect(effectiveWorkspaceRole('supervisor', 'admin')).toBe('supervisor');
    expect(effectiveWorkspaceRole('agent', 'admin')).toBe('agent');
  });

  it('calls omni-core with HS256 service token and caches granted access for TTL', async () => {
    let capturedAuth = '';
    let capturedUrl = '';
    const fetcher = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
      capturedUrl = url;
      capturedAuth = init?.headers?.['Authorization'] ?? '';
      return {
        status: 200,
        json: async () => ({ account_id: 12, user_id: 99, role: 'admin' }),
      };
    });

    let nowMs = 10_000;
    const client = new WorkspaceAccessClient({
      omniCoreUrl: 'http://omni-core:3000/',
      oidcIssuer: ISSUER,
      serviceTokenSecret: SECRET,
      cacheSeconds: 60,
      fetcher,
      now: () => nowMs,
    });

    const first = await client.resolve(ADMIN_ACTOR, 12);
    expect(first).toEqual({
      accountId: 12,
      userId: 99,
      role: 'admin',
      email: 'admin@demo.local',
    });
    expect(capturedUrl).toBe(
      `http://omni-core:3000/api/omni/internal/v1/workspace-access?iss=${encodeURIComponent(ISSUER)}&sub=kc-sub-1`,
    );
    expect(capturedAuth.startsWith('Bearer ')).toBe(true);
    const claims = await verifyServiceToken(capturedAuth.slice(7), SECRET, {
      issuer: 'omni-flows',
      audience: 'omni-core',
    });
    expect(claims.account_id).toBe(12);

    // Cached hit within TTL
    nowMs += 30_000;
    const second = await client.resolve(ADMIN_ACTOR, 12);
    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Expired after TTL
    nowMs += 31_000;
    await client.resolve(ADMIN_ACTOR, 12);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not cache 404 denials and maps upstream/network errors to 503', async () => {
    const fetcher404 = vi.fn(async () => ({
      status: 404,
      json: async () => ({ error: 'not_found' }),
    }));
    const client404 = new WorkspaceAccessClient({
      omniCoreUrl: 'http://omni-core:3000',
      oidcIssuer: ISSUER,
      serviceTokenSecret: SECRET,
      cacheSeconds: 60,
      fetcher: fetcher404,
    });

    expect(await client404.resolve(ADMIN_ACTOR, 7)).toBeNull();
    expect(await client404.resolve(ADMIN_ACTOR, 7)).toBeNull();
    expect(fetcher404).toHaveBeenCalledTimes(2);

    const client500 = new WorkspaceAccessClient({
      omniCoreUrl: 'http://omni-core:3000',
      oidcIssuer: ISSUER,
      serviceTokenSecret: SECRET,
      cacheSeconds: 60,
      fetcher: async () => ({ status: 500, json: async () => ({}) }),
    });
    await expect(client500.resolve(ADMIN_ACTOR, 7)).rejects.toMatchObject({ statusCode: 503 });

    const clientNetErr = new WorkspaceAccessClient({
      omniCoreUrl: 'http://omni-core:3000',
      oidcIssuer: ISSUER,
      serviceTokenSecret: SECRET,
      cacheSeconds: 60,
      fetcher: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(clientNetErr.resolve(ADMIN_ACTOR, 7)).rejects.toMatchObject({ statusCode: 503 });

    const clientMismatch = new WorkspaceAccessClient({
      omniCoreUrl: 'http://omni-core:3000',
      oidcIssuer: ISSUER,
      serviceTokenSecret: SECRET,
      cacheSeconds: 60,
      fetcher: async () => ({
        status: 200,
        json: async () => ({ account_id: 999, user_id: 1, role: 'admin' }),
      }),
    });
    await expect(clientMismatch.resolve(ADMIN_ACTOR, 7)).rejects.toMatchObject({ statusCode: 503 });
  });
});
