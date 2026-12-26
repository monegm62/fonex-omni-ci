import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { errorText } from './errorText';
import { PrivacyDialog } from './PrivacyDialog';
import { privacyApi, type FoundSubject, type PrivacyHold, type PrivacyKind, type PrivacyRequest } from './privacyApi';
import { SubjectPicker } from './SubjectPicker';

/** How often an open request is read again. */
const REFRESH_MS = 5_000;
const OPEN = ['pending', 'running', 'waiting'];

function stateOf(row: PrivacyRequest): string {
  if (row.status === 'failed') return 'failed';
  if (row.kind === 'export') {
    if (row.status !== 'completed') return 'preparing';
    return row.expired ? 'expired' : 'ready';
  }
  if (row.status === 'completed') return 'deleted';
  return row.status === 'pending' ? 'requested' : 'inProgress';
}

function save(blob: Blob, row: PrivacyRequest): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `personal-data-${row.subject.type}-${row.subject.id}.zip`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Organization > Privacy: every export and permanent deletion, and the contacts under a legal hold. */
export function PrivacyView() {
  const { t, i18n } = useTranslation();
  // Only for a suspended or closed company, reached from the Workspaces Hub.
  const params = useParams<{ workspaceId?: string }>();
  const workspaceId = params.workspaceId ? Number(params.workspaceId) : undefined;
  const api = useMemo(() => privacyApi(workspaceId), [workspaceId]);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PrivacyRequest[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [holds, setHolds] = useState<PrivacyHold[]>([]);
  const [failed, setFailed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [order, setOrder] = useState<{ subject: FoundSubject; kind: PrivacyKind } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const [list, held] = await Promise.all([api.list(page), api.holds()]);
      if (mine !== latest.current) return;
      setRows(list.requests);
      setHasMore(list.has_more);
      setHolds(held.holds);
      setFailed(false);
    } catch {
      if (mine === latest.current) setFailed(true);
    }
  }, [api, page]);

  useEffect(() => {
    void load();
    const reads = latest;
    return () => {
      reads.current += 1;
    };
  }, [load]);

  const working = rows?.some((row) => OPEN.includes(row.status)) ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [working, load]);

  async function act(row: PrivacyRequest, work: () => Promise<void>): Promise<void> {
    setBusy(row.id);
    try {
      await work();
    } catch (err) {
      useUiStore.getState().pushToast({ type: 'error', title: errorText(err, t) });
    } finally {
      setBusy(null);
    }
  }

  const time = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-EG' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const names = (services: Record<string, string>) =>
    Object.keys(services)
      .map((service) => t(`privacy.services.${service}`))
      .join(', ');

  return (
    <div className="space-y-5" data-testid="privacy-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold text-[#101828]">{t('privacy.title')}</h1>
          <InfoTip text={t('privacy.info')} testId="privacy-info" />
        </div>
        <div className="flex gap-2">
          <OmniButton variant="secondary" onClick={() => void load()}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('app.refresh')}
          </OmniButton>
          <OmniButton onClick={() => setPicking(true)}>{t('privacy.newRequest')}</OmniButton>
        </div>
      </div>

      <OmniCard padded={false}>
        {failed ? (
          <p role="alert" className="px-6 py-8 text-sm text-[var(--omni-danger)]">
            {t('invitations.errors.sign_in_unavailable')}
          </p>
        ) : rows === null ? (
          <p className="px-6 py-8 text-sm text-[var(--omni-text-secondary)]">{t('app.loading')}</p>
        ) : rows.length === 0 ? (
          <OmniEmptyState title={t('privacy.empty')} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead>
                <tr className="bg-[var(--omni-tint-strong)]">
                  {['workgroups.colName', 'privacy.request', 'home.channelStatusCol', 'privacy.requestedBy', 'customFields.types.date'].map(
                    (key) => (
                      <th key={key} scope="col" className="px-6 py-3 text-start font-semibold text-[#101828]">
                        {t(key)}
                      </th>
                    )
                  )}
                  <th scope="col" className="px-6 py-3">
                    <span className="sr-only">{t('workgroups.colActions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-testid={`privacy-row-${row.id}`} className="border-t border-[var(--omni-border)]">
                    <td className="px-6 py-3">
                      <span className="block font-medium text-[#101828]" dir="auto">
                        {row.subject.name}
                      </span>
                      <span className="text-xs text-[var(--omni-text-secondary)]">{t(`auditLog.targets.${row.subject.type}`)}</span>
                    </td>
                    <td className="px-6 py-3">
                      {t(`privacy.${row.kind}`)}
                      {row.keep_text && <span className="block text-xs text-[var(--omni-text-secondary)]">{t('privacy.keepText')}</span>}
                    </td>
                    <td className="px-6 py-3">
                      <span className={row.status === 'failed' ? 'font-medium text-[var(--omni-danger)]' : undefined}>
                        {t(`privacy.states.${stateOf(row)}`)}
                      </span>
                      {Object.keys(row.services).length > 0 && (
                        <span className="block text-xs text-[var(--omni-text-secondary)]">
                          {t(row.status === 'failed' ? 'privacy.notFinished' : 'privacy.waitingFor', { services: names(row.services) })}
                        </span>
                      )}
                      {row.can_download && row.expires_at && (
                        <span className="block text-xs text-[var(--omni-text-secondary)]">
                          {t('privacy.availableUntil', { time: time(row.expires_at) })}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-3 text-[var(--omni-text-secondary)]">{row.requested_by ?? '—'}</td>
                    <td className="px-6 py-3 text-[var(--omni-text-secondary)]">{time(row.created_at)}</td>
                    <td className="px-6 py-3 text-end">
                      {row.can_download && (
                        <OmniButton
                          variant="secondary"
                          disabled={busy === row.id}
                          onClick={() => void act(row, async () => save(await api.download(row.id), row))}
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          {t('privacy.download')}
                        </OmniButton>
                      )}
                      {row.status === 'failed' && (
                        <OmniButton
                          variant="secondary"
                          disabled={busy === row.id}
                          onClick={() =>
                            void act(row, async () => {
                              await api.retry(row.id);
                              await load();
                            })
                          }
                        >
                          {t('auth.tryAgain')}
                        </OmniButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(page > 1 || hasMore) && (
          <div className="flex justify-end gap-2 border-t border-[var(--omni-border)] px-6 py-3">
            <OmniButton variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
              {t('common.previous')}
            </OmniButton>
            <OmniButton variant="secondary" disabled={!hasMore} onClick={() => setPage(page + 1)}>
              {t('workgroups.next')}
            </OmniButton>
          </div>
        )}
      </OmniCard>

      {holds.length > 0 && (
        <OmniCard>
          <div className="mb-3 flex items-center gap-2">
            <h2 className="text-base font-semibold text-[#101828]">{t('privacy.hold')}</h2>
            <InfoTip text={t('privacy.holdInfo')} />
          </div>
          <ul className="divide-y divide-[var(--omni-border)] text-sm" data-testid="privacy-holds">
            {holds.map((hold) => (
              <li key={hold.contact_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <span className="font-medium text-[#101828]" dir="auto">
                    {hold.name}
                  </span>
                  <span className="block text-xs text-[var(--omni-text-secondary)]">
                    {[hold.placed_by, time(hold.created_at)].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <OmniButton
                  variant="secondary"
                  onClick={() =>
                    void api
                      .hold(hold.contact_id, false)
                      .then(load)
                      .catch((err: unknown) => useUiStore.getState().pushToast({ type: 'error', title: errorText(err, t) }))
                  }
                >
                  {t('privacy.releaseHold')}
                </OmniButton>
              </li>
            ))}
          </ul>
        </OmniCard>
      )}

      {picking && (
        <SubjectPicker
          workspaceId={workspaceId}
          onClose={() => setPicking(false)}
          onPick={(subject, kind) => {
            setPicking(false);
            setOrder({ subject, kind });
          }}
        />
      )}
      {order && (
        <PrivacyDialog
          subjectType={order.subject.type}
          subjectId={order.subject.id}
          kind={order.kind}
          workspaceId={workspaceId}
          onClose={() => setOrder(null)}
          onDone={() => {
            setPage(1);
            void load();
          }}
        />
      )}
    </div>
  );
}
