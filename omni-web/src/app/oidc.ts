import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

export interface OidcRuntimeConfig {
  authority: string;
  clientId: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
}

export function getOidcConfig(): OidcRuntimeConfig {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8088';
  return {
    authority:
      import.meta.env.VITE_OIDC_AUTHORITY || `${origin}/auth/realms/fonex-omni`,
    clientId: import.meta.env.VITE_OIDC_CLIENT_ID || 'omni-web',
    redirectUri: `${origin}/app/auth/callback`,
    postLogoutRedirectUri: `${origin}/app/auth/login`,
  };
}

let cachedManager: UserManager | null = null;

export function createOidcUserManager(config: OidcRuntimeConfig = getOidcConfig()): UserManager {
  return new UserManager({
    authority: config.authority,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    post_logout_redirect_uri: config.postLogoutRedirectUri,
    response_type: 'code',
    scope: 'openid profile email',
    automaticSilentRenew: true,
    loadUserInfo: false,
    userStore:
      typeof window !== 'undefined'
        ? new WebStorageStateStore({ store: window.sessionStorage })
        : undefined,
  });
}

export function getOidcManager(): UserManager {
  if (!cachedManager) {
    cachedManager = createOidcUserManager();
  }
  return cachedManager;
}

export function setOidcManagerForTest(manager: UserManager | null): void {
  cachedManager = manager;
}

export type OidcUser = User;
