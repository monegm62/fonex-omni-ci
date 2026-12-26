import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { i18n } from '@/app/i18n';
import { BackupCard } from '@/modules/workspaces/BackupCard';
import type { Backup } from '@/modules/workspaces/installationApi';

const PRINT = `SHA256:${'A'.repeat(43)}`;
const state = { newest: { at: 1_900_000_000, bytes: 2_500_000_000, password: false }, backup: { ok: true, at: 1, code: '' }, proved_at: 1_900_000_500 };
const empty: Backup = {
  place: null,
  settings: {},
  secret_set: false,
  place_test: 0,
  host_key_confirmed: false,
  emails: [],
  alert_test: 0,
  password_chosen_at: null,
  mail_server: true,
  server_silent: false,
  server: state,
};
const ssh: Backup = {
  ...empty,
  place: 'ssh',
  settings: { address: 'nas.example.com', user: 'demo', folder: 'backups' },
  place_test: 1,
  server: {
    ...state,
    place_test: { id: 1, ok: false, code: 'host_key', text: '' },
    fingerprint: { host: 'nas.example.com:22', print: PRINT },
    public_key: 'ssh-ed25519 AAAADEMO fonex-omni-backup',
  },
};

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let sent: Array<{ path: string; method: string; body: unknown }>;

/** Shows the card; each request that changes something gets the next answer. */
function show(first: Backup, ...next: Response[]) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if ((init?.method ?? 'GET') === 'GET') return answer({ backup: first });
    sent.push({ path: String(input).split('/installation/backup')[1], method: init!.method!, body: JSON.parse(String(init!.body)) });
    return next.shift()!;
  });
  render(
    <I18nextProvider i18n={i18n}>
      <BackupCard />
    </I18nextProvider>
  );
  return userEvent.setup();
}

beforeEach(async () => {
  vi.restoreAllMocks();
  sent = [];
  await i18n.changeLanguage('en');
});

