import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth.store';
import { renderAppRouter } from './renderWithProviders';

// On a machine that runs in UTC the fault cannot be seen.
const machine = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'Africa/Cairo';
});
afterEach(() => {
  if (machine === undefined) delete process.env.TZ;
  else process.env.TZ = machine;
  vi.restoreAllMocks();
});

const DUE = '2026-12-30T15:00:30Z';

async function open(due_at: string | null) {
  useAuthStore.setState({ initialized: true, isAuthenticated: true, role: 'admin' });
  const api = useAuthStore.getState().api;
  vi.spyOn(api, 'getTicketOptions').mockRejectedValue(new Error('none'));
  vi.spyOn(api, 'listContacts').mockResolvedValue({ contacts: [], meta: { total: 0, page: 1, per_page: 50 } } as never);
  vi.spyOn(api, 'getTicket').mockResolvedValue({
    ticket: { id: 5, subject: 'Late', display_number: 'TKT-5', description_html: '<p>Hi</p>', attachments: [], due_at },
  } as never);
  const update = vi.spyOn(api, 'updateTicket').mockResolvedValue({} as never);
  renderAppRouter(['/service-desk/ticketing/5']);
  const field = (await screen.findByTestId('ticket-prop-due-date')) as HTMLInputElement;
  const save = async () => {
    fireEvent.click(screen.getByTestId('btn-ticket-form-submit'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    return (update.mock.calls[0][1] as { due_at: string | null }).due_at;
  };
  return { field, save };
}

it('a due date that nobody touched is saved as it was, to the second', async () => {
  const { field, save } = await open(DUE);
  expect(await save()).toBe(DUE);
  expect(field.value).toBe('2026-12-30T17:00');
});

it('a changed due date is the moment that was typed', async () => {
  const { field, save } = await open(DUE);
  fireEvent.change(field, { target: { value: '2026-12-30T18:00' } });
  expect(await save()).toBe('2026-12-30T16:00:00.000Z');
});

it('a due date can be taken away', async () => {
  const { field, save } = await open(DUE);
  fireEvent.change(field, { target: { value: '' } });
  expect(await save()).toBeNull();
});
