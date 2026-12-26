import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import type { UserManager } from 'oidc-client-ts';
import { i18n, setAppLocale } from '@/app/i18n';
import { setOidcManagerForTest } from '@/app/oidc';
import { AuthCallbackView } from '@/modules/auth/AuthCallbackView';
import { useAuthStore } from '@/stores/auth.store';

const ME = {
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
  permissions: { home: true },
  active_workspace: { id: 1, name: 'Acme Demo', website: 'https://acme.demo.local' },
  workspaces: [],
};

describe('AuthCallbackView under React StrictMode', () => {
  beforeEach(() => {
    setAppLocale('en');
    useAuthStore.getState().reset();
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify(ME), { status: 200 })
    );
  });

  afterEach(() => {
    setOidcManagerForTest(null);
    vi.restoreAllMocks();
  });

  it('exchanges the authorization code once and lands on /home', async () => {
    // Keycloak accepts an authorization code once; a second exchange fails ("code already used").
    const signinRedirectCallback = vi
      .fn()
      .mockResolvedValueOnce({ access_token: 'cb-token' })
      .mockRejectedValue(new Error('invalid_grant: Code not valid'));
    setOidcManagerForTest({ signinRedirectCallback } as unknown as UserManager);

    const router = createMemoryRouter(
      [
        { path: '/auth/callback', element: <AuthCallbackView /> },
        { path: '/home', element: <p>home page</p> },
        { path: '/auth/login', element: <p>login page</p> },
      ],
      { initialEntries: ['/auth/callback?code=abc&state=xyz'] }
    );
    render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </StrictMode>
    );

    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
    expect(signinRedirectCallback).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().accessToken).toBe('cb-token');
    expect(screen.queryByText(i18n.t('auth.callbackError'))).not.toBeInTheDocument();
  });

  it.each([
    [{ returnTo: '/agentic-ai/agents/1?tab=evals' }, '/agentic-ai/agents/1'],
    [{ returnTo: 'https://elsewhere.test/x' }, '/home'],
    [{ returnTo: '//elsewhere.test/x' }, '/home'],
  ])('returns to the page asked for, and only inside the app: %j', async (state, landed) => {
    const signinRedirectCallback = vi.fn().mockResolvedValue({ access_token: 'cb-token', state });
    setOidcManagerForTest({ signinRedirectCallback } as unknown as UserManager);
    const router = createMemoryRouter(
      [
        { path: '/auth/callback', element: <AuthCallbackView /> },
        { path: '*', element: <p>a page</p> },
      ],
      { initialEntries: ['/auth/callback?code=abc&state=xyz'] }
    );
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );
    await waitFor(() => expect(router.state.location.pathname).toBe(landed));
  });
});
