import { render, screen } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { buildRoutes, withCrashScreen } from '@/app/router';

function Broken(): never {
  throw new Error('secret detail of the code');
}

function open(path: string) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const router = createMemoryRouter(
    withCrashScreen([
      { path: '/', element: <main><nav>Menu</nav><Outlet /></main>, children: [{ path: 'a', element: <Broken /> }, { path: 'b', element: <p>Fine</p> }] },
      { path: '/alone', element: <Broken /> },
    ]),
    { initialEntries: [path] }
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('a screen that breaks', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the menu, says it in the language of the app and offers to reload', async () => {
    setAppLocale('ar');
    const router = open('/a');
    expect(screen.getByText('Menu')).toBeInTheDocument();
    expect(screen.getByTestId('crash-screen')).toHaveTextContent('حدث خطأ ما');
    expect(screen.getByRole('button', { name: 'إعادة التحميل' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('secret detail');
    await router.navigate('/b');
    expect(await screen.findByText('Fine')).toBeInTheDocument();
    setAppLocale('en');
  });

  it('is caught on a page without the menu too', () => {
    open('/alone');
    expect(screen.getByTestId('crash-screen')).toHaveTextContent('Something went wrong');
  });

  it('is caught on every route of the app', () => {
    for (const route of buildRoutes(false)) expect(route.errorElement).toBeTruthy();
  });
});
