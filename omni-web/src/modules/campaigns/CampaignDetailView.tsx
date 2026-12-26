import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MessageSquare, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { ApiError, type CampaignDetail, type CampaignRecipient, type CampaignRecipientsPage } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge, type OmniBadgeProps } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniDataTable } from '@/design-system/OmniDataTable';
import { useAuthStore } from '@/stores/auth.store';
import { CampaignActionDialog, type CampaignAction } from './CampaignActionDialog';
import { Pager } from './CampaignParts';
import { moving, OPEN_STATUSES, PAGE_SIZES, pauseReason, STATUS_TONES } from './campaignStatus';
import { SkipReasons } from './SkipReasons';
import { formatDateTime } from '@/lib/dates';
import { LoadFailed } from '@/design-system/LoadFailed';

const RUNNING_POLL_MS = 5_000;
const WAITING_POLL_MS = 15_000;
const FUNNEL = ['sent', 'delivered', 'read', 'replied'] as const;
const RECIPIENT_TONES: Record<string, OmniBadgeProps['tone']> = {
  pending: 'neutral', held: 'warning', sending: 'info', sent: 'info', delivered: 'teal', read: 'success',
  failed: 'danger', unknown: 'warning', cancelled: 'neutral',
};
// The server's own codes, in our words; Meta's numbers and titles are shown as they are.
const OWN_CODES: Record<string, string> = {
  timeout: 'campaigns.detail.noAnswer',
  missing_wamid: 'campaigns.detail.noAnswer',
  watchdog_timeout: 'campaigns.detail.noAnswer',
  customer_opted_out: 'campaigns.skip.opted_out',
  cooldown: 'campaigns.skip.cooldown',
  frequency_cap: 'campaigns.skip.frequency_cap',
  contact_blocked: 'campaigns.skip.blocked',
};
// Codes of rows held back on purpose: skipped, not failed.
const SUPPRESSED = ['customer_opted_out', 'cooldown', 'frequency_cap', 'contact_blocked'];
// What is in the total besides sent and failed.
const REST = [
  ['pending', 'campaigns.recipient.pending'],
  ['held', 'campaigns.recipient.held'],
  ['unknown', 'campaigns.detail.noAnswer'],
  ['cancelled', 'campaigns.recipient.cancelled'],
  ['suppressed', 'campaigns.detail.skippedAtSend'],
] as const;
const TIME_OF: Record<string, 'sent_at' | 'delivered_at' | 'read_at' | 'failed_at'> = {
  sent: 'sent_at', delivered: 'delivered_at', read: 'read_at', failed: 'failed_at',
};

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="omni-card mb-4 p-5">
      <h2 className="mb-4 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-[var(--omni-text-secondary)]">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}

/** One page of the screen per campaign: another id starts from nothing. */
export function CampaignDetailView() {
  const { id } = useParams();
  return <Detail key={id} id={Number(id)} />;
}

