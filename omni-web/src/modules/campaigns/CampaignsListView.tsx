import { useCallback, useEffect, useRef, useState } from 'react';
import { Megaphone, Plus, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Campaign, CampaignStatus } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge, type OmniBadgeProps } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { CampaignActionDialog, type CampaignAction } from './CampaignActionDialog';
import { inputClass } from './campaignUi';

const POLL_MS = 15_000;
const PAGE_SIZES = [20, 50, 100];
const STATUSES: CampaignStatus[] = ['running', 'scheduled', 'paused', 'completed', 'cancelled', 'failed'];
const TONES: Record<CampaignStatus, OmniBadgeProps['tone']> = {
  running: 'info', scheduled: 'teal', paused: 'warning', completed: 'success', cancelled: 'neutral', failed: 'danger',
};
const PAUSE_REASONS = [
  'daily_limit', 'rate_limited', 'template_not_approved', 'quality', 'spam_limit', 'channel_disconnected', 'billing',
  'token_invalid', 'account_restricted', 'portfolio_pacing', 'utility_restricted', 'parameter_error',
];
// These change without anyone touching them: sending, waiting for their time, or resumed by the server.
const moving = (c: Campaign) =>
  c.status === 'running' || c.status === 'scheduled' || (c.status === 'paused' && c.pause_reason === 'daily_limit');

const createLink =
  'omni-btn inline-flex items-center justify-center gap-2 px-4 bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)]';

function CreateLink() {
  const { t } = useTranslation();
  return (
    <Link to="/setup/campaigns/new" className={createLink}>
      <Plus size={16} aria-hidden="true" />
      {t('campaigns.createNew')}
    </Link>
  );
}

function LoadFailed({ className, onRetry }: { className: string; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={className}>
      <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">{t('campaigns.loadError')}</p>
      <OmniButton variant="secondary" onClick={onRetry}>{t('campaigns.tryAgain')}</OmniButton>
    </div>
  );
}

interface Loaded {
  items: Campaign[];
  total: number;
  totalPages: number;
  /** What was asked for. */
  q: string;
  status: string;
  page: number;
  limit: number;
}

async function fetchCampaigns(page: number, limit: number, q: string, status: string): Promise<Loaded> {
  const res = await useAuthStore.getState().api.listCampaigns(page, limit, { q, status });
  return { items: res.data, total: res.pagination.total, totalPages: res.pagination.totalPages, page, limit, q, status };
}

