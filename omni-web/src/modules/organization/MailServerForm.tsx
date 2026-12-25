import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { mailServerApi, type MailScope, type MailSecurity, type MailServer, type MailServerInput } from './mailServerApi';

const PORTS = [25, 465, 587, 2525, 2526];
const SECURITIES: MailSecurity[] = ['tls', 'starttls', 'none'];
const inputClass =
  'w-full h-10 rounded-md border border-[var(--omni-border)] bg-white px-3 text-sm focus:outline-none focus:border-[var(--omni-primary)]';

function draftOf(server: MailServer): MailServerInput {
  const { enabled, host, port, security, username, sender_name, sender_email } = server;
  return { enabled, host, port, security, username, sender_name, sender_email, password: '' };
}

/** The mail server of a company, or of the installation: the same fields for both. */
export function MailServerForm({ scope }: { scope: MailScope }) {
  const { t, i18n } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [saved, setSaved] = useState<MailServer | null>(null);
  const [draft, setDraft] = useState<MailServerInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ ok: boolean; reason?: string } | null>(null);
  const api = () => mailServerApi(useAuthStore.getState().api, scope);

  const show = useCallback((server: MailServer) => {
    setSaved(server);
    setDraft(draftOf(server));
  }, []);

  const load = useCallback(async () => {
    try {
      show((await mailServerApi(useAuthStore.getState().api, scope).get()).mail_server);
      setError('');
    } catch {
      setError(t('common.error'));
    }
  }, [scope, show, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!saved || !draft) {
    return (
      <OmniCard>
        <p className="text-sm text-[var(--omni-text-secondary)]">
          {error || t('app.loading')}
        </p>
      </OmniCard>
    );
  }

  const set = <K extends keyof MailServerInput>(key: K, value: MailServerInput[K]) => {
    setResult(null);
    setDraft({ ...draft, [key]: value });
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
  const describe = (err: unknown) => {
    const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
    return code && i18n.exists(`mailServer.error.${code}`) ? t(`mailServer.error.${code}`) : t('common.error');
  };

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      await action();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    void run(async () => {
      show((await api().save({ ...draft!, password: draft!.password || undefined })).mail_server);
      pushToast({ type: 'success', title: t('mailServer.saved') });
    });
  }

  const test = () => void run(async () => setResult(await api().test()));

  const text = (key: 'host' | 'username' | 'sender_name' | 'sender_email', label: string, tip?: string, type = 'text') => (
    <div className="space-y-1">
      <span className="flex items-center gap-1 text-[13px] font-medium">
        <label htmlFor={`mail-${scope}-${key}`}>{label}</label>
        {tip && <InfoTip text={tip} />}
      </span>
      <input
        id={`mail-${scope}-${key}`}
        data-testid={`mail-${key}`}
        type={type}
        dir={key === 'sender_name' ? 'auto' : 'ltr'}
        autoComplete="off"
        maxLength={255}
        className={inputClass}
        value={draft[key]}
        onChange={(e) => set(key, e.target.value)}
      />
    </div>
  );

  return (
    <OmniCard data-testid={`mail-server-${scope}`}>
      <form onSubmit={save} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-1 text-base font-semibold">
            {t('mailServer.outgoing')}
            <InfoTip text={t(`mailServer.info.${scope}`)} testId={`mail-${scope}-info`} />
          </h2>
          <SwitchField label={t('mailServer.enabled')} checked={draft.enabled} onChange={(on) => set('enabled', on)} testId="mail-enabled" />
        </div>
        {saved.failing && (
          <p role="alert" data-testid="mail-failing" className="text-[13px] font-medium text-[var(--omni-danger)]">
            {t('mailServer.failed')} {t(`mailServer.reason.${saved.failing.reason}`)}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {text('host', t('mailServer.host'))}
          <label className="block space-y-1 text-[13px] font-medium">
            <span>{t('mailServer.port')}</span>
            <select data-testid="mail-port" className={inputClass} value={draft.port} onChange={(e) => set('port', Number(e.target.value))}>
              {PORTS.map((port) => (
                <option key={port} value={port}>
                  {port}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-[13px] font-medium">
            <span>{t('mailServer.security')}</span>
            <select
              data-testid="mail-security"
              className={inputClass}
              value={draft.security}
              onChange={(e) => set('security', e.target.value as MailSecurity)}
            >
              {SECURITIES.map((value) => (
                <option key={value} value={value}>
                  {t(`mailServer.securities.${value}`)}
                </option>
              ))}
            </select>
          </label>
          {text('username', t('channels.username'))}
          <label className="block space-y-1 text-[13px] font-medium">
            <span>{t('channels.password')}</span>
            <input
              data-testid="mail-password"
              type="password"
              dir="ltr"
              autoComplete="new-password"
              className={inputClass}
              placeholder={saved.password_set ? '••••••••' : ''}
              value={draft.password}
              onChange={(e) => set('password', e.target.value)}
            />
          </label>
          {text('sender_name', t('mailServer.senderName'), t('mailServer.senderNameInfo'))}
          {text('sender_email', t('mailServer.senderEmail'), undefined, 'email')}
        </div>
        {error && (
          <p role="alert" data-testid="mail-error" className="text-[13px] font-medium text-[var(--omni-danger)]">
            {error}
          </p>
        )}
        {result && (
          <p
            role="status"
            data-testid="mail-test-result"
            className={`text-[13px] font-medium ${result.ok ? 'text-[var(--omni-text-primary)]' : 'text-[var(--omni-danger)]'}`}
          >
            {result.ok ? t('mailServer.testOk') : `${t('mailServer.testFailed')} ${t(`mailServer.reason.${result.reason}`)}`}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <OmniButton variant="secondary" data-testid="mail-test" disabled={busy || dirty || !saved.host} onClick={test}>
            {t('mailServer.test')}
          </OmniButton>
          <OmniButton type="submit" data-testid="mail-save" disabled={busy || !dirty}>
            {t('common.save')}
          </OmniButton>
        </div>
      </form>
    </OmniCard>
  );
}
