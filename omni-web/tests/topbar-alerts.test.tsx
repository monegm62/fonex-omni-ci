import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { useAuthStore } from '@/stores/auth.store';

const ALERTS = [
  { id: 8, action: 'campaign.auto_paused', target_id: '5', metadata: { name: 'Spring offer', pause_reason: 'quality' }, created_at: '' },
  { id: 7, action: 'whatsapp.token_invalid', target_id: '3', metadata: { channel: 'Acme WA' }, created_at: '' },
  { id: 6, action: 'whatsapp.csat_template_recategorized_alert', target_id: '3', metadata: { template_name: 'csat' }, created_at: '' },
  { id: 3, action: 'whatsapp.account_in_review', target_id: '7', metadata: { channel: 'Acme Three' }, created_at: '' },
  { id: 4, action: 'whatsapp.account_restricted', target_id: '9', metadata: { channel: 'Acme Two', restriction: 'account' }, created_at: '' },
  { id: 5, action: 'whatsapp.policy_violation', target_id: '3', metadata: { channel: 'Acme Demo', violation_type: 'ADULT' }, created_at: '' },
];

describe('admin alerts in the bell', () => {
  let list: ReturnType<typeof vi.fn>;
  const open = (role: 'admin' | 'agent') => {
    useAuthStore.setState({ role, activeWorkspace: { id: 1, name: 'Acme Demo' } as never });
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <OmniTopbar /> }])} />);
  };
  beforeEach(() => {
    setAppLocale('en');
    window.localStorage.removeItem('omni.alerts_seen.1');
    list = vi.fn().mockResolvedValue({ audit_logs: ALERTS });
    Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { listAdminAlerts: list });
  });

  it('counts the unseen, lists them with their pages, and remembers they were seen', async () => {
    open('admin');
    expect(await screen.findByTestId('notifications-unread-badge')).toHaveTextContent('6');
    await userEvent.click(screen.getByTestId('topbar-notifications-btn'));
    expect(screen.getByRole('link', { name: /Campaign paused.*Spring offer/ })).toHaveAttribute('href', '/setup/campaigns/5');
    expect(screen.getByRole('link', { name: /access token.*Acme WA/ })).toHaveAttribute('href', '/setup/channels/3/edit');
    expect(screen.getByRole('link', { name: /CSAT template.*csat/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /policy violation.*Acme Demo/ })).toHaveAttribute('href', '/setup/channels/3/edit');
    expect(screen.getByRole('link', { name: /restricted your account.*Acme Two/ })).toHaveAttribute('href', '/setup/channels/9/edit');
    expect(screen.getByRole('link', { name: /still reviewing your account.*Acme Three/ })).toHaveAttribute('href', '/setup/channels/7/edit');
    expect(screen.queryByText(/ADULT/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('notifications-unread-badge')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('omni.alerts_seen.1')).toBe('8');
  });

  it('asks nothing for an agent', async () => {
    open('agent');
    await waitFor(() => expect(screen.getByTestId('topbar-notifications-btn')).toBeInTheDocument());
    expect(list).not.toHaveBeenCalled();
  });
});
