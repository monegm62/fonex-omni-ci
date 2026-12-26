import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { i18n } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { HelpCenterView } from '@/modules/help-center/HelpCenterView';
import { HelpDrawer } from '@/modules/help-center/HelpDrawer';

const article = {
  id: 7, title: 'Returns', language: 'en', audience: 'public', status: 'published', category_id: null, category: null,
  updated_at: '2026-12-25T10:00:00Z', public_path: '/help/acme/a/7', body_html: '<p>Within 14 days.</p>',
  body_text: 'Within 14 days.', author: null, updated_by: null, translations: [],
};
const sent: { url: string; method: string; body: string }[] = [];

const category = { id: 4, name: 'Orders', name_ar: 'الطلبات', position: 1 };
let total = 1;

function answer(url: string): unknown {
  if (url.endsWith('/versions')) {
    return { versions: [{ id: 3, title: 'Returns, first', body_html: '<p>Within 7 days.</p>', at: '2026-12-01T10:00:00Z', by: 'Nour' }] };
  }
  if (url.endsWith('/versions/3/restore')) return { article: { ...article, title: 'Returns, first', body_html: '<p>Within 7 days.</p>' } };
  if (url.includes('/help-categories')) return { categories: [category], category };
  if (url.endsWith('/help-center')) return { help_center: { enabled: false, slug: 'acme', title: 'Acme help', public_path: '/help/acme' } };
  if (url.endsWith('/help-center-source')) return { enabled: false };
  if (url.endsWith('/help-reports')) {
    return {
      articles: [{ id: 7, title: 'Returns', views: 12, helpful: 5, not_helpful: 2 }],
      searches: [{ query: 'warranty', source: 'public', hits: 9 }],
      comments: [{ article_id: 7, helpful: false, comment: 'How do I start one?', at: '2026-12-25T10:00:00Z' }],
    };
  }
  if (url.endsWith('/help-articles/images')) return { url: '/api/omni/v1/help-images/t' };
  if (url.includes('/help-articles/7')) return { article };
  if (url.includes('/help-articles')) return { articles: [article], meta: { total, page: 1, per_page: 25 } };
  return {};
}

beforeEach(() => {
  sent.length = 0;
  total = 1;
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : '' });
    return Promise.resolve(new Response(JSON.stringify(answer(String(input))), { status: 200 }));
  }));
});

afterEach(() => vi.unstubAllGlobals());

const show = (node: React.ReactNode) =>
  render(<I18nextProvider i18n={i18n}><MemoryRouter>{node}</MemoryRouter></I18nextProvider>);