export function CampaignsListView() {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<CampaignStatus | ''>('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(PAGE_SIZES[0]);
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<{ campaign: Campaign; action: CampaignAction } | null>(null);
  const latest = useRef(0);
  const loading = useRef(false);
  // A refresh never clears the rows: only the first load can turn into the error state.
  const load = useCallback(async () => {
    const request = ++latest.current;
    loading.current = true;
    try {
      const res = await fetchCampaigns(page, limit, q, status);
      if (request !== latest.current) return;
      setData(res);
      setFailed(false);
    } catch {
      if (request === latest.current) setFailed(true);
    } finally {
      if (request === latest.current) loading.current = false;
    }
  }, [page, limit, q, status]);

  useEffect(() => {
    void load();
  }, [load]);

  // One request for a typed word, not one per letter, and from its first page.
  useEffect(() => {
    const next = query.trim();
    if (next === q) return undefined;
    const timer = window.setTimeout(() => {
      setQ(next);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, q]);

  const poll = data?.items.some(moving) ?? false;
  useEffect(() => {
    if (!poll) return undefined;
    // A slow refresh is waited for, or the next one would discard its answer every time.
    const timer = window.setInterval(() => !loading.current && void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [poll, load]);

  // Rows of another page or another filter must not pass for the answer.
  const reading =
    data !== null && (data.page !== page || data.limit !== limit || data.q !== q || data.status !== status);
  const rows = data === null || reading ? [] : data.items;
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, data?.totalPages ?? 1);
  const empty = data !== null && total === 0 && !data.q && !data.status && !reading;
  // A cancel under a status filter can empty the last page.
  useEffect(() => {
    if (!reading && data && data.items.length === 0 && data.page > 1) setPage(data.page - 1);
  }, [reading, data]);
  const hasActions = rows.some((c) => ['running', 'scheduled', 'paused'].includes(c.status));
  const number = new Intl.NumberFormat(i18n.language);
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const columns = ['colCampaign', 'colChannel', 'colStatus', 'colCreatedAt', 'colId', ...(hasActions ? ['colActions'] : [])];

  const retry = () => {
    setFailed(false);
    void load();
  };
  const reason = (c: Campaign) => (PAUSE_REASONS.includes(c.pause_reason ?? '') ? c.pause_reason : 'other');

  return (
    <div className="p-6" data-testid="campaigns-list">
      <OmniBreadcrumbCard items={[{ label: t('campaigns.title') }]} actions={<CreateLink />} />

      {data === null ? (
        failed ? (
          <LoadFailed className="omni-card p-6" onRetry={retry} />
        ) : (
          <p role="status" className="omni-card p-6 text-sm">{t('campaigns.loading')}</p>
        )
      ) : (
        <div className="omni-card">
          {!empty && (
            <div className="flex flex-wrap items-center gap-3 p-4">
              <div className="relative w-64">
                <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)]" />
                <input
                  type="search"
                  className={`${inputClass} ps-9`}
                  aria-label={t('campaigns.search')}
                  placeholder={t('campaigns.search')}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <select
                className={`${inputClass} !w-48`}
                aria-label={t('campaigns.colStatus')}
                value={status}
                onChange={(e) => { setStatus(e.target.value as CampaignStatus | ''); setPage(1); }}
              >
                <option value="">{t('campaigns.allStatuses')}</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>{t(`campaigns.status.${s}`)}</option>
                ))}
              </select>
            </div>
          )}

          {/* Scrolls only on narrow screens, so the (i) popovers are not clipped on wide ones. */}
          <div className="max-lg:overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[var(--omni-table-header)] text-[var(--omni-text-secondary)]">
                  {columns.map((key) => (
                    <th key={key} scope="col" className="px-4 py-3.5 text-start font-medium"><bdi>{t(`campaigns.${key}`)}</bdi></th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--omni-border)]">
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3.5 max-w-xs truncate font-medium" title={c.name}>
                      <bdi>{c.name}</bdi>
                    </td>
                    <td className="px-4 py-3.5">
                      <bdi>{c.channel.name}</bdi>
                      {c.channel.phone_masked && (
                        <span dir="ltr" className="block w-fit text-xs text-[var(--omni-text-secondary)]">{c.channel.phone_masked}</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <OmniBadge tone={TONES[c.status]}>{t(`campaigns.status.${c.status}`)}</OmniBadge>
                      {c.status === 'scheduled' && c.scheduled_at && (
                        <span className="block text-xs mt-1">
                          {t('campaigns.sends', { date: date.format(new Date(c.scheduled_at)) })}
                        </span>
                      )}
                      {c.status === 'running' && (
                        <span className="block text-xs mt-1 tabular-nums">
                          {t('campaigns.progress', { sent: number.format(c.counters.sent), total: number.format(c.counters.total) })}
                        </span>
                      )}
                      {c.status === 'paused' && (
                        <span className="flex items-center gap-1 text-xs mt-1">
                          {t(`campaigns.pause.${reason(c)}.reason`)}
                          <InfoTip text={t(`campaigns.pause.${reason(c)}.todo`)} />
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">{date.format(new Date(c.created_at))}</td>
                    <td className="px-4 py-3.5"><span dir="ltr">#{c.id}</span></td>
                    {hasActions && (
                      <td className="px-4 py-3.5">
                        <span className="flex flex-wrap gap-2">
                          {c.status === 'paused' && (
                            <OmniButton variant="secondary" onClick={() => setDialog({ campaign: c, action: 'resume' })}>
                              {t('campaigns.resume')}
                            </OmniButton>
                          )}
                          {['running', 'scheduled', 'paused'].includes(c.status) && (
                            <OmniButton variant="ghost" onClick={() => setDialog({ campaign: c, action: 'cancel' })}>
                              {t('campaigns.cancel')}
                            </OmniButton>
                          )}
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {empty ? (
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <Megaphone size={40} aria-hidden="true" className="mb-4 text-[var(--omni-text-secondary)] rtl:-scale-x-100" />
              <h2 className="text-base font-semibold mb-1">{t('campaigns.emptyTitle')}</h2>
              <p className="text-sm text-[var(--omni-text-secondary)] mb-5">{t('campaigns.emptySubtitle')}</p>
              <CreateLink />
            </div>
          ) : reading ? (
            failed ? (
              <LoadFailed className="px-6 py-10 text-center" onRetry={retry} />
            ) : (
              <p role="status" className="px-6 py-10 text-center text-sm">{t('campaigns.loading')}</p>
            )
          ) : rows.length === 0 ? (
            <p role="status" className="px-6 py-10 text-center text-sm text-[var(--omni-text-secondary)]">{t('campaigns.noMatch')}</p>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--omni-border)] p-4 text-sm">
              <span className="me-auto">{t('common.paginationSummary', { page, totalPages, total })}</span>
              <select
                className={`${inputClass} !w-32`}
                aria-label={t('campaigns.perPageLabel')}
                value={limit}
                onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}
              >
                {PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>{t('campaigns.perPage', { n })}</option>
                ))}
              </select>
              <OmniButton variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t('common.previous')}
              </OmniButton>
              <OmniButton variant="secondary" disabled={page >= totalPages} onClick={() => setPage(page + 1)}>
                {t('common.next')}
              </OmniButton>
            </div>
          )}
        </div>
      )}

      {dialog && (
        <CampaignActionDialog
          campaign={dialog.campaign}
          action={dialog.action}
          onClose={() => setDialog(null)}
          onSettled={() => void load()}
        />
      )}
    </div>
  );
}
