import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppLocale } from '@/app/i18n';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { useAuthStore } from '@/stores/auth.store';

const ALERTS = [
  { id: 8, action: 'campaign.auto_paused', target_id: '5', metadata: { name: 'Spring offer', pause_reason: 'quality' }, created_at: '' },
  { id: 1, action: 'meta.page_policy_enforcement', target_id: '11', metadata: { channel: 'Acme Page', action: 'warning' }, created_at: '' },
  { id: 2, action: 'meta.page_policy_enforcement', target_id: '12', metadata: { channel: 'Second Page', action: 'restricted', restriction: 'page_read_only' }, created_at: '' },
  { id: 9, action: 'comment_rule.paused', target_id: '13', metadata: { name: 'Prices' }, created_at: '' },
  { id: 7, action: 'whatsapp.token_invalid', target_id: '3', metadata: { channel: 'Acme WA' }, created_at: '' },
  { id: 6, action: 'whatsapp.csat_template_recategorized_alert', target_id: '3', metadata: { template_name: 'csat' }, created_at: '' },
  { id: 3, action: 'whatsapp.account_in_review', target_id: '7', metadata: { channel: 'Acme Three' }, created_at: '' },
  { id: 4, action: 'whatsapp.account_restricted', target_id: '9', metadata: { channel: 'Acme Two', restriction: 'account' }, created_at: '' },
  { id: 10, action: 'whatsapp.account_restricted', target_id: '14', metadata: { channel: 'Acme Four', restriction: 'portfolio_pacing' }, created_at: '' },
  { id: 11, action: 'whatsapp.app_webhook_missing', target_id: '15', metadata: { channel: 'Acme Five' }, created_at: '' },
  { id: 12, action: 'whatsapp.quality_dropped', target_id: '16', metadata: { channel: 'Acme Six', quality_rating: 'YELLOW' }, created_at: '' },
  { id: 13, action: 'campaign.auto_paused', target_id: '77', metadata: { name: 'Order shipped', pause_reason: 'quality', origin: 'store_event' }, created_at: '' },
  { id: 14, action: 'store_events.template_unusable', target_id: '2', metadata: { event_type: 'order_shipped', template_name: 'shipped_v1' }, created_at: '' },
  { id: 15, action: 'store_events.template_category_notice', target_id: '3', metadata: { template_name: 'placed_v1', new_category: 'MARKETING', on: '2027-01-05' }, created_at: '' },
  { id: 16, action: 'whatsapp.account_restricted', target_id: '18', metadata: { channel: 'Acme Eight', restriction: 'billing' }, created_at: '' },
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
    expect(await screen.findByTestId('notifications-unread-badge')).toHaveTextContent('16');
    await userEvent.click(screen.getByTestId('topbar-notifications-btn'));
    expect(screen.getByRole('link', { name: /Campaign paused.*Spring offer/ })).toHaveAttribute('href', '/setup/campaigns/5');
    expect(screen.getByRole('link', { name: /access token.*Acme WA/ })).toHaveAttribute('href', '/setup/channels/3/edit');
    expect(screen.getByRole('link', { name: /CSAT template.*csat/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /policy violation.*Acme Demo/ })).toHaveAttribute('href', '/setup/channels/3/edit');
    expect(screen.getByRole('link', { name: /restricted your account.*Acme Two/ })).toHaveAttribute('href', '/setup/channels/9/edit');
    expect(screen.getByRole('link', { name: /still reviewing your account.*Acme Three/ })).toHaveAttribute('href', '/setup/channels/7/edit');
    expect(screen.getByRole('link', { name: /page policy warning.*Acme Page/ })).toHaveAttribute('href', '/setup/channels/11/edit');
    expect(screen.getByRole('link', { name: /restricted the page.*Second Page · page_read_only/ })).toHaveAttribute('href', '/setup/channels/12/edit');
    expect(screen.getByRole('link', { name: /auto private reply rule.*Prices/ })).toHaveAttribute('href', '/setup/auto-private-replies');
    expect(screen.getByRole('link', { name: /holding back messages.*Acme Four/ })).toHaveAttribute('href', '/setup/channels/14/edit');
    expect(screen.getByRole('link', { name: /have not arrived yet.*Acme Five/ })).toHaveAttribute('href', '/setup/channels/15/edit');
    expect(screen.getByRole('link', { name: /number quality dropped.*Acme Six · Medium/ })).toHaveAttribute('href', '/setup/channels/16/edit');
    expect(screen.getByRole('link', { name: /Store notifications.*Order shipped/ })).toHaveAttribute('href', '/setup/store-messages');
    expect(screen.getByRole('link', { name: /no longer approved.*Order shipped · shipped_v1/ })).toHaveAttribute('href', '/setup/store-messages');
    expect(screen.getByRole('link', { name: /change the category.*placed_v1 · Marketing · 2027-01-05/ })).toHaveAttribute('href', '/setup/store-messages');
    expect(screen.getByRole('link', { name: /Payment problem with Meta.*Acme Eight/ })).toHaveAttribute('href', '/setup/channels/18/edit');
    expect(screen.queryByText(/ADULT/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('notifications-unread-badge')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('omni.alerts_seen.1')).toBe('16');
  });

  it('asks nothing for an agent', async () => {
    open('agent');
    await waitFor(() => expect(screen.getByTestId('topbar-notifications-btn')).toBeInTheDocument());
    expect(list).not.toHaveBeenCalled();
  });
});
