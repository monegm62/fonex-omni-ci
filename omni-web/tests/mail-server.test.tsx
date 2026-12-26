import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n, setAppLocale } from '@/app/i18n';
import { OmniTopbar } from '@/components/shell/OmniTopbar';
import { MailServerForm } from '@/modules/organization/MailServerForm';
import { useAuthStore } from '@/stores/auth.store';

const server = {
  enabled: false,
  host: 'smtp.example.com',
  port: 587,
  security: 'starttls',
  username: 'mailer',
  password_set: true,
  sender_name: '',
  sender_email: 'a@example.com',
  failing: null,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = [string, string, string | undefined];

function serve(answer: (method: string) => Response): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET';
    calls.push([method, String(input), init?.body as string | undefined]);
    return answer(method);
  });
  return calls;
}

const show = (scope: 'company' | 'installation') =>
  render(
    <I18nextProvider i18n={i18n}>
      <MailServerForm scope={scope} />
    </I18nextProvider>
  );

describe('the Email screen', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAppLocale('en');
  });

  it('never fills in the password, and sends one only when it is typed', async () => {
    const calls = serve(() => json({ mail_server: server }));
    const user = userEvent.setup();
    show('company');

    const password = await screen.findByTestId('mail-password');
    expect(password).toHaveValue('');
    expect(screen.getByTestId('mail-save')).toBeDisabled();

    await user.type(screen.getByTestId('mail-sender_name'), 'Acme');
    // The test is of what is saved.
    expect(screen.getByTestId('mail-test')).toBeDisabled();
    await user.click(screen.getByTestId('mail-save'));

    const put = calls.find(([method]) => method === 'PUT')!;
    expect(put[1]).toMatch(/\/mail-server$/);
    expect(JSON.parse(put[2]!)).toMatchObject({ sender_name: 'Acme', host: 'smtp.example.com' });
    expect(JSON.parse(put[2]!)).not.toHaveProperty('password');
  });

  it('says why the test failed', async () => {
    const calls = serve((method) => json(method === 'POST' ? { ok: false, reason: 'auth' } : { mail_server: server }));
    show('installation');

    await userEvent.click(await screen.findByTestId('mail-test'));

    expect(await screen.findByTestId('mail-test-result')).toHaveTextContent(
      'SMTP server check failed. Username or password is incorrect'
    );
    expect(calls.find(([method]) => method === 'POST')![1]).toMatch(/\/installation\/mail-server\/test$/);
  });

  it('shows the words of a refusal', async () => {
    serve((method) =>
      method === 'PUT' ? json({ error: 'password_required', message: 'x' }, 422) : json({ mail_server: server })
    );
    const user = userEvent.setup();
    show('company');

    await user.type(await screen.findByTestId('mail-host'), '.eg');
    await user.click(screen.getByTestId('mail-save'));

    expect(await screen.findByTestId('mail-error')).toHaveTextContent('Enter the password');
  });

  it("tells the installation owner in the bell that the installation's server is failing", async () => {
    serve(() => json({ mail_server: { ...server, failing: { reason: 'timeout', alert_id: 9 } } }));
    useAuthStore.setState({ role: null, activeWorkspace: null, installationOwner: true });
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <OmniTopbar /> }])} />);

    await userEvent.click(await screen.findByTestId('topbar-notifications-btn'));

    const alert = await screen.findByRole('link', { name: /Email is not being sent.*timed out/ });
    expect(alert).toHaveAttribute('href', '/workspaces');
  });
});
