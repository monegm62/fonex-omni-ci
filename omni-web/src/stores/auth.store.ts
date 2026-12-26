import { create } from 'zustand';
import {
  ApiError,
  OmniApiClient,
  type OmniUserProfile,
  type OmniWorkspaceSummary,
  type MeResponse,
} from '@/app/api';
import { getOidcManager } from '@/app/oidc';
import { afterSignInPath } from '@/app/navigation';
import { i18n, setAppLocale, type SupportedLocale } from '@/app/i18n';
import { applyBrandTokens, DEFAULT_BRANDING, type WorkspaceBranding } from '@/design-system/branding';
import type { OmniRole } from '@/app/navigation';
import { resetAllFeatureStores } from '@/stores/resetAllStores';

const WORKSPACE_STORAGE_KEY = 'fonex_omni_workspace_id';

function loadSavedWorkspaceId(): number | null {
  if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
    return null;
  }
  const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface AuthState {
  api: OmniApiClient;
  accessToken: string | null;
  user: OmniUserProfile | null;
  role: OmniRole | null;
  permissions: Record<string, boolean>;
  activeWorkspace: OmniWorkspaceSummary | null;
  workspaces: OmniWorkspaceSummary[];
  branding: WorkspaceBranding;
  selectedWorkspaceId: number | null;
  installationOwner: boolean;
  maintenance: MeResponse['maintenance'];
  subscription: MeResponse['subscription'];
  licence: MeResponse['licence'];
  supportUrl: string | null;
  initialized: boolean;
  loading: boolean;
  error: string | null;
  isAuthenticated: boolean;
  initialize: () => Promise<void>;
  hydrateFromApi: () => Promise<void>;
  loginWithKeycloak: (returnTo?: string) => Promise<void>;
  /** Resolves to the page to open: the one asked for before the sign-in, or the role's start page. */
  completeOidcCallback: () => Promise<string>;
  selectWorkspace: (workspaceId: number) => Promise<void>;
  updateLanguage: (locale: SupportedLocale) => Promise<void>;
  updateBranding: (nextBranding: WorkspaceBranding) => Promise<void>;
  logout: () => Promise<void>;
  reset: () => void;
}

let inFlightInitialize: Promise<void> | null = null;
// An OIDC authorization code can be exchanged only once (Keycloak answers "code already used").
// React StrictMode mounts the callback view twice in development, so a second call while the
// first exchange is still running must share it instead of exchanging the code again.
let inFlightCallback: Promise<string> | null = null;
// One authorization request per visit of the login route (StrictMode mounts it twice in dev).
let inFlightLogin: Promise<void> | null = null;
// While signing out, the page on screen belongs to the user who leaves: never return to it.
let signingOut = false;

