import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { MarketingStop } from '@/modules/contacts/MarketingStop';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const STOP = { name: 'Stop marketing messages' };
const ALLOW = { name: 'Allow marketing messages' };

function open(role: 'admin' | 'agent' | 'collaborator', optedOut: boolean, available = true) {
  useAuthStore.setState({ role });
  const request = vi.fn((_path: string, init?: RequestInit) =>
    Promise.resolve({ available, opted_out: init ? JSON.parse(String(init.body)).opted_out : optedOut })
  );
  vi.spyOn(useAuthStore.getState().api, 'request').mockImplementation(request as never);
  render(<MarketingStop contactId={7} />);
  return request;
}

describe('stopping marketing messages for a contact', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await setAppLocale('en');
  });

  it('lets an agent stop them, and not start them again', async () => {
    const request = open('agent', false);
    await userEvent.click(await screen.findByRole('button', STOP));

    expect(await screen.findByText('No marketing messages')).toBeInTheDocument();
    expect(request).toHaveBeenLastCalledWith('/contacts/7/marketing', { method: 'PUT', body: '{"opted_out":true}' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('lets an Admin allow them again', async () => {
    const request = open('admin', true);
    await userEvent.click(await screen.findByRole('button', ALLOW));

    expect(await screen.findByRole('button', STOP)).toBeInTheDocument();
    expect(request).toHaveBeenLastCalledWith('/contacts/7/marketing', { method: 'PUT', body: '{"opted_out":false}' });
  });

  it('shows a Collaborator the state only, and nothing for a contact without a number', async () => {
    open('collaborator', true);
    expect(await screen.findByText('No marketing messages')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows nothing for a contact without a number', async () => {
    const request = open('agent', false, false);
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(screen.queryByTestId('marketing-stop')).not.toBeInTheDocument();
  });

  it('says when the change was not saved', async () => {
    const request = open('agent', false);
    const pushToast = vi.spyOn(useUiStore.getState(), 'pushToast');
    const button = await screen.findByRole('button', STOP);
    request.mockRejectedValueOnce(new Error('offline'));
    await userEvent.click(button);

    await waitFor(() => expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' })));
    expect(screen.getByRole('button', STOP)).toBeEnabled();
  });
});