function Detail({ id }: { id: number }) {
  const { t, i18n } = useTranslation();
  const exists = Number.isInteger(id) && id > 0;
  const [campaign, setCampaign] = useState<CampaignDetail | null>(null);
  const [recipients, setRecipients] = useState<CampaignRecipientsPage | null>(null);
  const [failed, setFailed] = useState<'gone' | 'error' | null>(exists ? null : 'gone');
  const [rowsFailed, setRowsFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(PAGE_SIZES[0]);
  const [action, setAction] = useState<CampaignAction | null>(null);
  const latest = useRef(0);
  const loading = useRef(false);

  // The counters and the rows are read together so they agree. A refresh never clears what is shown.
  const load = useCallback(async () => {
    if (!exists) return;
    const request = ++latest.current;
    loading.current = true;
    const { api } = useAuthStore.getState();
    const [head, rows] = await Promise.allSettled([api.getCampaign(id), api.listCampaignRecipients(id, page, limit)]);
    if (request !== latest.current) return;
    loading.current = false;
    if (head.status === 'fulfilled') {
      setCampaign(head.value);
      setFailed(null);
    } else {
      setFailed(head.reason instanceof ApiError && head.reason.status === 404 ? 'gone' : 'error');
    }
    if (rows.status === 'fulfilled') setRecipients(rows.value);
    setRowsFailed(rows.status === 'rejected');
  }, [exists, id, page, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  const poll = !campaign || !moving(campaign) ? 0 : campaign.status === 'running' ? RUNNING_POLL_MS : WAITING_POLL_MS;
  useEffect(() => {
    if (!poll) return undefined;
    // A slow refresh is waited for, or the next one would discard its answer every time.
    const timer = window.setInterval(() => !loading.current && void load(), poll);
    return () => window.clearInterval(timer);
  }, [poll, load]);

  // Rows of another page must not pass for this one.
  const shown = recipients && recipients.pagination.page === page && recipients.pagination.limit === limit ? recipients : null;
  const totalPages = Math.max(1, recipients?.pagination.totalPages ?? 1);
  useEffect(() => {
    if (shown && shown.data.length === 0 && page > totalPages) setPage(totalPages);
  }, [shown, page, totalPages]);

  const retry = () => {
    setFailed(null);
    setRowsFailed(false);
    void load();
  };
  const crumbs = [{ label: t('campaigns.title'), to: '/setup/campaigns' }];

  if (failed === 'gone' || !campaign) {
    return (
      <div data-testid="campaign-detail">
        <OmniBreadcrumbCard items={[...crumbs, { label: t('campaigns.detail.title') }]} />
        {failed === 'gone' ? (
          <div className="omni-card p-6">
            <p role="alert" className="mb-3 text-sm">{t('campaigns.detail.notFound')}</p>
            <Link to="/setup/campaigns" className="text-sm text-[var(--omni-primary)] underline">
              {t('campaigns.create.back')}
            </Link>
          </div>
        ) : failed === 'error' ? (
          <LoadFailed className="omni-card p-6" message={t('campaigns.detail.loadError')} onRetry={retry} />
        ) : (
          <p role="status" className="omni-card p-6 text-sm">{t('campaigns.detail.loading')}</p>
        )}
      </div>
    );
  }

  const number = new Intl.NumberFormat(i18n.language);
  const percent = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 0 });
  const { counters } = campaign;
  // Failed ones were never sent, so their share is of everything that was tried.
  const share = (key: (typeof FUNNEL)[number] | 'failed') => {
    const of = key === 'failed' ? counters.sent + counters.failed : counters.sent;
    return of > 0 ? Math.min(1, counters[key] / of) : 0;
  };
  const open = OPEN_STATUSES.includes(campaign.status);
  const skipped = campaign.skipped ?? {};
  const failures = campaign.failure_reasons ?? [];
  const rest = REST.filter(([key]) => (counters[key] ?? 0) > 0);
  const failure = (code: string | null, title: string | null) => {
    // A 5xx is no answer at all, not a code of Meta's.
    const own = OWN_CODES[code ?? ''] ?? (/^5\d\d$/.test(code ?? '') ? 'campaigns.detail.noAnswer' : undefined);
    if (own) return { code: null, title: t(own) };
    return {
      code: code && /^\d+$/.test(code) ? code : null,
      title: !title || title === 'Unknown error' ? t('campaigns.detail.unknownError') : title,
    };
  };
  const phone = (masked: string) =>
    masked === 'erased' || masked === 'BSUID' ? t(`campaigns.detail.phone.${masked}`) : <span dir="ltr">{masked}</span>;

  const cell = (key: string, r: CampaignRecipient) => {
    if (key === 'phone') return phone(r.phone_masked);
    if (key === 'status') {
      if (r.status === 'failed' && SUPPRESSED.includes(r.error_code ?? '')) {
        return <OmniBadge tone="neutral">{t('campaigns.audience.skippedTitle')}</OmniBadge>;
      }
      return (
        <span className="flex flex-wrap gap-1.5">
          <OmniBadge tone={RECIPIENT_TONES[r.status] ?? 'neutral'}>{t(`campaigns.recipient.${r.status}`)}</OmniBadge>
          {r.replied_at && <OmniBadge tone="success">{t('campaigns.detail.counter.replied')}</OmniBadge>}
        </span>
      );
    }
    if (key === 'time') {
      const at = TIME_OF[r.status] ? r[TIME_OF[r.status]] : null;
      return formatDateTime(at);
    }
    if (key === 'error') {
      if (r.error_code === null && !r.error_title) return '—';
      const why = failure(r.error_code, r.error_title);
      return (
        <span className="flex max-w-sm gap-2">
          {why.code && <span dir="ltr" className="tabular-nums">{why.code}</span>}
          <bdi>{why.title}</bdi>
        </span>
      );
    }
    return r.conversation_id ? (
      <Link
        to={`/service-desk/inbox?conversation=${r.conversation_id}`}
        className="inline-flex items-center gap-1.5 text-[var(--omni-primary)] underline"
      >
        <MessageSquare size={14} aria-hidden="true" />
        {t('campaigns.detail.openConversation')}
      </Link>
    ) : (
      '—'
    );
  };

  const tile = (key: (typeof FUNNEL)[number] | 'failed') => (
    <div key={key} data-testid={`counter-${key}`} className="min-w-0">
      <div className="flex items-center gap-1 text-sm text-[var(--omni-text-secondary)]">
        {t(`campaigns.detail.counter.${key}`)}
        <InfoTip text={t(`campaigns.detail.counterHelp.${key}`)} />
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{number.format(counters[key])}</p>
      <p className="text-xs tabular-nums text-[var(--omni-text-secondary)]">{percent.format(share(key))}</p>
      <div aria-hidden="true" className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--omni-table-header)]">
        <div
          className={`h-full rounded-full ${key === 'failed' ? 'bg-[var(--omni-danger-dark)]' : 'bg-[var(--omni-primary)]'}`}
          style={{ width: `${share(key) * 100}%` }}
        />
      </div>
    </div>
  );

  return (
    <div data-testid="campaign-detail">
      <OmniBreadcrumbCard
        items={[...crumbs, { label: campaign.name }]}
        badge={<OmniBadge tone={STATUS_TONES[campaign.status]}>{t(`campaigns.status.${campaign.status}`)}</OmniBadge>}
        actions={
          open && (
            <>
              <OmniButton variant="secondary" onClick={() => setAction('cancel')}>{t('campaigns.cancel')}</OmniButton>
              {campaign.status === 'paused' && (
                <OmniButton onClick={() => setAction('resume')}>{t('campaigns.resume')}</OmniButton>
              )}
            </>
          )
        }
      />

      {failed === 'error' && (
        <LoadFailed className="omni-card mb-4 p-4" message={t('campaigns.detail.loadError')} onRetry={retry} />
      )}

      {campaign.quiet_until && (
        <p role="status" data-testid="campaign-quiet" className="omni-card mb-4 p-4 text-sm font-medium">
          {t('quietHours.title')}: {t('campaigns.until', { date: formatDateTime(campaign.quiet_until) })}
        </p>
      )}

      {campaign.status === 'paused' && (
        <div role="status" className="omni-card mb-4 flex items-center gap-2 p-4 text-sm font-medium">
          <TriangleAlert size={18} aria-hidden="true" className="text-[var(--omni-warning)]" />
          {t(`campaigns.pause.${pauseReason(campaign)}.reason`)}
          <InfoTip text={t(`campaigns.pause.${pauseReason(campaign)}.todo`)} />
        </div>
      )}

      <section aria-label={t('campaigns.detail.title')} className="omni-card mb-4 p-5">
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          <Fact label={t('campaigns.colChannel')}>
            <bdi>{campaign.channel.name}</bdi>
            {campaign.channel.phone_masked && (
              <span dir="ltr" className="block w-fit text-xs text-[var(--omni-text-secondary)]">{campaign.channel.phone_masked}</span>
            )}
          </Fact>
          <Fact label={t('campaigns.template.title')}>
            <bdi>{campaign.template_name}</bdi>
            <span dir="ltr" className="block w-fit text-xs text-[var(--omni-text-secondary)]">{campaign.language}</span>
          </Fact>
          <Fact label={t('campaigns.colCreatedAt')}>
            {formatDateTime(campaign.created_at)}
            {campaign.status === 'scheduled' && campaign.scheduled_at && (
              <span className="block text-xs">{t('campaigns.sends', { date: formatDateTime(campaign.scheduled_at) })}</span>
            )}
          </Fact>
          <Fact label={t('campaigns.detail.recipients')}>{number.format(counters.total)}</Fact>
          <Fact label={t('campaigns.colId')}><span dir="ltr">#{campaign.id}</span></Fact>
        </dl>
      </section>

      <section aria-label={t('campaigns.detail.results')} className="omni-card mb-4 p-5">
        <div className="flex flex-col gap-6 md:flex-row">
          <div className="grid flex-1 grid-cols-2 gap-6 lg:grid-cols-4">{FUNNEL.map(tile)}</div>
          <div className="border-[var(--omni-border)] max-md:border-t max-md:pt-4 md:w-48 md:border-s md:ps-6">{tile('failed')}</div>
        </div>
        {rest.length > 0 && (
          <dl data-testid="counter-rest" className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--omni-border)] pt-3 text-sm">
            {rest.map(([key, label]) => (
              <div key={key} className="flex items-baseline gap-1.5">
                <dt className="text-[var(--omni-text-secondary)]">{t(label)}</dt>
                <dd className="font-semibold tabular-nums">{number.format(counters[key] ?? 0)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {counters.skipped > 0 && (
        <Card title={`${t('campaigns.audience.skippedTitle')}: ${number.format(counters.skipped)}`}>
          <div className="text-sm"><SkipReasons skipped={skipped} titled={false} /></div>
        </Card>
      )}

      {failures.length > 0 && (
        <Card title={t('campaigns.detail.failureReasons')}>
          <OmniDataTable
            columns={[
              { key: 'error_code', label: t('campaigns.detail.colCode') },
              { key: 'error_title', label: t('campaigns.detail.colError') },
              { key: 'count', label: t('campaigns.detail.colCount'), align: 'end' },
            ]}
            rows={failures.map((f, i) => ({ ...f, id: i }))}
            renderCell={(key, row) => {
              if (key === 'count') return number.format(row.count as number);
              const why = failure(row.error_code as string | null, row.error_title as string);
              if (key === 'error_title') return <bdi>{why.title}</bdi>;
              return <span dir="ltr">{why.code ?? '—'}</span>;
            }}
          />
        </Card>
      )}

      <Card title={t('campaigns.detail.recipients')}>
        {shown ? (
          <>
            <OmniDataTable
              columns={[
                { key: 'phone', label: t('campaigns.detail.colPhone') },
                { key: 'status', label: t('campaigns.colStatus') },
                { key: 'time', label: t('campaigns.detail.colTime') },
                { key: 'error', label: t('campaigns.detail.colError') },
                { key: 'conversation', label: t('campaigns.detail.colConversation') },
              ]}
              rows={shown.data as unknown as Record<string, unknown>[]}
              emptyText={t('campaigns.detail.noRecipients')}
              renderCell={(key, row) => cell(key, row as unknown as CampaignRecipient)}
            />
            {shown.pagination.total > 0 && (
              <Pager
                page={page}
                totalPages={totalPages}
                total={shown.pagination.total}
                limit={limit}
                perPageLabel={t('campaigns.detail.perPageLabel')}
                onPage={setPage}
                onLimit={(n) => { setLimit(n); setPage(1); }}
              />
            )}
          </>
        ) : rowsFailed ? (
          <LoadFailed className="py-4 text-center" message={t('campaigns.detail.recipientsError')} onRetry={retry} />
        ) : (
          <p role="status" className="py-4 text-center text-sm">{t('campaigns.detail.recipientsLoading')}</p>
        )}
      </Card>

      {action && (
        <CampaignActionDialog campaign={campaign} action={action} onClose={() => setAction(null)} onSettled={() => void load()} />
      )}
    </div>
  );
}