describe('help centre', () => {
  it('lets an agent read and nothing else', async () => {
    useAuthStore.setState({ role: 'agent' });
    show(<HelpCenterView />);

    fireEvent.click(await screen.findByRole('button', { name: /Returns/ }));
    expect(await screen.findByText('Within 14 days.')).toBeTruthy();
    expect(screen.queryByTestId('help-new-article')).toBeNull();
    expect(screen.queryByTestId('help-insert-text')).toBeNull();
  });

  it('puts the text or the public link of an article in the draft', async () => {
    useAuthStore.setState({ role: 'agent' });
    const onInsert = vi.fn();
    show(<HelpDrawer onClose={() => {}} onInsert={onInsert} />);

    fireEvent.click(await screen.findByRole('button', { name: /Returns/ }));
    fireEvent.click(await screen.findByTestId('help-insert-link'));
    expect(onInsert).toHaveBeenCalledWith(`${window.location.origin}/help/acme/a/7`);
    expect(sent.every((call) => call.method === 'GET')).toBe(true);
  });

  it('keeps what the writer types, with images, links and tables', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-new-article'));
    const box = screen.getByTestId('help-editor-body');
    // happy-dom has no editing commands: this one adds at the end, which is enough to lose it.
    document.execCommand = vi.fn((command: string, _ui?: boolean, value?: string) => {
      if (command === 'insertHTML') box.insertAdjacentHTML('beforeend', value ?? '');
      return true;
    });

    box.innerHTML = '<p>Typed by hand</p>';
    fireEvent.input(box);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.editor.table') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.editor.link') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.editor.addLink') }));
    fireEvent.change(box.parentElement!.querySelector('input[type=file]')!, {
      target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(box.innerHTML).toContain('<img'));

    const posted = () => sent.find((call) => call.url.endsWith('/help-articles') && call.method === 'POST');
    for (const part of ['Typed by hand', '<table>', '<a href', '<img']) expect(box.innerHTML).toContain(part);
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Delivery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(posted()).toBeTruthy());
    for (const part of ['Typed by hand', '<table>', '<a href', '<img']) {
      expect(JSON.parse(posted()!.body).body_html).toContain(part);
    }
  });

  it('lets a supervisor publish a new article', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);

    fireEvent.click(await screen.findByTestId('help-new-article'));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Delivery' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    await waitFor(() => expect(sent.some((call) => call.method === 'POST')).toBe(true));
    expect(JSON.parse(sent.find((call) => call.method === 'POST')!.body)).toMatchObject({ title: 'Delivery', status: 'published' });
  });

  const last = (method: string, part: string) => sent.filter((call) => call.method === method && call.url.includes(part)).at(-1);

  it('filters the list from its first page, and turns the pages', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    total = 60;
    show(<HelpCenterView />);
    await screen.findByTestId('help-row-7');

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(last('GET', '/help-articles?')?.url).toContain('page=2'));
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(last('GET', '/help-articles?')?.url).toContain('page=1'));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.status')), { target: { value: 'draft' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.language')), { target: { value: 'ar' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.category')), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.search')), { target: { value: 'refund' } });

    await waitFor(() => {
      const query = new URL(last('GET', '/help-articles?')!.url, 'http://localhost').searchParams;
      expect(Object.fromEntries(query)).toEqual({ q: 'refund', language: 'ar', status: 'draft', category_id: '4', page: '1' });
    });
  });

  it('brings back an older version of an article', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-row-7'));
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('helpCenter.history') }));
    expect(await screen.findByTestId('help-history')).toHaveTextContent('Within 7 days.');

    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.restore') }));
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Returns, first'));
    expect(screen.getByTestId('help-editor-body').innerHTML).toContain('Within 7 days.');
    expect(last('POST', '/help-articles/7/versions/3/restore')).toBeTruthy();
  });

  it('deletes an article only after a question', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-row-7'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const question = screen.getByTestId('help-delete-confirm');
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(last('DELETE', '/help-articles/7')).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByTestId('help-delete-confirm')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(last('DELETE', '/help-articles/7')).toBeTruthy());
    expect(await screen.findByTestId('help-new-article')).toBeInTheDocument();
  });

  it('starts a translation in the other language, tied to its article', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-row-7'));
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('helpCenter.addTranslation') }));
    expect(screen.getByLabelText(i18n.t('helpCenter.fields.language'))).toHaveValue('ar');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'الإرجاع' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.category')), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.visibility')), { target: { value: 'internal' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.saveDraft') }));
    await waitFor(() => expect(last('POST', '/help-articles')).toBeTruthy());
    expect(JSON.parse(last('POST', '/help-articles')!.body)).toMatchObject({
      title: 'الإرجاع', language: 'ar', category_id: 4, audience: 'internal', translation_of_id: 7, status: 'draft',
    });
  });

  it('adds, renames and removes a category', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-tab-categories'));
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.nameEn')), { target: { value: 'Payments' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.nameAr')), { target: { value: 'الدفع' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.order')), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('helpCenter.newCategory') }));
    await waitFor(() => expect(last('POST', '/help-categories')).toBeTruthy());
    expect(JSON.parse(last('POST', '/help-categories')!.body)).toEqual({ name: 'Payments', name_ar: 'الدفع', position: 2 });

    await waitFor(() => expect(screen.getByLabelText(i18n.t('helpCenter.fields.nameEn'))).toHaveValue(''));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.nameEn')), { target: { value: 'My orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(JSON.parse(last('PATCH', '/help-categories/4')?.body ?? '{}')).toMatchObject({ name: 'My orders' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(last('DELETE', '/help-categories/4')).toBeTruthy());
  });

  it('shows what customers read and did not find', async () => {
    useAuthStore.setState({ role: 'supervisor' });
    show(<HelpCenterView />);
    // The public page is the Admin's to open.
    expect(screen.queryByTestId('help-tab-settings')).toBeNull();
    fireEvent.click(await screen.findByTestId('help-tab-reports'));
    expect(await screen.findByText('warranty')).toBeInTheDocument();
    expect(screen.getByText('How do I start one?')).toBeInTheDocument();
  });

  it('opens the public page only when the Admin saves, and lets AI Agents read it with one switch', async () => {
    useAuthStore.setState({ role: 'admin' });
    show(<HelpCenterView />);
    fireEvent.click(await screen.findByTestId('help-tab-settings'));
    fireEvent.click(await screen.findByTestId('help-public-switch'));
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.address')), { target: { value: 'acme-help' } });
    fireEvent.change(screen.getByLabelText(i18n.t('helpCenter.fields.title')), { target: { value: 'Help' } });
    expect(last('PATCH', '/help-center')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(last('PATCH', '/help-center')).toBeTruthy());
    expect(JSON.parse(last('PATCH', '/help-center')!.body)).toEqual({ enabled: true, slug: 'acme-help', title: 'Help' });
    expect(await screen.findByRole('link', { name: '/help/acme' })).toBeInTheDocument();

    fireEvent.click(await screen.findByTestId('help-ai-switch'));
    await waitFor(() => expect(last('PUT', '/help-center-source')?.body).toBe(JSON.stringify({ enabled: true })));
  });
});
