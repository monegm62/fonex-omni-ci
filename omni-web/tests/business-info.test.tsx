import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import type { BusinessInfoResponse, WorkgroupHoursResponse } from '@/app/api';
import { RequireRole } from '@/app/RequireRole';
import { BusinessInfoView } from '@/modules/organization/BusinessInfoView';
import { WorkgroupHoursView } from '@/modules/organization/WorkgroupHoursView';
import { WorkgroupsListView } from '@/modules/workgroups/WorkgroupsListView';
import { isNightShift, validateAvailability } from '@/modules/organization/hours';
import { useAuthStore } from '@/stores/auth.store';

// Real omni-core BusinessInfoController#show fixture (Admin)
const CORE_BUSINESS_INFO_FIXTURE: BusinessInfoResponse = {
  workspace_id: 7,
  timezone: 'Africa/Cairo',
  business_profile: {
    business_name: 'Nile Demo Support',
    website: 'https://nile-demo.example',
    phone: '22001100',
    phone_country: '+20',
    country: 'Egypt',
    address: '10 Tahrir Square',
    instagram: 'https://instagram.com/nile-demo',
    facebook: null,
    x_twitter: null,
    whatsapp: null,
    contact_email: 'admin@nile-demo.local',
  },
  logo_url: null,
  work_availability: {
    mode: 'different',
    days: {
      sun: null,
      mon: { open: '09:00', close: '17:00' },
      tue: { open: '09:00', close: '17:00' },
      wed: { open: '09:00', close: '17:00' },
      thu: { open: '09:00', close: '17:00' },
      fri: { open: '22:00', close: '06:00' },
      sat: null,
    },
  },
};

// Real omni-core WorkgroupHoursController#show fixture (Assigned Supervisor / Admin)
const CORE_WG_HOURS_FIXTURE: WorkgroupHoursResponse = {
  workgroup_id: 12,
  timezone: 'Africa/Cairo',
  work_availability: {
    mode: 'same',
    days: {
      sun: { open: '22:00', close: '06:00' },
      mon: { open: '22:00', close: '06:00' },
      tue: { open: '22:00', close: '06:00' },
      wed: { open: '22:00', close: '06:00' },
      thu: { open: '22:00', close: '06:00' },
      fri: null,
      sat: null,
    },
  },
  effective_hours: {
    mode: 'same',
    days: {
      sun: { open: '22:00', close: '06:00' },
      mon: { open: '22:00', close: '06:00' },
      tue: { open: '22:00', close: '06:00' },
      wed: { open: '22:00', close: '06:00' },
      thu: { open: '22:00', close: '06:00' },
      fri: null,
      sat: null,
    },
  },
  source: 'workgroup',
};

function renderWithRouter(initialPath: string, routes: Parameters<typeof createMemoryRouter>[0]) {
  const router = createMemoryRouter(routes, { initialEntries: [initialPath] });
  return render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );
}

