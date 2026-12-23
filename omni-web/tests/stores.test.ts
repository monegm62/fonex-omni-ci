import { describe, expect, it, vi, beforeEach } from 'vitest';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { setOidcManagerForTest } from '@/app/oidc';
import { ApiError } from '@/app/api';
import type { UserManager } from 'oidc-client-ts';

const MOCK_ME = {
  user: {
    id: 1,
    chatwoot_user_id: 101,
    name: 'Admin Demo',
    email: 'admin@demo.local',
    initials: 'AD',
    role: 'admin' as const,
    preferred_locale: 'en' as const,
  },
  role: 'admin' as const,
  permissions: { home: true, setup: true, organization: true },
  active_workspace: { id: 1, name: 'Acme Demo', website: 'https://acme.demo.local' },
  workspaces: [{ id: 1, name: 'Acme Demo', role: 'admin' as const }],
  branding: {
    product_name: 'Fonex Omni',
    primary_color: '#0C646E',
    primary_dark_color: '#0B464B',
    accent_color: '#1AB296',
  },
};

describe('Auth & UI Stores + OIDC integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('initializes from active OIDC user and hydrates profile from /api/omni/v1/me', async () => {
    const fakeManager = {
      getUser: vi.fn().mockResolvedValue({ access_token: 'jwt-abc', expired: false }),
      signinRedirect: vi.fn().mockResolvedValue(undefined),
      signinRedirectCallback: vi.fn().mockResolvedValue({ access_token: 'jwt-cb' }),
      signoutRedirect: vi.fn().mockResolvedValue(undefined),
      removeUser: vi.fn().mockResolvedValue(undefined),
    } as unknown as UserManager;
    setOidcManagerForTest(fakeManager);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(MOCK_ME), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await useAuthStore.getState().initialize();

    const auth = useAuthStore.getState();
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.user?.chatwoot_user_id).toBe(101);
    expect(auth.activeWorkspace?.name).toBe('Acme Demo');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await auth.loginWithKeycloak();
    expect(fakeManager.signinRedirect).toHaveBeenCalledTimes(1);
  });

  it('handles OIDC callback, language update, branding update, workspace switch, and logout', async () => {
    const fakeManager = {
      getUser: vi.fn().mockResolvedValue(null),
      signinRedirectCallback: vi.fn().mockResolvedValue({ access_token: 'jwt-cb' }),
      signoutRedirect: vi.fn().mockResolvedValue(undefined),
      removeUser: vi.fn().mockResolvedValue(undefined),
    } as unknown as UserManager;
    setOidcManagerForTest(fakeManager);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/me')) {
        return new Response(JSON.stringify(MOCK_ME), { status: 200 });
      }
      if (url.endsWith('/me/preferences')) {
        return new Response(
          JSON.stringify({ user: { ...MOCK_ME.user, preferred_locale: 'ar' } }),
          { status: 200 }
        );
      }
      if (url.includes('/branding')) {
        return new Response(
          JSON.stringify({
            workspace_id: 1,
            branding: { ...MOCK_ME.branding, primary_color: '#123456' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    await useAuthStore.getState().completeOidcCallback();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);

    await useAuthStore.getState().updateLanguage('ar');
    expect(document.documentElement.dir).toBe('rtl');

    await useAuthStore.getState().updateBranding({ primary_color: '#123456' });
    expect(useAuthStore.getState().branding.primary_color).toBe('#123456');

    await useAuthStore.getState().selectWorkspace(1);
    expect(window.localStorage.getItem('fonex_omni_workspace_id')).toBe('1');

    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(fakeManager.signoutRedirect).toHaveBeenCalledTimes(1);
  });

  it('surfaces ApiError on failed API calls', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'forbidden', message: 'Denied' }), { status: 403 })
    );
    useAuthStore.setState({ accessToken: 'jwt-test' });
    await expect(useAuthStore.getState().api.getMe()).rejects.toBeInstanceOf(ApiError);
  });

  it('manages sidebar collapse, accordion exclusivity, help drawer, and toasts in UI store', () => {
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    useUiStore.getState().toggleSidebar();
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);

    useUiStore.getState().toggleAccordion('supervisor-hub');
    expect(useUiStore.getState().openAccordionId).toBe('supervisor-hub');
    useUiStore.getState().toggleAccordion('service-desk');
    expect(useUiStore.getState().openAccordionId).toBe('service-desk');
    useUiStore.getState().toggleAccordion('service-desk');
    expect(useUiStore.getState().openAccordionId).toBeNull();

    useUiStore.getState().toggleHelpDrawer();
    expect(useUiStore.getState().helpDrawerOpen).toBe(true);
    useUiStore.getState().closeHelpDrawer();
    expect(useUiStore.getState().helpDrawerOpen).toBe(false);

    const id = useUiStore.getState().pushToast({ type: 'success', title: 'Saved' }, 0);
    expect(useUiStore.getState().toasts).toHaveLength(1);
    useUiStore.getState().dismissToast(id);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });
});
