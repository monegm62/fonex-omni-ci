import { describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import {
  ALLOWED_SERVICES,
  issueServiceToken,
  ServiceTokenError,
  verifyServiceToken,
} from '../src/service-token.js';

const SECRET = 'test-service-token-secret-0123456789';

describe('service-token (HS256 inter-service tokens)', () => {
  it('includes omni-core, omni-ai, and omni-flows in allowed services', () => {
    expect(ALLOWED_SERVICES.has('omni-core')).toBe(true);
    expect(ALLOWED_SERVICES.has('omni-ai')).toBe(true);
    expect(ALLOWED_SERVICES.has('omni-flows')).toBe(true);
  });

  it('issues and verifies a valid token with account_id and extra claims', async () => {
    const token = await issueServiceToken(SECRET, {
      issuer: 'omni-flows',
      audience: 'omni-core',
      accountId: 42,
      extra: { purpose: 'workspace-access' },
    });

    const claims = await verifyServiceToken(token, SECRET, {
      issuer: 'omni-flows',
      audience: 'omni-core',
    });

    expect(claims.iss).toBe('omni-flows');
    expect(claims.aud).toBe('omni-core');
    expect(claims.account_id).toBe(42);
    expect(claims.purpose).toBe('workspace-access');
    expect(claims.exp - claims.iat).toBe(60);
  });

  it('rejects unknown services, missing secret, wrong secret, and invalid account_id', async () => {
    await expect(
      issueServiceToken('', { issuer: 'omni-flows', audience: 'omni-core', accountId: 1 }),
    ).rejects.toThrow(ServiceTokenError);

    await expect(
      issueServiceToken(SECRET, {
        issuer: 'omni-ai',
        audience: 'omni-core',
        accountId: 1,
      }),
    ).rejects.toThrow(/omni-flows/);

    await expect(
      issueServiceToken(SECRET, {
        issuer: 'unknown-svc' as 'omni-flows',
        audience: 'omni-core',
        accountId: 1,
      }),
    ).rejects.toThrow(ServiceTokenError);

    await expect(
      issueServiceToken(SECRET, { issuer: 'omni-flows', audience: 'omni-core', accountId: 0 }),
    ).rejects.toThrow(ServiceTokenError);

    const token = await issueServiceToken(SECRET, {
      issuer: 'omni-flows',
      audience: 'omni-core',
      accountId: 7,
    });

    await expect(
      verifyServiceToken(token, 'wrong-secret', { issuer: 'omni-flows', audience: 'omni-core' }),
    ).rejects.toThrow(ServiceTokenError);

    await expect(
      verifyServiceToken(token, SECRET, { issuer: 'omni-ai', audience: 'omni-core' }),
    ).rejects.toThrow(ServiceTokenError);

    const badAccountToken = await new SignJWT({ account_id: 'not-a-number' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('omni-flows')
      .setAudience('omni-core')
      .setIssuedAt()
      .setExpirationTime('60s')
      .sign(new TextEncoder().encode(SECRET));

    await expect(
      verifyServiceToken(badAccountToken, SECRET, { issuer: 'omni-flows', audience: 'omni-core' }),
    ).rejects.toThrow(ServiceTokenError);
  });
});
