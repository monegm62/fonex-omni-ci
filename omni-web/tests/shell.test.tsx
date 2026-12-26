import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setAppLocale } from '@/app/i18n';
import { createOidcUserManager, getOidcConfig, setOidcManagerForTest } from '@/app/oidc';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import { OmniDataTable } from '@/design-system/OmniDataTable';
import { Tooltip } from '@/components/shared/Tooltip';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { useAuthStore } from '@/stores/auth.store';
import type { UserManager } from 'oidc-client-ts';
import { renderAppRouter, renderWithProviders } from './renderWithProviders';

function seedAuthenticatedAdmin() {
  useAuthStore.setState({
    accessToken: 'jwt-demo',
    initialized: true,
    isAuthenticated: true,
    role: 'admin',
    user: {
      id: 1,
      chatwoot_user_id: 42,
      name: 'Admin Demo',
      email: 'admin@demo.local',
      initials: 'AD',
      role: 'admin',
      preferred_locale: 'en',
    },
    permissions: { home: true, supervisor_hub: true, setup: true, organization: true },
    activeWorkspace: { id: 1, name: 'Acme Demo', website: 'https://acme.demo.local' },
    workspaces: [
      { id: 1, name: 'Acme Demo', role: 'admin', users_count: 5, website: 'https://acme.demo.local' },
    ],
  });
}

