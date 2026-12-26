import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniDataTable } from '@/design-system/OmniDataTable';
import { publicApi, type WebhookDelivery } from './api';
import { formatDateTime } from '@/lib/dates';

const TONES = { pending: 'warning', delivered: 'success', failed: 'danger' } as const;
const TEST_WAIT_MS = 2_000;

/** What was sent to one webhook in the last 14 days: when, which event and the answer, never the text. */
export function WebhookDeliveries({ webhookId, testing }: { webhookId: number; testing: boolean }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<WebhookDelivery[]>([]);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(
    async (before?: number) => {
      try {
        const page = await publicApi.deliveries(webhookId, before);
        setRows((shown) => (before ? [...shown, ...page.deliveries] : page.deliveries));
        setMore(page.more);
        setFailed(false);
      } catch {
        setFailed(true);
      }
    },
    [webhookId]
  );

  useEffect(() => {
    void load();
  }, [load, testing]);

  // A test is on its way: its answer comes within seconds.
  const waiting = rows.some((row) => row.event === 'test' && row.status === 'pending');
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => void load(), TEST_WAIT_MS);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  function answer(row: WebhookDelivery) {
    if (row.response_status) return <bdi dir="ltr">HTTP {row.response_status}</bdi>;
    return row.error ? t(`publicApi.errors.${row.error}`) : '—';
  }

  function cell(column: string, row: WebhookDelivery) {
    switch (column) {
      case 'time':
        return <time dateTime={row.created_at}>{formatDateTime(row.created_at)}</time>;
      case 'event':
        return t(`publicApi.eventNames.${row.event.replace('.', '_')}`);
      case 'status':
        return <OmniBadge tone={TONES[row.status]}>{t(`publicApi.results.${row.status}`)}</OmniBadge>;
      case 'answer':
        return answer(row);
      default:
        return row.attempts;
    }
  }

  if (failed) {
    return (
      <p role="alert" className="py-3 text-sm text-red-700">
        {t('publicApi.loadFailed')}
      </p>
    );
  }
  return (
    <div data-testid={`deliveries-${webhookId}`} className="mt-3 space-y-2">
      <OmniDataTable
        columns={['time', 'event', 'status', 'answer', 'attempts'].map((key) => ({ key, label: t(`publicApi.log.${key}`) }))}
        rows={rows as unknown as Record<string, unknown>[]}
        renderCell={(column, row) => cell(column, row as unknown as WebhookDelivery)}
      />
      {more && (
        <OmniButton variant="secondary" onClick={() => void load(rows[rows.length - 1].id)}>
          {t('publicApi.log.more')}
        </OmniButton>
      )}
    </div>
  );
}
