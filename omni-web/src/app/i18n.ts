import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

export type SupportedLocale = 'en' | 'ar';

// Each language is a file of its own (about 80 KB on the wire): nobody downloads the one they do not read.
const LOCALE_FILES = {
  en: () => import('@/locales/en.json'),
  ar: () => import('@/locales/ar.json'),
};

const STORAGE_KEY = 'fonex_omni_locale';

export function detectInitialLocale(): SupportedLocale {
  if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ar') return saved;
  }
  return 'en';
}

export function applyDocumentDirection(locale: SupportedLocale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
}

export function persistLocale(locale: SupportedLocale): void {
  if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
    window.localStorage.setItem(STORAGE_KEY, locale);
  }
  applyDocumentDirection(locale);
}

/**
 * Matches vue-i18n's plural-pipe behaviour for the three legacy pipe-delimited keys
 * (`systemHealth.notifGranted`, `notifDenied`, `notifDefault`) without modifying JSON files.
 * Vue's `t(key)` with default plural choice index 1 returns segment index 1 (e.g. "Permission: denied").
 */
export function resolvePipeLocaleText(value: string): string {
  if (!value.includes(' | ')) return value;
  const parts = value.split(' | ');
  return (parts[1] ?? parts[0] ?? value).trim();
}

const initialLocale = detectInitialLocale();
applyDocumentDirection(initialLocale);

void i18next.use(initReactI18next).init({
  resources: {},
  lng: initialLocale,
  fallbackLng: 'en',
  interpolation: {
    prefix: '{',
    suffix: '}',
    escapeValue: false,
  },
  returnNull: false,
});

export const i18n = i18next;

/** Rejects when the file cannot be read. */
export async function loadLocale(locale: SupportedLocale): Promise<void> {
  if (i18next.hasResourceBundle(locale, 'translation')) return;
  const { default: texts } = await LOCALE_FILES[locale]();
  i18next.addResourceBundle(locale, 'translation', texts);
}

let chosen: SupportedLocale = initialLocale;

function showLocale(locale: SupportedLocale): void {
  if (locale !== chosen) return;
  void i18next.changeLanguage(locale);
  persistLocale(locale);
}

export function setAppLocale(locale: SupportedLocale): void {
  chosen = locale;
  if (i18next.hasResourceBundle(locale, 'translation')) {
    showLocale(locale);
    return;
  }
  // The words change together with the direction, once they are here.
  loadLocale(locale).then(
    () => showLocale(locale),
    () => undefined
  );
}