export const useAuthStore = create<AuthState>((set, get) => {
  const api = new OmniApiClient({
    getToken: () => get().accessToken,
    getWorkspaceId: () => get().selectedWorkspaceId,
  });

  return {
    api,
    accessToken: null,
    user: null,
    role: 'agent',
    permissions: {},
    activeWorkspace: null,
    workspaces: [],
    branding: { ...DEFAULT_BRANDING },
    selectedWorkspaceId: loadSavedWorkspaceId(),
    installationOwner: false,
    maintenance: null,
    subscription: null,
    licence: null,
    supportUrl: null,
    initialized: false,
    loading: false,
    error: null,
    isAuthenticated: false,

    hydrateFromApi: async () => {
      const signedIn = Boolean(get().accessToken);
      let asked = get().selectedWorkspaceId;
      const me = await get().api.getMe().catch((err: unknown) => {
        const { user, selectedWorkspaceId } = get();
        const signingIn = !user && selectedWorkspaceId !== null;
        if (!signingIn || !(err instanceof ApiError) || err.status !== 403) throw err;
        // This browser remembers a workspace the person is not in (any more): ask without it.
        window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
        set({ selectedWorkspaceId: null });
        asked = null;
        return get().api.getMe();
      });
      // Another workspace was chosen meanwhile, or the person signed out: this answer is about the past.
      if (get().selectedWorkspaceId !== asked || (signedIn && !get().accessToken)) return;
      // A remembered workspace that was suspended is not asked for again.
      const remembered = get().selectedWorkspaceId;
      const stopped = me.workspaces.some((w) => w.id === remembered && w.status && w.status !== 'active');
      const nextWorkspaceId = me.active_workspace?.id ?? (stopped ? null : remembered);
      if (me.active_workspace && typeof window !== 'undefined') {
        window.localStorage.setItem(WORKSPACE_STORAGE_KEY, String(me.active_workspace.id));
      }

      set((s) => ({
        user: me.user,
        role: me.role,
        permissions: me.permissions,
        activeWorkspace: me.active_workspace,
        workspaces: me.workspaces,
        branding: me.branding,
        selectedWorkspaceId: nextWorkspaceId,
        isAuthenticated: Boolean(s.accessToken && me.user),
        installationOwner: Boolean(me.installation_owner),
        maintenance: me.maintenance ?? null,
        subscription: me.subscription ?? null,
        licence: me.licence ?? null,
        supportUrl: me.support_url ?? null,
      }));

      applyBrandTokens(me.branding);
      if (me.user.preferred_locale === 'ar' || me.user.preferred_locale === 'en') {
        setAppLocale(me.user.preferred_locale);
      }
    },

    initialize: async () => {
      if (get().initialized) return;
      if (inFlightInitialize) return inFlightInitialize;

      inFlightInitialize = (async () => {
        set({ loading: true, error: null });
        try {
          const oidcUser = await getOidcManager().getUser();
          if (oidcUser && !oidcUser.expired && oidcUser.access_token) {
            set({ accessToken: oidcUser.access_token });
            await get().hydrateFromApi();
          }
        } catch (err) {
          set({
            error: err instanceof Error ? err.message : 'Session initialization failed',
            accessToken: null,
            user: null,
            isAuthenticated: false,
          });
        } finally {
          set({ loading: false, initialized: true });
          inFlightInitialize = null;
        }
      })();

      return inFlightInitialize;
    },

    loginWithKeycloak: (returnTo) => {
      if (inFlightLogin) return inFlightLogin;
      // Keycloak's login page opens in the language the user already picked in our UI.
      const uiLocale: SupportedLocale = i18n.language === 'ar' ? 'ar' : 'en';
      // 'replace': Keycloak takes this route's place in history, so Back from Keycloak does not
      // land on a "redirecting" page that is no longer redirecting.
      // Clear the slot only if it is still ours: reset() may have handed it to a newer request.
      const login: Promise<void> = getOidcManager()
        .signinRedirect({
          ui_locales: uiLocale,
          redirectMethod: 'replace',
          ...(returnTo && !signingOut ? { state: { returnTo } } : {}),
        })
        .finally(() => {
          if (inFlightLogin === login) inFlightLogin = null;
        });
      inFlightLogin = login;
      return login;
    },

    completeOidcCallback: () => {
      if (inFlightCallback) return inFlightCallback;
      const run = async (): Promise<string> => {
        set({ loading: true, error: null });
        try {
          const oidcUser = await getOidcManager().signinRedirectCallback();
          set({ accessToken: oidcUser.access_token });
          const remembered = get().selectedWorkspaceId;
          await get().hydrateFromApi();
          set({ initialized: true });
          // Only a path inside the app: never another site.
          const returnTo = (oidcUser.state as { returnTo?: unknown } | undefined)?.returnTo;
          const inApp = typeof returnTo === 'string' && /^\/(?![/\\])/.test(returnTo);
          if (inApp && returnTo !== '/home') return returnTo;
          const invited = await get()
            .api.listMyInvitations('pending')
            .then((res) => Boolean(res.invitations?.length))
            .catch(() => false);
          const active = get().workspaces.filter((w) => !w.status || w.status === 'active');
          return afterSignInPath({
            role: get().role,
            invited,
            owner: get().installationOwner,
            workspaces: active.length || (get().activeWorkspace ? 1 : 0),
            remembered: active.some((w) => w.id === remembered),
          });
        } catch (err) {
          set({ error: err instanceof Error ? err.message : 'OIDC callback failed' });
          throw err;
        } finally {
          set({ loading: false });
        }
      };
      // Clear the slot only if it is still ours: reset() may have handed it to a newer exchange.
      const callback: Promise<string> = run().finally(() => {
        if (inFlightCallback === callback) inFlightCallback = null;
      });
      inFlightCallback = callback;
      return callback;
    },

    selectWorkspace: async (workspaceId: number) => {
      set({ selectedWorkspaceId: workspaceId });
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(WORKSPACE_STORAGE_KEY, String(workspaceId));
      }
      resetAllFeatureStores();
      await get().hydrateFromApi();
    },

    updateLanguage: async (locale: SupportedLocale) => {
      setAppLocale(locale);
      const currentUser = get().user;
      if (currentUser) {
        set({ user: { ...currentUser, preferred_locale: locale } });
      }
      if (get().accessToken) {
        await get().api.updatePreferences(locale);
      }
    },

    updateBranding: async (nextBranding: WorkspaceBranding) => {
      const ws = get().activeWorkspace;
      if (!ws) return;
      const res = await get().api.updateWorkspaceBranding(ws.id, nextBranding);
      set({ branding: res.branding });
      applyBrandTokens(res.branding);
    },

    logout: async () => {
      signingOut = true;
      try {
        if (get().accessToken) {
          await get().api.logout();
        }
      } catch {
        // Proceed with local & Keycloak logout even if audit endpoint fails
      }

      resetAllFeatureStores();
      set({
        accessToken: null,
        user: null,
        role: 'agent',
        permissions: {},
        activeWorkspace: null,
        workspaces: [],
        installationOwner: false,
        maintenance: null,
        subscription: null,
        licence: null,
        supportUrl: null,
        isAuthenticated: false,
      });

      try {
        await getOidcManager().signoutRedirect();
      } catch {
        await getOidcManager().removeUser();
      } finally {
        signingOut = false;
      }
    },

    reset: () => {
      signingOut = false;
      inFlightInitialize = null;
      inFlightCallback = null;
      inFlightLogin = null;
      set({
        accessToken: null,
        user: null,
        role: 'agent',
        permissions: {},
        activeWorkspace: null,
        workspaces: [],
        branding: { ...DEFAULT_BRANDING },
        selectedWorkspaceId: loadSavedWorkspaceId(),
        installationOwner: false,
        maintenance: null,
        subscription: null,
        licence: null,
        supportUrl: null,
        initialized: false,
        loading: false,
        error: null,
        isAuthenticated: false,
      });
    },
  };
});
