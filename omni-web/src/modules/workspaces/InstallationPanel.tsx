import { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { MailServerForm } from '@/modules/organization/MailServerForm';
import { useAuthStore } from '@/stores/auth.store';
import { BackupCard } from './BackupCard';
import {
  CreateCompanyDialog,
  EditCompanyDialog,
  Field,
  InviteAdminDialog,
  LinkDialog,
  StatusDialog,
  inputClass,
} from './CompanyDialogs';
import { LicenceCard } from './LicenceCard';
import { MessageCleanupCard } from './MessageCleanupCard';
import { installationApi, type Company, type CompanyPage, type CompanyStatus, type Maintenance } from './installationApi';
import { formatDate, fromDateField, toDateField } from '@/lib/dates';
import { ZoneTip } from '@/design-system/ZoneTip';

type Open =
  | { kind: 'create' }
  | { kind: 'edit' | 'invite'; company: Company }
  | { kind: 'status'; company: Company; to: CompanyStatus }
  | null;

const TONE = { active: 'success', suspended: 'warning', closed: 'danger' } as const;
const NEXT: Record<CompanyStatus, CompanyStatus[]> = {
  active: ['suspended'],
  suspended: ['active', 'closed'],
  closed: ['active', 'suspended'],
};
const COLUMNS = ['workspace', 'status', 'users', 'channels', 'conversations', 'aiCost', 'expiresOn', 'lastActivity'];

/** The installation owner's list of companies: counts and dates, never a company's content. */
export function InstallationPanel({ query }: { query: string }) {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<CompanyPage | null>(null);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Open>(null);
  const [link, setLink] = useState('');
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await installationApi(useAuthStore.getState().api).list(query, page));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [query, page]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setPage(1), [query]);

  const done = () => {
    void load();
    void useAuthStore.getState().hydrateFromApi();
  };
  const close = () => setOpen(null);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.per_page)) : 1;
  const money = (cents: number) => new Intl.NumberFormat(i18n.language, { style: 'currency', currency: 'USD' }).format(cents / 100);
  const day = (value: string | null) => formatDate(value);
  const used = (count: number, limit: number | null) => (limit === null ? String(count) : `${count} / ${limit}`);

  return (
    <section data-testid="installation-panel" className="mb-8 space-y-4">
      <div className="flex justify-end">
        <OmniButton onClick={() => setOpen({ kind: 'create' })} data-testid="create-workspace">
          <Plus className="h-4 w-4" />
          <span>{t('installation.addWorkspace')}</span>
        </OmniButton>
      </div>
      {failed && (
        <p role="alert" className="text-sm text-[var(--omni-danger)]">
          {t('common.error')}
        </p>
      )}
      <OmniCard padded={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-[var(--omni-text-secondary)]">
                {COLUMNS.map((key) => (
                  <th key={key} className="px-3 py-2 text-start font-medium">
                    {t(`installation.column.${key}`)}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {data?.workspaces.map((company) => (
                <tr key={company.id} data-testid="company-row" className="border-t border-[var(--omni-border)]">
                  <td className="px-3 py-2">
                    <bdi className="font-semibold">{company.name}</bdi>
                    <span className="block text-[11px] text-[var(--omni-text-secondary)]">{company.id}</span>
                  </td>
                  <td className="px-3 py-2">
                    <OmniBadge tone={TONE[company.status]}>{t(`installation.status.${company.status}`)}</OmniBadge>
                    {company.shared_meta_app && (
                      <span data-testid="shared-meta-app" className="mt-1 flex items-center gap-1">
                        <OmniBadge tone="warning">{t('installation.sharedMetaApp')}</OmniBadge>
                        <InfoTip text={t('installation.sharedMetaAppInfo')} />
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">{used(company.users_count, company.limits.max_users)}</td>
                  <td className="px-3 py-2">{used(company.channels_count, company.limits.max_channels)}</td>
                  <td className="px-3 py-2">{company.conversations_30d}</td>
                  <td className="px-3 py-2" dir="ltr">
                    {company.ai_cost_cents === null ? '-' : money(company.ai_cost_cents)}
                    {company.limits.max_ai_cost_cents !== null && ` / ${money(company.limits.max_ai_cost_cents)}`}
                  </td>
                  <td className="px-3 py-2">{day(company.limits.ends_on)}</td>
                  <td className="px-3 py-2">{day(company.last_activity_at)}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap justify-end gap-1">
                      <OmniButton variant="secondary" onClick={() => setOpen({ kind: 'edit', company })}>
                        {t('installation.edit')}
                      </OmniButton>
                      {company.status === 'active' && company.admins_count === 0 && (
                        <OmniButton variant="secondary" onClick={() => setOpen({ kind: 'invite', company })}>
                          {t(company.admin_invitation ? 'installation.resendInvitation' : 'installation.inviteAdmin')}
                        </OmniButton>
                      )}
                      {NEXT[company.status].map((to) => (
                        <OmniButton
                          key={to}
                          variant={to === 'active' ? 'primary' : 'ghost'}
                          data-testid={`company-to-${to}`}
                          onClick={() => setOpen({ kind: 'status', company, to })}
                        >
                          {t(`installation.action.${to}`)}
                        </OmniButton>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-[var(--omni-border)] text-[13px]">
            <OmniButton variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {t('installation.previous')}
            </OmniButton>
            <span dir="ltr">
              {page} / {pages}
            </span>
            <OmniButton variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              {t('installation.next')}
            </OmniButton>
          </div>
        )}
      </OmniCard>
      <LicenceCard />
      <MessageCleanupCard />
      <BackupCard />
      {data && <MaintenanceForm current={data.maintenance} onDone={done} />}
      {data && <SupportForm current={data.support_url ?? ''} onDone={done} />}
      <MailServerForm scope="installation" />

      {open?.kind === 'create' && <CreateCompanyDialog onClose={close} onDone={done} onLink={setLink} />}
      {open?.kind === 'invite' && <InviteAdminDialog company={open.company} onClose={close} onDone={done} onLink={setLink} />}
      {open?.kind === 'edit' && <EditCompanyDialog company={open.company} onClose={close} onDone={done} />}
      {open?.kind === 'status' && <StatusDialog company={open.company} to={open.to} onClose={close} onDone={done} />}
      {link && <LinkDialog link={link} onClose={() => setLink('')} />}
    </section>
  );
}

/** Where "Support Center" on everybody's home page leads. */
function SupportForm({ current, onDone }: { current: string; onDone: () => void }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState(current);
  const [failed, setFailed] = useState(false);

  async function save(): Promise<void> {
    setFailed(false);
    try {
      await installationApi(useAuthStore.getState().api).setSupport(url);
      onDone();
    } catch {
      setFailed(true);
    }
  }

  return (
    <OmniCard data-testid="support-form">
      <h2 className="text-base font-semibold mb-3">{t('home.supportCenter')}</h2>
      <Field label={t('reports.structure.columns.link')}>
        <input type="url" dir="ltr" className={inputClass} maxLength={500} value={url} onChange={(e) => setUrl(e.target.value)} />
      </Field>
      {failed && (
        <p role="alert" className="mt-2 text-[13px] text-[var(--omni-danger)]">
          {t('businessInfo.pleaseValidUrl')}
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <OmniButton disabled={url.trim() === current} onClick={() => void save()}>
          {t('common.save')}
        </OmniButton>
      </div>
    </OmniCard>
  );
}

function MaintenanceForm({ current, onDone }: { current: Maintenance | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [start, setStart] = useState(toDateField(current?.starts_at));
  const [end, setEnd] = useState(toDateField(current?.ends_at));
  const [message, setMessage] = useState(current?.message ?? '');
  const [error, setError] = useState('');
  const iso = (value: string) => (fromDateField(value) ?? '').replace(/\.\d+Z$/, 'Z');

  async function save(body: Partial<Maintenance>): Promise<void> {
    setError('');
    try {
      await installationApi(useAuthStore.getState().api).setMaintenance(body);
      if (!body.starts_at) {
        setStart('');
        setEnd('');
        setMessage('');
      }
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  return (
    <OmniCard data-testid="maintenance-form">
      <h2 className="mb-3 flex items-center gap-1 text-base font-semibold">
        {t('installation.maintenance.title')}
        <ZoneTip />
      </h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('installation.maintenance.start')}>
          <input type="datetime-local" className={inputClass} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label={t('installation.maintenance.end')}>
          <input type="datetime-local" className={inputClass} value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field label={t('installation.maintenance.message')}>
          <input className={inputClass} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-[var(--omni-danger)]">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <OmniButton variant="secondary" onClick={() => void save({})}>
          {t('installation.maintenance.clear')}
        </OmniButton>
        <OmniButton disabled={!start || !end} onClick={() => void save({ starts_at: iso(start), ends_at: iso(end), message })}>
          {t('common.save')}
        </OmniButton>
      </div>
    </OmniCard>
  );
}
