import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/App';
import { detectInitialLocale, loadLocale } from '@/app/i18n';
import { reloadForNewVersion } from '@/app/reloadForNewVersion';
import { createOmniRouter } from '@/app/router';
import '@/design-system/fonts.css';
import '@/design-system/tokens.css';

window.addEventListener('vite:preloadError', () => reloadForNewVersion());

const rootEl = document.getElementById('app');
if (rootEl) {
  // Made before the language is here, so that the first screen downloads next to it.
  const router = createOmniRouter();
  void loadLocale(detectInitialLocale()).then(() => {
    createRoot(rootEl).render(
      <StrictMode>
        <App router={router} />
      </StrictMode>
    );
  });
}
