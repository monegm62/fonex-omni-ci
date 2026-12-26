import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { InfoTip } from '@/design-system/InfoTip';
import { TimezoneSelect } from '@/design-system/TimezoneSelect';
import { invitationErrorText } from '@/app/invitationErrors';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { installationApi, type Company, type CompanyStatus } from './installationApi';

export const inputClass =
  'w-full h-10 rounded-md border border-[var(--omni-border)] px-3 text-sm focus:outline-none focus:border-[var(--omni-primary)]';

export function Field({ label, tip, children }: { label: string; tip?: string; children: ReactNode }) {
  return (
    <label className="block text-[13px] font-medium text-[var(--omni-text-primary)]">
      <span className="flex items-center gap-1 mb-1">
        {label}
        {tip && <InfoTip text={tip} />}
      </span>
      {children}
    </label>
  );
}

interface FrameProps {
  testId: string;
  title: string;
  submitLabel: string;
  danger?: boolean;
  onClose: () => void;
  /** Saves; a thrown refusal is shown and the dialog stays. */
  onSubmit: () => Promise<void>;
  children: ReactNode;
}

export function Frame({ testId, title, submitLabel, danger, onClose, onSubmit, children }: FrameProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit();
      onClose();
    } catch (err) {
      setError(invitationErrorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId={testId}
      ariaLabelledBy={titleId}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] p-6"
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        {children}
        {error && (
          <p role="alert" className="text-[13px] text-[var(--omni-danger)]">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </OmniButton>
          <OmniButton type="submit" variant={danger ? 'danger' : 'primary'} disabled={busy}>
            {submitLabel}
          </OmniButton>
        </div>
      </form>
    </Modal>
  );
}

const companies = () => installationApi(useAuthStore.getState().api);

/** The link of an invitation the server could not send by e-mail, shown once. */
export function LinkDialog({ link, onClose }: { link: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal
      open
      onClose={onClose}
      testId="invitation-link-dialog"
      ariaLabel={t('installation.invitationLink')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-3"
    >
      <input readOnly value={link} dir="ltr" aria-label={t('installation.invitationLink')} className={inputClass} onFocus={(e) => e.target.select()} />
      <div className="flex justify-end">
        <OmniButton onClick={onClose}>{t('common.close')}</OmniButton>
      </div>
    </Modal>
  );
}

function useInvited(onLink: (link: string) => void) {
  const { t } = useTranslation();
  return (result: { email_sent?: boolean; link?: string }) => {
    if (result.link) onLink(result.link);
    else if (result.email_sent === false) useUiStore.getState().pushToast({ type: 'error', title: t('installation.emailNotSent') });
  };
}

interface InviteProps {
  onClose: () => void;
  onDone: () => void;
  onLink: (link: string) => void;
}

export function CreateCompanyDialog({ onClose, onDone, onLink }: InviteProps) {
  const { t } = useTranslation();
  const invited = useInvited(onLink);
  const [form, setForm] = useState({
    name: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    admin_name: '',
    admin_email: '',
  });
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  return (
    <Frame
      testId="create-workspace-dialog"
      title={t('installation.createWorkspace')}
      submitLabel={t('installation.addWorkspace')}
      onClose={onClose}
      onSubmit={async () => {
        invited(await companies().create(form));
        onDone();
      }}
    >
      <Field label={t('installation.businessName')}>
        <input className={inputClass} value={form.name} onChange={(e) => set('name')(e.target.value)} data-testid="company-name" />
      </Field>
      <Field label={t('installation.timeZone')}>
        <TimezoneSelect value={form.timezone} onChange={set('timezone')} />
      </Field>
      <Field label={t('installation.fullName')} tip={t('installation.adminHint')}>
        <input className={inputClass} value={form.admin_name} onChange={(e) => set('admin_name')(e.target.value)} data-testid="company-admin-name" />
      </Field>
      <Field label={t('installation.email')}>
        <input className={inputClass} type="email" dir="ltr" value={form.admin_email} onChange={(e) => set('admin_email')(e.target.value)} data-testid="company-admin-email" />
      </Field>
    </Frame>
  );
}

export function InviteAdminDialog({ company, onClose, onDone, onLink }: InviteProps & { company: Company }) {
  const { t } = useTranslation();
  const invited = useInvited(onLink);
  const [name, setName] = useState(company.admin_invitation?.name ?? '');
  const [email, setEmail] = useState(company.admin_invitation?.email ?? '');

  return (
    <Frame
      testId="invite-admin-dialog"
      title={`${t('installation.inviteAdmin')} · ${company.name}`}
      submitLabel={t('installation.inviteAdmin')}
      onClose={onClose}
      onSubmit={async () => {
        invited(await companies().inviteAdmin(company.id, { name, email }));
        onDone();
      }}
    >
      <Field label={t('installation.fullName')}>
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t('installation.email')}>
        <input className={inputClass} type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
    </Frame>
  );
}

export function EditCompanyDialog({ company, onClose, onDone }: { company: Company; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const { limits } = company;
  const start = {
    name: company.name,
    max_users: limits.max_users?.toString() ?? '',
    max_channels: limits.max_channels?.toString() ?? '',
    ai_cost: limits.max_ai_cost_cents === null ? '' : String(limits.max_ai_cost_cents / 100),
    ends_on: limits.ends_on ?? '',
  };
  const [form, setForm] = useState(start);
  const field = (key: keyof typeof form, label: string, type: string) => (
    <Field label={label} tip={key === 'name' ? undefined : t('installation.limitHint')}>
      <input
        className={inputClass}
        type={type}
        min={type === 'number' ? 0 : undefined}
        value={form[key]}
        data-testid={`company-field-${key}`}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
    </Field>
  );
  const number = (value: string) => (value.trim() === '' ? null : Number(value));

  return (
    <Frame
      testId="edit-company-dialog"
      title={company.name}
      submitLabel={t('common.save')}
      onClose={onClose}
      onSubmit={async () => {
        // Only what changed: an unchanged AI limit must not need omni-ai to be up.
        const body: Parameters<ReturnType<typeof companies>['update']>[1] = {};
        if (form.name !== start.name) body.name = form.name;
        if (form.max_users !== start.max_users) body.max_users = number(form.max_users);
        if (form.max_channels !== start.max_channels) body.max_channels = number(form.max_channels);
        const cost = number(form.ai_cost);
        if (form.ai_cost !== start.ai_cost) body.max_ai_cost_cents = cost === null ? null : Math.round(cost * 100);
        if (form.ends_on !== start.ends_on) body.ends_on = form.ends_on || null;
        if (Object.keys(body).length > 0) await companies().update(company.id, body);
        onDone();
      }}
    >
      {field('name', t('installation.businessName'), 'text')}
      {field('max_users', t('installation.maxUsers'), 'number')}
      {field('max_channels', t('installation.maxChannels'), 'number')}
      {field('ai_cost', t('installation.maxAiCost'), 'number')}
      {field('ends_on', t('installation.expiresOn'), 'date')}
    </Frame>
  );
}

interface StatusProps {
  company: Company;
  to: CompanyStatus;
  onClose: () => void;
  onDone: () => void;
}

export function StatusDialog({ company, to, onClose, onDone }: StatusProps) {
  const { t } = useTranslation();
  // Coming back from closed: what was refused meanwhile is gone, which the owner reads first.
  const body = company.status === 'closed' ? 'fromClosed' : to;
  return (
    <Frame
      testId="company-status-dialog"
      title={t('installation.confirmTitle')}
      submitLabel={t(`installation.action.${to}`)}
      danger={to !== 'active'}
      onClose={onClose}
      onSubmit={async () => {
        await companies().update(company.id, { status: to });
        onDone();
      }}
    >
      <p className="text-[13px] leading-relaxed">{t(`installation.confirm.${body}`, { company: company.name })}</p>
    </Frame>
  );
}
