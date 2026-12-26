import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { Field, inputClass } from './CompanyDialogs';
import { installationApi, type Backup, type BackupPlace, type ServerProblem } from './installationApi';

const PLACES: BackupPlace[] = ['folder', 'ssh', 's3'];
const FIELDS: Record<BackupPlace, string[]> = {
  folder: ['folder'],
  ssh: ['address', 'user', 'folder'],
  s3: ['endpoint', 'bucket', 'folder', 'access_key'],
};
const LABELS: Record<string, string> = {
  folder: 'backup.folder',
  address: 'businessInfo.address',
  endpoint: 'businessInfo.address',
  user: 'storeMessages.user',
  bucket: 'backup.bucket',
  access_key: 'backup.accessKey',
  secret: 'storeMessages.secret',
};
const MIN_PASSWORD = 12;

type Save = (action: (api: ReturnType<typeof installationApi>) => Promise<{ backup: Backup }>, said?: string) => Promise<boolean>;

/** Where the backups go, the password that opens them on a new server, and who hears when something fails. */
export function BackupCard() {
  const { t, i18n } = useTranslation();
  const [backup, setBackup] = useState<Backup | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setBackup((await installationApi(useAuthStore.getState().api).backup()).backup ?? null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // The scripts on the server do a test and write the answer: look until it is there.
  const testing = backup !== null && backup.place !== null && !backup.server.place_on_server && backup.server.place_test?.id !== backup.place_test;
  const mailing = backup !== null && backup.alert_test > 0 && backup.server.alert_test?.id !== backup.alert_test;
  const waiting = (testing || mailing || backup?.server.newest === undefined) && !backup?.server_silent;
  // After the first password the server makes a backup at once.
  const coming = !!backup?.password_chosen_at && !backup.server.newest?.password;
  useEffect(() => {
    if (!backup || !(waiting || coming)) return;
    const timer = setTimeout(() => void load(), waiting ? 3000 : 10_000);
    return () => clearTimeout(timer);
  }, [backup, waiting, coming, load]);

  if (!backup) {
    return (
      <OmniCard data-testid="backup-card">
        <p className="text-sm text-[var(--omni-text-secondary)]">{t(failed ? 'common.error' : 'common.loading')}</p>
      </OmniCard>
    );
  }

  const { server } = backup;
  const time = (seconds: number) => new Date(seconds * 1000).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const size = (bytes: number) => {
    const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, 'gigabyte'] : [bytes / 1e6, 'megabyte'];
    return new Intl.NumberFormat(i18n.language, { style: 'unit', unit, maximumFractionDigits: 1 }).format(value);
  };
  const running = server.backup?.code === 'running' || server.verify?.code === 'running';
  const problem = [server.backup, server.verify].find((state) => state && !state.ok && state.code !== 'running');

  return (
    <OmniCard data-testid="backup-card" className="space-y-6">
      <div className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {t('backup.title')}
          <InfoTip text={t('backup.info')} testId="backup-info" />
        </h2>
        {backup.server_silent && <Reminder testId="backup-silent">{t('backup.silent')}</Reminder>}
        {server.stale && <Reminder testId="backup-stale">{t('backup.stale')}</Reminder>}
        {!!server.unreadable?.length && <Reminder testId="backup-unreadable">{t('backup.unreadable')}</Reminder>}
        <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
          <div data-testid="backup-newest">
            <dt className="text-[var(--omni-text-secondary)]">{t('backup.newest')}</dt>
            <dd className="font-medium">{server.newest ? `${time(server.newest.at)} · ${size(server.newest.bytes)}` : t('backup.none')}</dd>
          </div>
          <div data-testid="backup-proved">
            <dt className="flex items-center gap-1 text-[var(--omni-text-secondary)]">
              {t('backup.proved')}
              <InfoTip text={t('backup.provedInfo')} />
            </dt>
            <dd className="font-medium">{server.proved_at ? time(server.proved_at) : t('backup.none')}</dd>
          </div>
        </dl>
        {running && (
          <p role="status" className="text-[13px]">
            {t('backup.running')}
          </p>
        )}
        {problem && (
          <div data-testid="backup-problem" role="status">
            <p className="text-[13px] font-medium text-[var(--omni-danger)]">
              {t(problem !== server.backup ? 'backup.verifyFailed' : problem.copy ? 'backup.copyFailed' : 'backup.failed')} <Reason problem={problem} />
            </p>
            <More text={problem.text} />
          </div>
        )}
      </div>
      <PlaceForm backup={backup} testing={testing} onSaved={setBackup} />
      <PasswordForm backup={backup} onSaved={setBackup} />
      <EmailForm backup={backup} mailing={mailing} onSaved={setBackup} />
    </OmniCard>
  );
}

