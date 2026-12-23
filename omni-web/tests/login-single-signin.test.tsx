import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import type { UserManager } from 'oidc-client-ts';
import { i18n, setAppLocale } from '@/app/i18n';
import { setOidcManagerForTest } from '@/app/oidc';
import { buildRoutes } from '@/app/router';
import { useAuthStore } from '@/stores/auth.store';

// One sign-in screen: Keycloak's. Our /auth/login never asks for credentials (a PKCE redirect
// cannot carry them), it sends the browser to Keycloak in the UI language.
function renderLoginRoute() {
  const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/auth/login'] });
  const view = render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    </StrictMode>
  );
  return { ...view, router };
}

describe('Login route — a single sign-in screen (Keycloak)', () => {
  beforeEach(() => {
    useAuthStore.getState().reset();
    useAuthStore.setState({ initialized: true, isAuthenticated: false });
  });

  afterEach(() => {
    setOidcManagerForTest(null);
    setAppLocale('en');
    vi.restoreAllMocks();
  });

  it('starts exactly one authorization redirect and renders no credential form', async () => {
    setAppLocale('en');
    const signinRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);

    const { container } = renderLoginRoute();

    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(1));
    expect(signinRedirect).toHaveBeenCalledWith({ ui_locales: 'en', redirectMethod: 'replace' });
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('input')).toBeNull();
    expect(screen.getByTestId('login-page')).toHaveTextContent(i18n.t('auth.signingIn'));
  });

  it('keeps the page that was asked for through the sign-in', async () => {
    const signinRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);
    const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/agentic-ai/agents/1?tab=evals'] });
    render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    );
    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(1));
    expect(signinRedirect.mock.calls[0]![0]).toMatchObject({ state: { returnTo: '/agentic-ai/agents/1?tab=evals' } });
  });

  it('never hands the page of a user who is signing out to the next one', async () => {
    const signinRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    const signoutRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect, signoutRedirect } as unknown as UserManager);
    void useAuthStore.getState().logout();
    await waitFor(() => expect(signoutRedirect).toHaveBeenCalled());
    void useAuthStore.getState().loginWithKeycloak('/organization/users');
    expect(signinRedirect.mock.calls[0]![0]).not.toHaveProperty('state');
  });

  it('opens the Keycloak page in Arabic when the UI is Arabic', async () => {
    setAppLocale('ar');
    const signinRedirect = vi.fn().mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);

    renderLoginRoute();

    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(1));
    expect(signinRedirect).toHaveBeenCalledWith({ ui_locales: 'ar', redirectMethod: 'replace' });
  });

  it('shows the failure and restarts the redirect from "Try again"', async () => {
    setAppLocale('en');
    const signinRedirect = vi
      .fn()
      .mockRejectedValueOnce(new Error('metadata unreachable'))
      .mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);
    const user = userEvent.setup();

    renderLoginRoute();

    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t('auth.callbackError'));
    expect(signinRedirect).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: i18n.t('auth.tryAgain') }));
    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(2));
  });
  it('offers "Try again" when the redirect settles without leaving the page (Back from Keycloak)', async () => {
    // oidc-client-ts resolves signinRedirect on `pageshow` when the browser restores this page
    // from the back/forward cache: the user is back here and no navigation is pending.
    setAppLocale('en');
    const signinRedirect = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockReturnValue(new Promise<void>(() => undefined));
    setOidcManagerForTest({ signinRedirect } as unknown as UserManager);
    const user = userEvent.setup();

    renderLoginRoute();

    const tryAgain = await screen.findByRole('button', { name: i18n.t('auth.tryAgain') });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('login-page')).not.toHaveTextContent(i18n.t('auth.signingIn'));
    await user.click(tryAgain);
    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(2));
    expect(signinRedirect).toHaveBeenLastCalledWith({ ui_locales: 'en', redirectMethod: 'replace' });
  });
});