describe('Phase 11 B1 — Business Info & Workgroup Hours', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
  });

  it('validates night shifts (close < open) as valid and rejects equal open/close', () => {
    expect(isNightShift({ open: '22:00', close: '06:00' })).toBe(true);
    expect(isNightShift({ open: '09:00', close: '17:00' })).toBe(false);

    const nightErrors = validateAvailability(CORE_BUSINESS_INFO_FIXTURE.work_availability!);
    expect(nightErrors).toEqual({});

    const equalErrors = validateAvailability({
      mode: 'same',
      days: {
        sun: { open: '09:00', close: '09:00' },
        mon: null,
        tue: null,
        wed: null,
        thu: null,
        fri: null,
        sat: null,
      },
    });
    expect(equalErrors).toEqual({ sun: 'zero' });
  });

  it('loads real omni-core business-info fixture, shows "next day" badge on night shift, and saves normalized https URL', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    const user = userEvent.setup();
    let savedBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/business-info') && init?.method === 'PUT') {
        savedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ...CORE_BUSINESS_INFO_FIXTURE,
            business_profile: {
              ...CORE_BUSINESS_INFO_FIXTURE.business_profile,
              ...(savedBody.business_profile as Record<string, unknown>),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(CORE_BUSINESS_INFO_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    renderWithRouter('/organization/business-info', [
      { path: '/organization/business-info', element: <BusinessInfoView /> },
    ]);

    expect(await screen.findByTestId('business-name-input')).toHaveValue('Nile Demo Support');
    expect(screen.getByTestId('contact-email')).toHaveValue('admin@nile-demo.local');
    expect(screen.getByTestId('next-day-badge-fri')).toHaveTextContent('next day');

    const nameInput = screen.getByTestId('business-name-input');
    await user.clear(nameInput);
    await user.type(nameInput, 'Delta Support');
    await user.click(screen.getByTestId('save-business-info-btn'));

    await waitFor(() => expect(savedBody).not.toBeNull());
    expect((savedBody!.business_profile as Record<string, unknown>).business_name).toBe('Delta Support');
    expect((savedBody!.business_profile as Record<string, unknown>).website).toBe('https://nile-demo.example');
  });

  it('sets quiet hours, Off by default, and refuses two equal times', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    const user = userEvent.setup();
    const stored = { ...CORE_BUSINESS_INFO_FIXTURE, quiet_hours: { enabled: false, from: '22:00', to: '08:00' } };
    const saved: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = init?.method === 'PUT' ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (body) saved.push(body);
      return new Response(JSON.stringify({ ...stored, ...(body ? { quiet_hours: body.quiet_hours } : {}) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    renderWithRouter('/organization/business-info', [
      { path: '/organization/business-info', element: <BusinessInfoView /> },
    ]);

    const toggle = await screen.findByRole('switch', { name: 'Quiet hours' });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByTestId('quiet-from')).toBeNull();
    await user.click(toggle);
    fireEvent.change(screen.getByTestId('quiet-from'), { target: { value: '08:00' } });
    await user.click(screen.getByTestId('save-business-info-btn'));
    expect(await screen.findByTestId('business-info-save-error')).toHaveTextContent('Choose two different times.');
    expect(saved).toHaveLength(0);

    fireEvent.change(screen.getByTestId('quiet-from'), { target: { value: '23:00' } });
    await user.click(screen.getByTestId('save-business-info-btn'));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].quiet_hours).toEqual({ enabled: true, from: '23:00', to: '08:00' });
  });

  it('displays server 422 logo error right at the logo field', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/business-info/logo') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ error: 'unprocessable_entity', message: 'Only PNG and JPEG images are allowed' }),
          { status: 422, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(CORE_BUSINESS_INFO_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    renderWithRouter('/organization/business-info', [
      { path: '/organization/business-info', element: <BusinessInfoView /> },
    ]);

    await screen.findByTestId('update-logo-btn');
    await user.click(screen.getByTestId('update-logo-btn'));

    const fakePng = new File(['<svg></svg>'], 'spoof.png', { type: 'image/png' });
    await user.upload(screen.getByTestId('logo-file-input'), fakePng);

    expect(await screen.findByTestId('logo-modal-error')).toHaveTextContent(
      'Only PNG and JPEG images are allowed'
    );
  });

  it('prompts unsaved-changes confirmation on Discard and resets form', async () => {
    useAuthStore.setState({ role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(CORE_BUSINESS_INFO_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    renderWithRouter('/organization/business-info', [
      { path: '/organization/business-info', element: <BusinessInfoView /> },
    ]);

    const nameInput = await screen.findByTestId('business-name-input');
    await user.type(nameInput, ' Edited');
    await user.click(screen.getByTestId('discard-button'));

    expect(await screen.findByText('Unsaved Changes')).toBeInTheDocument();
    await user.click(screen.getByTestId('unsaved-leave-btn'));
    expect(screen.getByTestId('business-name-input')).toHaveValue('Nile Demo Support');
  });

  it('shows workgroup hours link ONLY when can_manage_hours is true, and shows 403 view for unassigned supervisor', async () => {
    useAuthStore.setState({ role: 'supervisor', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/workgroups/99/hours')) {
        return new Response(
          JSON.stringify({ error: 'forbidden', message: 'Only a supervisor of this workgroup or an admin can manage its hours' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/workgroups/12/hours')) {
        return new Response(JSON.stringify(CORE_WG_HOURS_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          workgroups: [
            {
              id: 12,
              name: 'My Desk',
              description: '',
              priority: 1,
              allow_agent_readiness: true,
              routing_strategy: 'round_robin',
              max_concurrent_conversations: 5,
              handover_timeout_sec: 120,
              chatwoot_team_id: null,
              members_count: 2,
              inbox_ids: [],
              can_manage_hours: true,
            },
            {
              id: 99,
              name: 'Other Desk',
              description: '',
              priority: 2,
              allow_agent_readiness: true,
              routing_strategy: 'round_robin',
              max_concurrent_conversations: 5,
              handover_timeout_sec: 120,
              chatwoot_team_id: null,
              members_count: 1,
              inbox_ids: [],
              can_manage_hours: false,
            },
          ],
          total: 2,
          filtered_by_assigned: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const { unmount } = renderWithRouter('/supervisor/workgroups', [
      { path: '/supervisor/workgroups', element: <WorkgroupsListView /> },
    ]);

    expect(await screen.findByTestId('hours-workgroup-12')).toBeInTheDocument();
    expect(screen.queryByTestId('hours-workgroup-99')).not.toBeInTheDocument();
    unmount();

    // Unassigned supervisor visiting /supervisor/workgroups/99/hours gets 403 view
    renderWithRouter('/supervisor/workgroups/99/hours', [
      { path: '/supervisor/workgroups/:id/hours', element: <WorkgroupHoursView /> },
    ]);
    expect(await screen.findByTestId('workgroup-hours-forbidden')).toBeInTheDocument();
  });

  it('blocks an agent from Business Info via RequireRole', async () => {
    useAuthStore.setState({ role: 'agent', isAuthenticated: true, initialized: true, selectedWorkspaceId: 7 });
    renderWithRouter('/organization/business-info', [
      {
        path: '/organization/business-info',
        element: (
          <RequireRole min="admin">
            <BusinessInfoView />
          </RequireRole>
        ),
      },
      { path: '/access-denied', element: <div data-testid="denied-page">Access Denied</div> },
    ]);

    expect(await screen.findByTestId('denied-page')).toBeInTheDocument();
  });
});