describe('the card for backups and alerts', () => {
  it('reminds of the three choices, shows the last backup and no word about keys', async () => {
    show(empty);
    expect(await screen.findByTestId('backup-newest')).toHaveTextContent('2.5 GB');
    expect(screen.getByTestId('backup-proved')).not.toHaveTextContent('None yet');
    for (const id of ['place', 'password', 'emails']) expect(screen.getByTestId(`backup-remind-${id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('backup-more')).not.toBeInTheDocument();
    expect(screen.getByTestId('backup-card').textContent).not.toMatch(/\bkey\b/i);
  });

  it('says what is set on the server, and offers no field for it', async () => {
    show({ ...empty, server: { ...state, place_on_server: true, emails_on_server: true } });
    expect(await screen.findAllByText('Set on the server')).toHaveLength(2);
    expect(screen.queryByTestId('backup-place-select')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-emails-input')).not.toBeInTheDocument();
    expect(screen.queryByTestId('backup-remind-place')).not.toBeInTheDocument();
  });

  it('sends storage with its secret, names a wrong field, and shows the result of the test', async () => {
    const s3: Backup = { ...empty, place: 's3', settings: { endpoint: 'https://s3.example.com', bucket: 'demo', folder: '', access_key: 'DEMOKEY' }, secret_set: true, place_test: 1 };
    const user = show(
      empty,
      answer({ error: 'invalid_bucket' }, 422),
      answer({ backup: { ...s3, server: { ...state, place_test: { id: 1, ok: false, code: 'refused', text: 'SignatureDoesNotMatch' } } } })
    );
    await user.selectOptions(await screen.findByTestId('backup-place-select'), 's3');
    await user.type(screen.getByTestId('backup-endpoint'), 'https://s3.example.com');
    await user.type(screen.getByTestId('backup-bucket'), 'demo');
    await user.type(screen.getByTestId('backup-access_key'), 'DEMOKEY');
    await user.type(screen.getByTestId('backup-secret'), 'demo-secret');
    await user.click(screen.getByTestId('backup-place-save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check this field: Bucket');
    await user.click(screen.getByTestId('backup-place-save'));

    expect(await screen.findByText(/^The sign-in was refused\./)).toBeInTheDocument();
    expect(sent[1]).toEqual({
      path: '/place',
      method: 'PUT',
      body: { place: 's3', endpoint: 'https://s3.example.com', bucket: 'demo', folder: '', access_key: 'DEMOKEY', secret: 'demo-secret' },
    });
    expect(screen.getByTestId('backup-secret')).toHaveValue('');
    const more = screen.getByTestId('backup-more');
    expect(more).not.toHaveAttribute('open');
    expect(more).toHaveTextContent('SignatureDoesNotMatch');
  });

  it('opens "More" for a new server, and the owner confirms the fingerprint he sees', async () => {
    const good: Backup = { ...ssh, host_key_confirmed: true, place_test: 2, server: { ...ssh.server, place_test: { id: 2, ok: true, code: '' } } };
    const user = show(ssh, answer({ backup: good }));
    const more = await screen.findByTestId('backup-more');
    expect(more).toHaveAttribute('open');
    expect(more).toHaveTextContent('ssh-ed25519 AAAADEMO');
    await user.click(within(screen.getByTestId('backup-fingerprint')).getByRole('button', { name: 'Confirm' }));
    expect(sent).toEqual([{ path: '/place/host', method: 'PUT', body: { fingerprint: PRINT } }]);
    expect(await screen.findByText('The test worked. Backups can be saved there.')).toBeInTheDocument();
    expect(screen.getByTestId('backup-more')).not.toHaveAttribute('open');
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
  });

  it('does not offer the fingerprint of an address used before', async () => {
    show({ ...ssh, settings: { ...ssh.settings, address: 'nas2.example.com:2222' } });
    expect(await screen.findByTestId('backup-more')).not.toHaveTextContent(PRINT);
  });

  it('looks again until the server has done the test', async () => {
    const waiting: Backup = { ...empty, place: 'folder', settings: { folder: '/mnt/backup' }, place_test: 4 };
    const done: Backup = { ...waiting, server: { ...state, place_test: { id: 4, ok: true, code: '' } } };
    const answers = [waiting, done];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer({ backup: answers.length > 1 ? answers.shift() : answers[0] }));
    render(
      <I18nextProvider i18n={i18n}>
        <BackupCard />
      </I18nextProvider>
    );
    expect(await screen.findByText('Testing…')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(3100);
    vi.useRealTimers();
    expect(await screen.findByText('The test worked. Backups can be saved there.')).toBeInTheDocument();
  });

  it('sends the password once, empties the fields and says from when it opens backups', async () => {
    const chosen: Backup = { ...empty, password_chosen_at: '2030-01-02T03:04:05Z' };
    const user = show(empty, answer({ error: 'password_differs' }, 422), answer({ backup: chosen }));
    await user.type(await screen.findByTestId('backup-password-1'), 'my demo pass');
    expect(screen.getByTestId('backup-password-save')).toBeDisabled();
    await user.type(screen.getByTestId('backup-password-2'), 'my demo past');
    await user.click(screen.getByTestId('backup-password-save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords are not the same');
    await user.clear(screen.getByTestId('backup-password-2'));
    await user.type(screen.getByTestId('backup-password-2'), 'my demo pass');
    await user.click(screen.getByTestId('backup-password-save'));

    expect(await screen.findByTestId('backup-password-chosen')).toBeInTheDocument();
    expect(sent[1].body).toEqual({ password: 'my demo pass', password_confirmation: 'my demo pass' });
    expect(screen.getByTestId('backup-password-1')).toHaveValue('');
    expect(screen.getByTestId('backup-remind-next')).toBeInTheDocument();
  });

  it('takes several addresses and sends a test', async () => {
    const saved: Backup = { ...empty, emails: ['one@example.com', 'two@example.com'] };
    const failed: Backup = { ...saved, alert_test: 1, server: { ...state, alert_test: { id: 1, ok: false, code: 'auth' } } };
    const user = show(empty, answer({ backup: saved }), answer({ backup: failed }));
    await user.type(await screen.findByTestId('backup-emails-input'), 'one@example.com، two@example.com');
    await user.click(screen.getByTestId('backup-emails-save'));
    await user.click(await screen.findByRole('button', { name: 'Send a test' }));
    expect(sent[0].body).toEqual({ emails: ['one@example.com', 'two@example.com'] });
    expect(sent[1].path).toBe('/emails/test');
    expect(await screen.findByText('Username or password is incorrect')).toBeInTheDocument();
  });

  it('says in plain words what went wrong, in Arabic too', async () => {
    await i18n.changeLanguage('ar');
    show({ ...empty, server_silent: true, server: { ...state, backup: { ok: false, at: 1, code: 'no_room', text: 'df: 1 GB' }, verify: { ok: false, at: 1, code: 'running' } } });
    await waitFor(() => expect(screen.getByTestId('backup-problem')).toHaveTextContent('مكان حفظ النسخ ممتلئ'));
    expect(screen.getByTestId('backup-silent')).toBeInTheDocument();
    expect(screen.getByText('تُؤخذ نسخة احتياطية الآن.')).toBeInTheDocument();
  });

  it('does not say that the backup failed when only the copy did', async () => {
    show({ ...empty, server: { ...state, backup: { ok: false, at: 1, code: 'refused', text: '', copy: true } } });
    expect(await screen.findByTestId('backup-problem')).toHaveTextContent('The backup was made, but the copy failed: The sign-in was refused.');
  });

  it('looks again after the first password, until a backup opens with it', async () => {
    const chosen: Backup = { ...empty, password_chosen_at: '2030-01-02T03:04:05Z' };
    const running: Backup = { ...chosen, server: { ...state, backup: { ok: false, at: 1, code: 'running' } } };
    const done: Backup = { ...chosen, server: { ...state, newest: { ...state.newest, password: true } } };
    const answers = [chosen, running, done];
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer({ backup: answers.length > 1 ? answers.shift() : answers[0] }));
    render(
      <I18nextProvider i18n={i18n}>
        <BackupCard />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('backup-remind-next')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(await screen.findByText('A backup is running now.')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(10_100);
    vi.useRealTimers();
    await waitFor(() => expect(screen.queryByTestId('backup-remind-next')).not.toBeInTheDocument());
  });

  it('says which address was refused, and that the last alert was not sent', async () => {
    const saved: Backup = { ...empty, emails: ['one@example.com', 'refused@example.com'], alert_test: 1 };
    const tested = { id: 1, ok: true, code: '', at: 100, refused: ['refused@example.com'] };
    show({ ...saved, server: { ...state, alert_test: tested, alert_mail: { ok: false, code: 'auth', at: 90 } } });
    expect(await screen.findByText('The test message was sent.')).toBeInTheDocument();
    expect(screen.getByTestId('backup-refused')).toHaveTextContent('refused@example.com');
    expect(screen.queryByTestId('backup-last-alert')).not.toBeInTheDocument();
  });

  it('says that the last alert was not sent, that the choices are not used, and that a place keeps everything', async () => {
    const place: Backup = { ...empty, place: 'folder', settings: { folder: '/mnt/backup' }, place_test: 1, emails: ['one@example.com'] };
    const server = { ...state, place_test: { id: 1, ok: true, code: 'no_delete' }, alert_mail: { ok: false, code: 'auth', at: 90 }, stale: true, unreadable: ['mail'] };
    show({ ...place, server });
    expect(await screen.findByTestId('backup-last-alert')).toHaveTextContent('Username or password is incorrect');
    expect(screen.getByTestId('backup-stale')).toBeInTheDocument();
    expect(screen.getByTestId('backup-unreadable')).toBeInTheDocument();
    expect(screen.getByTestId('backup-place-result')).toHaveTextContent('cannot delete them');
  });

  it('says when it cannot be read', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    render(
      <I18nextProvider i18n={i18n}>
        <BackupCard />
      </I18nextProvider>
    );
    expect(await screen.findByText(i18n.t('common.error'))).toBeInTheDocument();
  });
});
