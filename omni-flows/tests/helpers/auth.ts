import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp, type BuildAppOptions } from '../../src/app.js';
import type { AuditEntry } from '../../src/audit.js';
import type { OmniRole } from '../../src/auth.js';
import type { WorkspaceAccessFetcher } from '../../src/workspace.js';

/**
 * An app whose Keycloak and omni-core are local fakes. The caller's token subject is
 * `<role>@<workspace>`, so one app serves several workspaces and roles.
 */
export async function setupApp(options: BuildAppOptions = {}) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-kid';

  const workspaceFetcher: WorkspaceAccessFetcher = async (url) => {
    const [role, account] = (new URL(url).searchParams.get('sub') ?? '').split('@');
    return {
      status: 200,
      json: async () => ({ account_id: Number(account), user_id: 100 + Number(account), role }),
    };
  };

  // What omni-core's audit endpoint received.
  const audited: AuditEntry[] = [];

  const app = buildApp({
    workspaceFetcher,
    audit: {
      fetcher: async (_url, init) => {
        audited.push(JSON.parse(init.body) as AuditEntry);
        return { status: 201 };
      },
    },
    ...options,
    config: { ...options.config, auth: { keyResolver: createLocalJWKSet({ keys: [jwk] }) } },
  });

  const headersFor = async (role: OmniRole = 'admin', account = 1) => {
    const token = await new SignJWT({
      sub: `${role}@${account}`,
      azp: 'omni-web',
      email: `${role}@demo.local`,
      email_verified: true,
      omni_roles: [`omni_${role}`],
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-kid' })
      .setIssuer('http://localhost:8088/auth/realms/fonex-omni')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
    return { authorization: `Bearer ${token}`, 'x-omni-workspace-id': String(account) };
  };

  return { app, headersFor, audited };
}
