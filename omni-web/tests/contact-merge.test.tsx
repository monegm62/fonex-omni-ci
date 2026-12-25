import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { i18n, setAppLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { ContactMergePanel } from '@/modules/contacts/ContactMergePanel';

const other = { id: 8, name: 'Other Person', email: 'other@example.test', phone_number: '+201200000568' };
const here = { id: 5, name: 'Here Person', email: null, phone_number: '+201200000567' };
const duplicates = { enabled: true, duplicates: [{ contact: other, reasons: ['phone'] }] };

function preview(keep: typeof here | typeof other, gone: typeof here | typeof other) {
  return {
    keep,
    other: gone,
    fields: [
      { key: 'name', keep: keep.name, other: gone.name, result: keep.name, outcome: 'lost' },
      { key: 'phone_number', keep: keep.phone_number, other: gone.phone_number, result: keep.phone_number, outcome: 'also_kept' },
    ],
    tags: ['vip'],
    blocked: true,
    moving: { conversations: 2, tickets: 1, notes: 0, orders: 0 },
  };
}

describe('merging contacts', () => {
  const onMerged = vi.fn();
  let calls: Array<[string, RequestInit | undefined]>;
  let answers: Record<string, unknown>;

  beforeEach(async () => {
    await setAppLocale('en');
    onMerged.mockReset();
    calls = [];
    answers = { duplicates };
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'request').mockImplementation(async (path: string, init?: RequestInit) => {
      calls.push([path, init]);
      if (path.endsWith('/duplicates')) return answers.duplicates as never;
      if (path.includes('/merge-preview')) {
        return (path.includes('keep_id=5') ? preview(here, other) : preview(other, here)) as never;
      }
      if (path.endsWith('/merge')) return { contact_id: 8 } as never;
      return undefined as never;
    });
  });

  const show = () =>
    render(
      <I18nextProvider i18n={i18n}>
        <ContactMergePanel contact={here} fieldLabels={{}} onMerged={onMerged} />
      </I18nextProvider>
    );

  it('shows nothing while the workspace has merging off', async () => {
    answers.duplicates = { enabled: false, duplicates: [] };
    const view = show();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(view.container).toBeEmptyDOMElement();
  });

  it('names a possible duplicate with its proof and can set it aside', async () => {
    show();
    expect(await screen.findByText('Possible duplicate')).toBeInTheDocument();
    expect(screen.getByText('Same phone number')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Not the same person' }));

    expect(calls[1][0]).toBe('/contacts/5/duplicates/reject');
    expect(JSON.parse(String(calls[1][1]?.body))).toEqual({ other_id: 8 });
    expect(screen.queryByText('Other Person')).not.toBeInTheDocument();
  });

  it('shows the result field by field, lets the person choose who stays and merges only on submit', async () => {
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Merge contact' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /Other Person/ }));

    expect(await within(dialog).findByText('Lost')).toBeInTheDocument();
    expect(within(dialog).getByText('Kept as a second value')).toBeInTheDocument();
    expect(within(dialog).getByText('Contact of Other Person will be deleted.')).toBeInTheDocument();
    expect(within(dialog).getByText('The contact stays blocked.')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('radio', { name: /Other Person/ }));
    expect(await within(dialog).findByText('Contact of Here Person will be deleted.')).toBeInTheDocument();
    expect(calls.some(([path]) => path.endsWith('/merge'))).toBe(false);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Merge contacts' }));

    const [path, init] = calls.find(([url]) => url.endsWith('/merge'))!;
    expect(path).toBe('/contacts/5/merge');
    expect(JSON.parse(String(init?.body))).toEqual({ other_id: 8, keep_id: 8 });
    expect(onMerged).toHaveBeenCalledWith(8);
    // The suggestions are read again.
    await vi.waitFor(() => expect(calls.filter(([url]) => url.endsWith('/duplicates'))).toHaveLength(2));
  });

  it('searches for any other contact the person may see, leaving this one out', async () => {
    answers.duplicates = { enabled: true, duplicates: [] };
    const list = vi.spyOn(useAuthStore.getState().api, 'listContacts').mockResolvedValue({
      contacts: [here, other] as never,
      meta: { total: 2, page: 1, per_page: 10 },
    });
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Merge contact' }));
    await userEvent.type(screen.getByRole('searchbox'), 'pers');

    expect(await screen.findByRole('button', { name: /Other Person/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Here Person/ })).not.toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith({ q: 'pers', per_page: 10 });
  });

  it('says in Arabic when the merge fails and keeps the window open', async () => {
    await setAppLocale('ar');
    const api = useAuthStore.getState().api;
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'دمج جهة الاتصال' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Other Person/ }));
    const submit = await screen.findByRole('button', { name: 'دمج جهات الاتصال' });
    await vi.waitFor(() => expect(submit).toBeEnabled());
    vi.mocked(api.request).mockRejectedValueOnce(new Error('boom'));

    await userEvent.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent('تعذر دمج جهات الاتصال ، حاول مرة أخرى!');
    expect(onMerged).not.toHaveBeenCalled();
  });
});

describe('an open conversation after a merge', () => {
  it('is read again when its contact changed, and only then', () => {
    const selectConversation = vi.fn(async () => undefined);
    useInboxStore.setState({
      selectConversation,
      activeConversation: { id: 31, display_id: 4 } as never,
    });

    useInboxStore.getState().handleCableEvent('conversation.contact_changed', { id: 9 });
    expect(selectConversation).not.toHaveBeenCalled();

    useInboxStore.getState().handleCableEvent('conversation.contact_changed', { id: 4 });
    expect(selectConversation).toHaveBeenCalledWith(31);
  });
});