function Reminder({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p role="status" data-testid={testId} className="rounded-md bg-[var(--omni-badge-warn-bg)] px-3 py-2 text-[13px] text-[#B54708]">
      {children}
    </p>
  );
}

function Reason({ problem }: { problem: ServerProblem }) {
  const { t, i18n } = useTranslation();
  const key = [`backup.reason.${problem.code}`, `mailServer.reason.${problem.code}`].find((name) => i18n.exists(name));
  return <>{t(key ?? 'backup.reason.other')}</>;
}

/** What only a technician reads: closed until it is needed. */
function More({ text, open = false, children }: { text?: string; open?: boolean; children?: ReactNode }) {
  const { t } = useTranslation();
  if (!text && !children) return null;
  return (
    <details key={String(open)} open={open} data-testid="backup-more" className="mt-2 text-[13px]">
      <summary className="cursor-pointer text-[var(--omni-primary)]">{t('backup.more')}</summary>
      <div className="mt-2 space-y-3">
        {children}
        {text && (
          <p dir="ltr" className="font-mono text-xs break-all">
            {text}
          </p>
        )}
      </div>
    </details>
  );
}

/** One request at a time; the answer is the whole card again. */
function useSave(onSaved: (backup: Backup) => void) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save: Save = async (action, said) => {
    setBusy(true);
    setError('');
    try {
      onSaved((await action(installationApi(useAuthStore.getState().api))).backup);
      if (said) useUiStore.getState().pushToast({ type: 'success', title: t(said) });
      return true;
    } catch (err) {
      const code = (err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined) ?? '';
      const field = LABELS[code.replace(/^invalid_/, '')];
      if (field) setError(t('backup.error.field', { field: t(field) }));
      else setError(t(i18n.exists(`backup.error.${code}`) ? `backup.error.${code}` : 'common.error'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const alert = error && (
    <p role="alert" className="text-[13px] font-medium text-[var(--omni-danger)]">
      {error}
    </p>
  );
  return { busy, save, alert };
}

function Heading({ text, info, onServer, testId }: { text: string; info: string; onServer?: boolean; testId: string }) {
  const { t } = useTranslation();
  return (
    <h3 className="flex items-center gap-2 text-sm font-semibold">
      {text}
      <InfoTip text={info} testId={testId} />
      {onServer && <OmniBadge tone="info">{t('backup.onServer')}</OmniBadge>}
    </h3>
  );
}

interface Part {
  backup: Backup;
  onSaved: (backup: Backup) => void;
}

function PlaceForm({ backup, testing, onSaved }: Part & { testing: boolean }) {
  const { t } = useTranslation();
  const disksId = useId();
  const { server } = backup;
  const [place, setPlace] = useState<BackupPlace | ''>(backup.place ?? '');
  const [settings, setSettings] = useState<Record<string, string>>(backup.settings);
  const [secret, setSecret] = useState('');
  const { busy, save, alert } = useSave(onSaved);

  const fields = place ? FIELDS[place] : [];
  const dirty = place !== (backup.place ?? '') || secret !== '' || fields.some((key) => (settings[key] ?? '') !== (backup.settings[key] ?? ''));
  const result = !dirty && !testing && backup.place ? server.place_test : null;
  const refused = result && !result.ok ? result : null;
  // The other server must know this one, and the owner must know the other one: both are shown under "More".
  const setup = backup.place === 'ssh' && !dirty;
  const address = backup.settings.address?.includes(':') ? backup.settings.address : `${backup.settings.address}:22`;
  const print = server.fingerprint?.host === address ? server.fingerprint.print : null;
  const unconfirmed = !backup.host_key_confirmed || refused?.code === 'host_key_changed';

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const body = Object.fromEntries(fields.map((key) => [key, settings[key] ?? '']));
    if (await save((api) => api.setBackupPlace({ ...body, place, secret: place === 's3' ? secret : undefined }), 'mailServer.saved')) setSecret('');
  }

  return (
    <form onSubmit={(event) => void submit(event)} data-testid="backup-place" className="space-y-3 border-t border-[var(--omni-border)] pt-4">
      <Heading text={t('backup.place.title')} info={t('backup.place.info')} testId="backup-place-info" onServer={server.place_on_server} />
      {!server.place_on_server && (
        <>
          {!backup.place && <Reminder testId="backup-remind-place">{t('backup.remind.place')}</Reminder>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('backup.place.title')}>
              <select data-testid="backup-place-select" className={inputClass} value={place} onChange={(e) => setPlace(e.target.value as BackupPlace | '')}>
                <option value="">{t('backup.place.none')}</option>
                {PLACES.map((value) => (
                  <option key={value} value={value}>
                    {t(`backup.place.${value}`)}
                  </option>
                ))}
              </select>
            </Field>
            {fields.map((key) => (
              <Field key={`${place}-${key}`} label={t(LABELS[key])}>
                <input
                  dir="ltr"
                  autoComplete="off"
                  maxLength={255}
                  data-testid={`backup-${key}`}
                  className={inputClass}
                  list={place === 'folder' ? disksId : undefined}
                  value={settings[key] ?? ''}
                  onChange={(e) => setSettings({ ...settings, [key]: e.target.value })}
                />
              </Field>
            ))}
            {place === 's3' && (
              <Field label={t('storeMessages.secret')}>
                <input
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  data-testid="backup-secret"
                  className={inputClass}
                  placeholder={backup.secret_set ? t('agenticAi.mcps.form.saved') : ''}
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
              </Field>
            )}
          </div>
          <datalist id={disksId}>{server.disks?.map((disk) => <option key={disk.folder} value={disk.folder} />)}</datalist>
          {alert}
          <div role="status" data-testid="backup-place-result" className="text-[13px] font-medium">
            {testing && !dirty && t('accountSettings.transcription.testing')}
            {result?.ok && t(result.code === 'no_delete' ? 'backup.place.testNoDelete' : 'backup.place.testOk')}
            {refused && (
              <span className="text-[var(--omni-danger)]">
                <Reason problem={refused} />
              </span>
            )}
          </div>
          {(setup || refused?.text) && (
            <More text={refused?.text} open={setup && !!refused && ['host_key', 'host_key_changed', 'refused'].includes(refused.code)}>
              {setup && print && (
                <div data-testid="backup-fingerprint">
                  <Label text={t('backup.fingerprint')} info={t('backup.fingerprintInfo')} />
                  <p dir="ltr" className="font-mono text-xs break-all select-all">
                    {print}
                  </p>
                  {unconfirmed && (
                    <OmniButton type="button" variant="secondary" disabled={busy} onClick={() => void save((api) => api.confirmBackupHost(print))}>
                      {t('invitations.confirm')}
                    </OmniButton>
                  )}
                </div>
              )}
              {setup && server.public_key && (
                <div data-testid="backup-public-key">
                  <Label text={t('backup.publicKey')} info={t('backup.publicKeyInfo')} />
                  <p dir="ltr" className="font-mono text-xs break-all select-all">
                    {server.public_key}
                  </p>
                </div>
              )}
            </More>
          )}
          <div className="flex justify-end gap-2">
            {backup.place && (
              <OmniButton type="button" variant="secondary" disabled={busy || dirty || testing} onClick={() => void save((api) => api.testBackupPlace())}>
                {t('accountSettings.transcription.testButton')}
              </OmniButton>
            )}
            <OmniButton type="submit" data-testid="backup-place-save" disabled={busy || !dirty}>
              {t('common.save')}
            </OmniButton>
          </div>
        </>
      )}
    </form>
  );
}

function Label({ text, info }: { text: string; info: string }) {
  return (
    <p className="flex items-center gap-1 text-[var(--omni-text-secondary)]">
      {text}
      <InfoTip text={info} />
    </p>
  );
}

function PasswordForm({ backup, onSaved }: Part) {
  const { t, i18n } = useTranslation();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, save, alert } = useSave(onSaved);
  const chosen = backup.password_chosen_at;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (await save((api) => api.setBackupPassword(password, again), 'mailServer.saved')) {
      setPassword('');
      setAgain('');
    }
  }

  const input = (label: string, value: string, set: (value: string) => void, testId: string) => (
    <Field label={label}>
      <input
        type="password"
        dir="auto"
        autoComplete="new-password"
        maxLength={200}
        data-testid={testId}
        className={inputClass}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );

  return (
    <form onSubmit={(event) => void submit(event)} data-testid="backup-password" className="space-y-3 border-t border-[var(--omni-border)] pt-4">
      <Heading text={t('backup.password.title')} info={t('backup.password.info')} testId="backup-password-info" />
      {!chosen && <Reminder testId="backup-remind-password">{t('backup.remind.password')}</Reminder>}
      {chosen && (
        <p className="text-[13px]" data-testid="backup-password-chosen">
          {t('backup.password.chosen', { date: new Date(chosen).toLocaleDateString(i18n.language) })}
        </p>
      )}
      {chosen && backup.server.newest && !backup.server.newest.password && (
        <Reminder testId="backup-remind-next">{t('backup.remind.next')}</Reminder>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {input(t('channels.password'), password, setPassword, 'backup-password-1')}
        {input(t('backup.password.again'), again, setAgain, 'backup-password-2')}
      </div>
      {alert}
      <div className="flex justify-end">
        <OmniButton type="submit" data-testid="backup-password-save" disabled={busy || password.trim().length < MIN_PASSWORD || !again}>
          {t('common.save')}
        </OmniButton>
      </div>
    </form>
  );
}

function EmailForm({ backup, mailing, onSaved }: Part & { mailing: boolean }) {
  const { t } = useTranslation();
  const { server } = backup;
  const saved = backup.emails.join(', ');
  const [text, setText] = useState(saved);
  const { busy, save, alert } = useSave(onSaved);
  const emails = text.split(/[,;،؛\s]+/).filter(Boolean);
  const dirty = emails.join(', ') !== saved;
  const result = !dirty && !mailing && backup.emails.length > 0 ? server.alert_test : null;
  // A test that came later says more than the last alert.
  const last = server.alert_mail && (server.alert_mail.at ?? 0) > (server.alert_test?.at ?? 0) ? server.alert_mail : null;
  const refused = (result ?? last)?.refused ?? [];

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    await save((api) => api.setBackupEmails(emails), 'mailServer.saved');
  }

  return (
    <form onSubmit={(event) => void submit(event)} data-testid="backup-emails" className="space-y-3 border-t border-[var(--omni-border)] pt-4">
      <Heading text={t('backup.emails.title')} info={t('backup.emails.info')} testId="backup-emails-info" onServer={server.emails_on_server} />
      {!server.emails_on_server && (
        <>
          {backup.emails.length === 0 && !server.webhook_on_server && <Reminder testId="backup-remind-emails">{t('backup.remind.emails')}</Reminder>}
          {backup.emails.length > 0 && !backup.mail_server && <Reminder testId="backup-remind-mail-server">{t('backup.reason.no_mail_server')}</Reminder>}
          <Field label={t('organization.emailAddress')}>
            <input dir="ltr" autoComplete="off" data-testid="backup-emails-input" className={inputClass} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          {alert}
          <div role="status" data-testid="backup-emails-result" className="text-[13px] font-medium">
            {mailing && !dirty && t('accountSettings.transcription.testing')}
            {result?.ok && t('backup.emails.testOk')}
            {result && !result.ok && (
              <span className="text-[var(--omni-danger)]">
                <Reason problem={result} />
              </span>
            )}
            {last && !last.ok && (
              <p data-testid="backup-last-alert" className="text-[var(--omni-danger)]">
                {t('backup.emails.lastFailed')} <Reason problem={last} />
              </p>
            )}
            {refused.length > 0 && (
              <p data-testid="backup-refused" className="text-[var(--omni-danger)]">
                {t('backup.emails.refused')} <bdi>{refused.join(', ')}</bdi>
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2">
            {backup.emails.length > 0 && (
              <OmniButton type="button" variant="secondary" disabled={busy || dirty || mailing} onClick={() => void save((api) => api.testBackupAlert())}>
                {t('backup.emails.test')}
              </OmniButton>
            )}
            <OmniButton type="submit" data-testid="backup-emails-save" disabled={busy || !dirty}>
              {t('common.save')}
            </OmniButton>
          </div>
        </>
      )}
    </form>
  );
}
