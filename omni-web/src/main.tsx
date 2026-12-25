import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/App';
import { detectInitialLocale, loadLocale } from '@/app/i18n';
import { reloadForNewVersion } from '@/app/reloadForNewVersion';
import { createOmniRouter } from '@/app/router';
import '@/design-system/tokens.css';

const FONTS =
  'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Inter:wght@400;500;600;700&display=swap';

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

// From a script, so that a network without a way to Google never holds back the page.
document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: FONTS }));
