import { RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { AuthProvider } from '@/app/AuthProvider';
import type { createOmniRouter } from '@/app/router';

export function App({ router }: { router: ReturnType<typeof createOmniRouter> }) {
  return (
    <I18nextProvider i18n={i18n}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </I18nextProvider>
  );
}
