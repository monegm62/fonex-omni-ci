import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen as page, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { i18n, setAppLocale } from '@/app/i18n';
import { reloadForNewVersion } from '@/app/reloadForNewVersion';
import { RequireRole } from '@/app/RequireRole';
import { createOmniRouter } from '@/app/router';
import { screen } from '@/app/screen';
import { OmniLoader } from '@/design-system/OmniLoader';
import { useAuthStore } from '@/stores/auth.store';

const html = readFileSync('index.html', 'utf8');
const app = html.slice(html.indexOf('<div id="app">'), html.indexOf('<div id="modal-root">'));
const show = (node: React.ReactNode) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>{node}</MemoryRouter>
    </I18nextProvider>
  );

afterEach(() => {
  setAppLocale('en');
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('the first seconds of the app', () => {
  it('draws the mark from the page itself: no script, font or style file to wait for', () => {
    expect(app).toContain('class="omni-loader"');
    expect(html).not.toContain('rel="stylesheet"');
    expect(html).toContain('prefers-reduced-motion');
  });

  it('is the same drawing in the page and in the app', () => {
    const mark = new DOMParser().parseFromString(app, 'text/html').querySelector('.omni-loader svg')!;
    const { container } = show(<OmniLoader />);
    const plain = (svg: Element) => svg.innerHTML.replace(/\s+/g, ' ').replace(/> </g, '><').replace(/\s*\/>/g, '/>').trim();
    expect(plain(container.querySelector('svg')!)).toBe(plain(mark));
  });

  it('shows the mark, not an empty page, while the sign-in is checked', () => {
    useAuthStore.setState({ initialized: false });
    show(
      <RequireRole>
        <p>Inside</p>
      </RequireRole>
    );
    expect(page.getByRole('status', { name: 'Loading...' })).toBeInTheDocument();
    expect(page.queryByText('Inside')).toBeNull();
  });

  it('shows the mark while the file of a screen is on its way', async () => {
    let arrive: (module: { Hello: () => React.ReactElement }) => void = () => {};
    const Hello = screen(() => new Promise<{ Hello: () => React.ReactElement }>((resolve) => (arrive = resolve)), 'Hello');
    show(<Hello />);
    expect(page.getByRole('status')).toBeInTheDocument();
    arrive({ Hello: () => <p>Hello</p> });
    expect(await page.findByText('Hello')).toBeInTheDocument();
    expect(page.queryByRole('status')).toBeNull();
  });

  it('starts the download of the first screen before the sign-in is known', () => {
    const preload = vi.fn(() => Promise.resolve({}));
    const First = Object.assign(() => null, { preload });
    window.history.replaceState(null, '', '/app/first');
    createOmniRouter('/app/', false, [{ path: '/first', element: <RequireRole><First /></RequireRole> }]);
    expect(preload).toHaveBeenCalledOnce();
  });
});

describe('languages', () => {
  it('reads the other language only when it is chosen', async () => {
    i18n.removeResourceBundle('ar', 'translation');
    setAppLocale('ar');
    await waitFor(() => expect(i18n.t('common.loading')).toBe('جاري التحميل...'));
    expect(document.documentElement.dir).toBe('rtl');
    expect(window.localStorage.getItem('fonex_omni_locale')).toBe('ar');
  });

  it('keeps the last choice when two are made quickly', async () => {
    i18n.removeResourceBundle('ar', 'translation');
    setAppLocale('ar');
    setAppLocale('en');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(i18n.language).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('a new version while the app is open', () => {
  it('reads the page again when a file of the old version is gone, but never in a circle', () => {
    const reload = vi.fn();
    window.sessionStorage.clear();
    reloadForNewVersion(reload);
    reloadForNewVersion(reload);
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('routes', () => {
  it('still leads to a screen', async () => {
    useAuthStore.setState({ initialized: true, isAuthenticated: true, role: 'admin' });
    const Here = screen(async () => ({ Here: () => <p>Here</p> }), 'Here');
    show(
      <Routes>
        <Route path="/" element={<RequireRole min="agent"><Here /></RequireRole>} />
      </Routes>
    );
    expect(await page.findByText('Here')).toBeInTheDocument();
  });
});
