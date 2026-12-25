import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { ApiError, type WorkAvailability } from '@/app/api';
import { i18n, setAppLocale } from '@/app/i18n';
import { WorkgroupHoursView } from '@/modules/organization/WorkgroupHoursView';
import { useAuthStore } from '@/stores/auth.store';

const nine = { open: '09:00', close: '17:00' };
const week: WorkAvailability = { mode: 'same', days: { sun: nine, mon: nine, tue: null, wed: null, thu: null, fri: null, sat: null } };
const answer = (own: WorkAvailability | null) => ({
  workgroup_id: 4, timezone: 'Africa/Cairo', work_availability: own, effective_hours: week, source: own ? 'workgroup' : 'workspace',
});
const update = vi.fn();

beforeEach(() => {
  setAppLocale('en');
  vi.clearAllMocks();
  update.mockImplementation((_id: string, body: { work_availability: WorkAvailability | null }) => Promise.resolve(answer(body.work_availability)));
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, {
    getWorkgroupHours: vi.fn().mockResolvedValue(answer(null)),
    updateWorkgroupHours: update,
  });
  useAuthStore.setState({ role: 'supervisor', activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
});

function show() {
  const router = createMemoryRouter(
    [
      { path: '/supervisor/workgroups/:id/hours', element: <WorkgroupHoursView /> },
      { path: '/home', element: <p>Home</p> },
    ],
    { initialEntries: ['/supervisor/workgroups/4/hours'] }
  );
  render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );
  return router;
}

describe('the hours of a workgroup', () => {
  it('starts from the workspace hours, takes its own days and times, and saves them', async () => {
    const user = userEvent.setup();
    show();
    expect(await screen.findByTestId('workgroup-hours-source')).toBeInTheDocument();
    expect(screen.queryByTestId('hours-editor')).toBeNull();

    await user.click(screen.getByTestId('use-workspace-hours-toggle'));
    await user.click(screen.getByTestId('day-chip-mon'));
    await user.click(screen.getByTestId('day-chip-tue'));
    fireEvent.change(screen.getByTestId('open-time-same'), { target: { value: '10:00' } });
    fireEvent.change(screen.getByTestId('close-time-same'), { target: { value: '18:00' } });
    await user.click(screen.getByTestId('save-workgroup-hours-btn'));

    const ten = { open: '10:00', close: '18:00' };
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]).toEqual([
      '4',
      { work_availability: { mode: 'same', days: { sun: ten, mon: null, tue: ten, wed: null, thu: null, fri: null, sat: null } } },
    ]);
  });

  it('keeps different hours for each day, and refuses a day that closes when it opens', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByTestId('use-workspace-hours-toggle'));
    await user.click(screen.getByTestId('mode-different'));
    await user.click(screen.getByTestId('day-toggle-sun'));
    await user.click(screen.getByTestId('day-toggle-fri'));
    fireEvent.change(screen.getByTestId('open-time-fri'), { target: { value: '17:00' } });
    await user.click(screen.getByTestId('save-workgroup-hours-btn'));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(update).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('close-time-fri'), { target: { value: '02:00' } });
    expect(screen.getByTestId('next-day-badge-fri')).toBeInTheDocument();
    await user.click(screen.getByTestId('save-workgroup-hours-btn'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0]![1].work_availability).toMatchObject({
      mode: 'different', days: { sun: null, mon: nine, fri: { open: '17:00', close: '02:00' } },
    });
  });

  it('asks before leaving with unsaved changes', async () => {
    const user = userEvent.setup();
    const router = show();
    await user.click(await screen.findByTestId('use-workspace-hours-toggle'));
    void router.navigate('/home');
    await user.click(await screen.findByRole('button', { name: 'Stay' }));
    expect(router.state.location.pathname).toBe('/supervisor/workgroups/4/hours');
    void router.navigate('/home');
    await user.click(await screen.findByRole('button', { name: 'Leave Page' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
  });

  it('says so when a supervisor may not change this workgroup', async () => {
    update.mockRejectedValueOnce(new ApiError(403, 'no', {}));
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByTestId('save-workgroup-hours-btn'));
    expect(await screen.findByTestId('workgroup-hours-forbidden')).toBeInTheDocument();
  });
});
