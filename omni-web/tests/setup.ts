import '@testing-library/jest-dom/vitest';
import { afterEach, beforeAll, beforeEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
import { i18n } from '@/app/i18n';
import ar from '@/locales/ar.json';
import en from '@/locales/en.json';
import { useAuthStore } from '@/stores/auth.store';
import { resetAllFeatureStores } from '@/stores/resetAllStores';

// findBy and waitFor give up after 1 s by default; a busy machine needs longer to draw a lazy screen.
configure({ asyncUtilTimeout: 8_000 });

// The app reads one language file at a time; tests have both from the start.
i18n.addResourceBundle('en', 'translation', en);
i18n.addResourceBundle('ar', 'translation', ar);

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function ensureStorage() {
  if (typeof window === 'undefined') return;
  if (!window.localStorage || typeof window.localStorage.getItem !== 'function') {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
  if (!window.sessionStorage || typeof window.sessionStorage.getItem !== 'function') {
    Object.defineProperty(window, 'sessionStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}

function ensureModalRoot() {
  if (typeof document === 'undefined') return;
  if (!document.getElementById('modal-root')) {
    const el = document.createElement('div');
    el.id = 'modal-root';
    document.body.appendChild(el);
  }
}

ensureStorage();
beforeAll(() => {
  ensureStorage();
  ensureModalRoot();
});

beforeEach(() => {
  ensureModalRoot();
  useAuthStore.getState().reset();
  resetAllFeatureStores();
});

afterEach(() => {
  cleanup();
});
