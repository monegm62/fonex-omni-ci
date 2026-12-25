import { describe, expect, it } from 'vitest';
import { ALLOWED_SERVICES, issueServiceToken, ServiceTokenError } from '../src/service-token.js';
import { verifyToken } from './helpers/verify-token.js';

const SECRET = 'test-service-token-secret-0123456789';

describe('service-token (HS256 inter-service tokens)', () => {
  it('includes omni-core, omni-ai, and omni-flows in allowed services', () => {
    expect(ALLOWED_SERVICES.has('omni-core')).toBe(true);
    expect(ALLOWED_SERVICES.has('omni-ai')).toBe(true);
    expect(ALLOWED_SERVICES.has('omni-flows')).toBe(true);
  });

  it('issues a valid token with account_id and extra claims', async () => {
    const token = await issueServiceToken(SECRET, {
      issuer: 'omni-flows',
      audience: 'omni-core',
      accountId: 42,
      extra: { purpose: 'workspace-access', account_id: 999 },
    });

    const claims = await verifyToken(token, SECRET);

    expect(claims.iss).toBe('omni-flows');
    expect(claims.aud).toBe('omni-core');
    expect(claims.account_id).toBe(42);
    expect(claims.purpose).toBe('workspace-access');
    expect(claims.exp! - claims.iat!).toBe(60);
  });

  it('rejects unknown services, missing secret, and invalid account_id', async () => {
    await expect(
      issueServiceToken('', { issuer: 'omni-flows', audience: 'omni-core', accountId: 1 }),
    ).rejects.toThrow(ServiceTokenError);

    await expect(
      issueServiceToken(SECRET, { issuer: 'omni-ai', audience: 'omni-core', accountId: 1 }),
    ).rejects.toThrow(/omni-flows/);

    await expect(
      issueServiceToken(SECRET, {
        issuer: 'omni-flows',
        audience: 'unknown-svc' as 'omni-core',
        accountId: 1,
      }),
    ).rejects.toThrow(ServiceTokenError);

    await expect(
      issueServiceToken(SECRET, { issuer: 'omni-flows', audience: 'omni-core', accountId: 0 }),
    ).rejects.toThrow(ServiceTokenError);
  });
});
