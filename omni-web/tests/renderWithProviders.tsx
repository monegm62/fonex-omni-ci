import type { ReactElement } from 'react';
import { render, type RenderOptions } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { buildRoutes } from '@/app/router';

export interface RenderWithProvidersOptions extends Omit<RenderOptions, 'wrapper'> {
  initialEntries?: string[];
  routes?: RouteObject[];
}

export function renderWithProviders(
  ui: ReactElement,
  { initialEntries = ['/home'], ...renderOptions }: RenderWithProvidersOptions = {}
) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </I18nextProvider>,
    renderOptions
  );
}

export function renderAppRouter(
  initialEntries: string[] = ['/home'],
  placeholdersEnabled?: boolean
) {
  const router = createMemoryRouter(buildRoutes(placeholdersEnabled), {
    initialEntries,
  });
  const result = render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );
  return { ...result, router };
}
