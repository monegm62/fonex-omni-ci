import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { SystemHealthView } from '@/modules/system-health/SystemHealthView';
import { useAuthStore } from '@/stores/auth.store';

// Real omni-core HealthController#show (Admin) & ChannelsController#health fixtures
const CORE_ADMIN_HEALTH_FIXTURE = {
  status: 'ok',
  service: 'omni-core',
  version: '0.1.0',
  timestamp: '2026-12-23T12:00:00Z',
  checked_at: '2026-12-23T12:00:00Z',
  services: [
    { name: 'omni-core', status: 'ok', version: '0.1.0', last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'omni-core-worker', status: 'ok', version: '7.3.0', queue_latency_sec: 0.4, last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'omni-ai', status: 'ok', version: '0.2.0', last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'omni-ai-worker', status: 'ok', version: '0.2.0', queue_latency_sec: 0.1, last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'omni-flows', status: 'down', version: null, last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'omni-voice', status: 'not_installed', version: null, last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'keycloak', status: 'ok', version: null, last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'postgres', status: 'ok', version: '16.2', last_checked_at: '2026-12-23T12:00:00Z' },
    { name: 'redis', status: 'ok', version: '7.2.4', last_checked_at: '2026-12-23T12:00:00Z' },
  ],
};

const CORE_CHANNELS_HEALTH_FIXTURE = {
  channels: [
    {
      id: 11,
      inbox_id: 21,
      name: 'Support WhatsApp',
      channel_kind: 'whatsapp_cloud',
      connection_status: 'disconnected',
      status: 'disconnected' as const,
      enabled: true,
      last_inbound_at: '2026-12-23T09:00:00Z',
      edit_path: '/setup/channels/11/edit',
    },
    {
      id: 12,
      inbox_id: 22,
      name: 'Webchat Main',
      channel_kind: 'webchat',
      connection_status: 'connected',
      status: 'ok' as const,
      enabled: true,
      last_inbound_at: null,
      edit_path: '/setup/channels/12/edit',
    },
  ],
};

describe('Phase 11 B3 — System Health & Channel Health', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    void i18n.changeLanguage('en');
  });

  it('shows all 9 backend services (including Not installed) and channel Reconnect link for Admin', async () => {
    useAuthStore.setState({ installationOwner: true, role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/channels/health')) {
        return new Response(JSON.stringify(CORE_CHANNELS_HEALTH_FIXTURE), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(CORE_ADMIN_HEALTH_FIXTURE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SystemHealthView />
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('service-row-omni-voice')).toHaveTextContent('Not installed');
    expect(screen.getByTestId('service-row-omni-flows')).toHaveTextContent('Down');
    expect(screen.getByTestId('service-row-omni-core-worker')).toHaveTextContent('0.4s');
    expect(screen.getByTestId('channel-reconnect-11')).toHaveAttribute('href', '/setup/channels/11/edit');
    expect(screen.queryByTestId('channel-reconnect-12')).not.toBeInTheDocument();
  });

  it('gives an Admin who is not the installation owner the channels only', async () => {
    useAuthStore.setState({ installationOwner: false, role: 'admin', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(CORE_CHANNELS_HEALTH_FIXTURE), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SystemHealthView />
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('channel-reconnect-11')).toBeInTheDocument();
    expect(screen.queryByTestId('backend-services-card')).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.every(([url]) => String(url).endsWith('/channels/health'))).toBe(true);
  });

  it('hides backend services and channel health for non-Admin (Agent/Supervisor) and never calls /channels/health', async () => {
    useAuthStore.setState({ installationOwner: false, role: 'agent', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', service: 'omni-core', timestamp: '2026-12-23T12:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SystemHealthView />
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(await screen.findByTestId('system-health-view')).toBeInTheDocument();
    expect(screen.queryByTestId('backend-services-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('channel-health-card')).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('shows reference error message when screenshot capture is unavailable', async () => {
    useAuthStore.setState({ installationOwner: false, role: 'agent', isAuthenticated: true, initialized: true, selectedWorkspaceId: 1 });
    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SystemHealthView />
        </MemoryRouter>
      </I18nextProvider>
    );

    await user.click(screen.getByTestId('health-screenshot-btn'));
    expect(await screen.findByTestId('health-screenshot-error')).toHaveTextContent(
      'Error capturing screenshot'
    );
  });
});
