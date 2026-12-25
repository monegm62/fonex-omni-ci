import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n, setAppLocale } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { ContactFormModal } from '@/modules/contacts/ContactFormModal';
import { InboxCustomer360Panel } from '@/modules/inbox/InboxCustomer360Panel';

type Active = ReturnType<typeof useInboxStore.getState>['activeConversation'];

const wrap = (ui: React.ReactElement) =>
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>{ui}</MemoryRouter>
    </I18nextProvider>
  );

describe('contact phone without a country code', () => {
  beforeEach(async () => {
    await setAppLocale('en');
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    vi.spyOn(api, 'listConversationSessions').mockResolvedValue({ sessions: [] });
  });

  it.each([
    ['en', /country code, for example \+20/],
    ['ar', /كود الدولة.*\+20/],
  ] as const)('explains it in %s and does not submit the form', async (locale, sentence) => {
    await setAppLocale(locale);
    const onSubmit = vi.fn();
    wrap(<ContactFormModal onClose={() => undefined} onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId('contact-input-name'), 'Demo');
    await userEvent.type(screen.getByTestId('contact-input-phone'), '01012345678');
    await userEvent.click(screen.getByTestId('btn-save-contact-modal'));

    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('accepts a number with a country code, spaces and dashes included', async () => {
    const onSubmit = vi.fn();
    wrap(<ContactFormModal onClose={() => undefined} onSubmit={onSubmit} />);
    await userEvent.type(screen.getByTestId('contact-input-name'), 'Demo');
    await userEvent.type(screen.getByTestId('contact-input-phone'), '+20 (101) 234-5678');
    await userEvent.click(screen.getByTestId('btn-save-contact-modal'));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('keeps the inbox profile editor open with the same sentence', async () => {
    useInboxStore.setState({
      mode: 'live',
      panelCollapsed: false,
      active360Tab: 'profile',
      activeConversation: {
        id: 10,
        display_id: 1010,
        status: 'open',
        can_write: true,
        read_only: false,
        contact: { id: 5, name: 'Demo', email: null, phone_number: null, tags: [] },
      } as unknown as Active,
    });
    const onSave = vi.fn();
    wrap(
      <InboxCustomer360Panel
        onSaveContact={onSave}
        onJumpConversation={() => undefined}
        onOpenCreateTicket={() => undefined}
      />
    );
    await userEvent.click(screen.getByTestId('btn-edit-contact'));
    await userEvent.type(screen.getByTestId('profile-input-phone'), '01012345678');
    await userEvent.click(screen.getByTestId('btn-save-contact'));

    expect(screen.getByRole('alert')).toHaveTextContent(/country code/);
    expect(screen.getByTestId('btn-save-contact')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});