describe('App Shell, Sidebar Accordion, Topbar, User Menu & Views', () => {
  beforeEach(() => {
    setAppLocale('en');
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'denied' },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            service: 'omni-core',
            version: '0.1.0',
            timestamp: new Date().toISOString(),
            services: [
              { name: 'omni-core', version: '0.1.0', status: 'ok' },
              { name: 'omni-ai', version: '0.1.0', status: 'ok' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/workspaces') && url.includes('/branding')) {
        return new Response(
          JSON.stringify({
            workspace_id: 1,
            branding: {
              product_name: 'Fonex Custom',
              primary_color: '#114455',
              primary_dark_color: '#0A2233',
              accent_color: '#1AB296',
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/workspaces')) {
        return new Response(
          JSON.stringify({
            workspaces: [
              {
                id: 1,
                name: 'Acme Demo',
                role: 'admin',
                users_count: 5,
                website: 'https://acme.demo.local',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/channels')) {
        return new Response(
          JSON.stringify({
            channels: [],
            meta: { total: 0, page: 1, per_page: 1 },
            limits: { webchat: { used: 1, limit: 4, limited: false } },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: 1,
              chatwoot_user_id: 42,
              name: 'Admin Demo',
              email: 'admin@demo.local',
              initials: 'AD',
              role: 'admin',
              preferred_locale: 'en',
            },
            role: 'admin',
            permissions: { home: true, setup: true },
            active_workspace: { id: 1, name: 'Acme Demo', website: 'https://acme.demo.local' },
            workspaces: [{ id: 1, name: 'Acme Demo', role: 'admin', users_count: 5 }],
            branding: {
              product_name: 'Fonex Omni',
              primary_color: '#0C646E',
              primary_dark_color: '#0B464B',
              accent_color: '#1AB296',
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true, user: { preferred_locale: 'ar' } }), {
        status: 200,
      });
    });
  });

  it('renders App Shell with 260px sidebar accordion, collapse toggle, topbar, help drawer, and user menu [01][38]', async () => {
    const user = userEvent.setup();
    const fakeManager = {
      getUser: vi.fn().mockResolvedValue(null),
      signinRedirect: vi.fn().mockResolvedValue(undefined),
      signoutRedirect: vi.fn().mockResolvedValue(undefined),
      removeUser: vi.fn().mockResolvedValue(undefined),
    } as unknown as UserManager;
    setOidcManagerForTest(fakeManager);

    seedAuthenticatedAdmin();
    const { router } = renderAppRouter(['/home'], true);

    expect(screen.getByTestId('omni-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('workspace-name')).toHaveTextContent('Acme Demo');

    // Notification blocked badge + popover
    await user.click(screen.getByTestId('notifications-blocked-badge'));
    await user.click(screen.getByTestId('topbar-notifications-btn'));
    expect(screen.getByTestId('notifications-popover')).toBeInTheDocument();

    // Accordion behavior
    await user.click(screen.getByTestId('nav-section-supervisor-hub'));
    expect(screen.getByTestId('nav-accordion-supervisor-hub')).toBeInTheDocument();
    await user.click(screen.getByTestId('nav-section-service-desk'));
    expect(screen.getByTestId('nav-accordion-service-desk')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-accordion-supervisor-hub')).not.toBeInTheDocument();

    // Collapse sidebar & navigate Home
    await user.click(screen.getByTestId('sidebar-collapse-btn'));
    await user.click(screen.getByTestId('nav-section-home'));

    // Help drawer open & close
    await user.click(screen.getByTestId('topbar-help-btn'));
    expect(await screen.findByTestId('contextual-help-drawer')).toBeInTheDocument();
    await user.click(screen.getByTestId('contextual-help-drawer').querySelector('button')!);
    expect(screen.queryByTestId('contextual-help-drawer')).not.toBeInTheDocument();

    // User menu [38] interactions: language toggle, navigation, logout
    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('menu-language-toggle'));
    await waitFor(() => expect(document.documentElement.dir).toBe('rtl'));

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('menu-system-health'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/system-health'));

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('menu-account-settings'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/account-settings'));

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('menu-workspaces-hub'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/workspaces'));

    await user.click(screen.getByTestId('user-menu-trigger'));
    await user.click(screen.getByTestId('menu-logout'));
    await waitFor(() => expect(fakeManager.signoutRedirect).toHaveBeenCalledTimes(1));
  });

  it('enforces RBAC on sidebar sections and router navigation guards', async () => {
    const fakeManager = {
      getUser: vi.fn().mockResolvedValue(null),
      signinRedirect: vi.fn().mockResolvedValue(undefined),
      signinRedirectCallback: vi.fn().mockResolvedValue({ access_token: 'cb-token' }),
    } as unknown as UserManager;
    setOidcManagerForTest(fakeManager);

    // Unauthenticated guard redirects to /auth/login
    useAuthStore.setState({ initialized: true, isAuthenticated: false });
    const unauth = renderAppRouter(['/home']);
    await waitFor(() => expect(unauth.router.state.location.pathname).toBe('/auth/login'));
    unauth.unmount();

    // Authenticated agent attempting admin route redirects to /access-denied
    seedAuthenticatedAdmin();
    useAuthStore.setState({ role: 'agent' });
    const agentView = renderAppRouter(['/setup/channels']);
    await waitFor(() => expect(agentView.router.state.location.pathname).toBe('/access-denied'));
    expect(screen.getByTestId('nav-section-home')).toBeInTheDocument();
    expect(screen.queryByTestId('nav-section-setup')).not.toBeInTheDocument();

    const cfg = getOidcConfig();
    expect(cfg.clientId).toBe('omni-web');
    expect(createOidcUserManager(cfg)).toBeDefined();
  });

  it('exercises Login, AuthCallback, Workspaces Hub, System Health, Account Settings, Home, and UI primitives', async () => {
    const user = userEvent.setup();
    const fakeManager = {
      signinRedirect: vi.fn().mockResolvedValue(undefined),
      signinRedirectCallback: vi.fn().mockResolvedValue({ access_token: 'cb-token' }),
    } as unknown as UserManager;
    setOidcManagerForTest(fakeManager);

    seedAuthenticatedAdmin();

    // Breadcrumb, PillTabs, DataTable, Tooltip, SafeHtml
    const onTab = vi.fn();
    const prim = renderWithProviders(
      <div>
        <OmniBreadcrumbCard
          items={[{ label: 'Workgroups', to: '/supervisor/workgroups' }, { label: 'Create New' }]}
          subtitle="Configure workgroup details"
        />
        <OmniPillTabs
          tabs={[
            { id: 'wg', label: 'Workgroups' },
            { id: 'mem', label: 'Members' },
          ]}
          value="wg"
          onChange={onTab}
        />
        <OmniDataTable columns={[{ key: 'name', label: 'Name' }]} rows={[]} />
        <Tooltip content="Helpful info" testId="info-tip" />
        <SafeHtml html="<p>Sanitized</p>" testId="safe-html" />
      </div>
    );
    expect(screen.getByText('Create New')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Members' }));
    expect(onTab).toHaveBeenCalledWith('mem');
    expect(screen.getByText('No records available yet')).toBeInTheDocument();
    await user.hover(screen.getByTestId('info-tip'));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Helpful info');
    expect(screen.getByTestId('safe-html')).toHaveTextContent('Sanitized');
    prim.unmount();

    // Login view: straight to Keycloak, no credential form of our own
    const login = renderAppRouter(['/auth/login']);
    await waitFor(() => expect(fakeManager.signinRedirect).toHaveBeenCalledTimes(1));
    expect(fakeManager.signinRedirect).toHaveBeenCalledWith({ ui_locales: 'en', redirectMethod: 'replace' });
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    login.unmount();

    // AuthCallback view
    const cb = renderAppRouter(['/auth/callback']);
    expect(await screen.findByText('Completing secure sign-in...')).toBeInTheDocument();
    await waitFor(() => expect(fakeManager.signinRedirectCallback).toHaveBeenCalledTimes(1));
    cb.unmount();

    // Workspaces Hub
    const hub = renderAppRouter(['/workspaces']);
    await waitFor(() => expect(screen.getByTestId('workspace-card')).toBeInTheDocument());
    await user.type(screen.getByTestId('workspace-search-input'), 'Acme');
    hub.unmount();

    // System Health + admin-only diagnostics toggle + pipe-string rendering
    const health = renderAppRouter(['/system-health']);
    await waitFor(() => expect(screen.getByText('Browser Status Analyzer')).toBeInTheDocument());
    expect(screen.getByText('Permission: denied')).toBeInTheDocument();
    // Reference [25]: browser checks, versions and browser information; nothing internal.
    expect(screen.queryByText(/OIDC|Chatwoot|Design Tokens|Admin Only/)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('health-refresh-btn'));

    health.unmount();

    // Account Settings
    const account = renderAppRouter(['/account-settings']);
    // The two languages by name, and no technical words on the screen.
    expect(screen.getByTestId('lang-btn-en')).toHaveTextContent(/^English$/);
    expect(screen.getByTestId('lang-btn-ar')).toHaveTextContent(/^العربية$/);
    expect(screen.queryByText(/LTR|RTL|OIDC|Tokens|Admin Only/)).not.toBeInTheDocument();
    await user.click(screen.getByTestId('lang-btn-ar'));
    await user.click(screen.getByTestId('lang-btn-en'));
    await user.click(screen.getByTestId('save-branding-btn'));
    await waitFor(() =>
      expect(document.documentElement.style.getPropertyValue('--omni-primary')).toBe('#114455')
    );
    account.unmount();

    // HomeView
    const home = renderAppRouter(['/home']);
    await waitFor(() =>
      expect(screen.getByTestId('home-channels-card')).toHaveTextContent('1 connected channels / 4')
    );
    // Nothing to open until the owner of the installation gives an address.
    expect(screen.queryByTestId('home-support-center-btn')).not.toBeInTheDocument();
    act(() => useAuthStore.setState({ supportUrl: 'https://help.example.com' }));
    const support = screen.getByRole('link', { name: 'Support Center' });
    expect(support).toHaveAttribute('href', 'https://help.example.com');
    expect(support).toHaveAttribute('target', '_blank');
    home.unmount();
  });
});
