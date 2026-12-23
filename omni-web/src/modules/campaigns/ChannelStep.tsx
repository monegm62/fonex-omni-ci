import { useCallback, useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ChannelRestriction, ChannelSummary, MessagingLimit } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { limitState } from './campaignFormat';
import { StepCard } from './StepCard';

async function fetchNumbers(): Promise<ChannelSummary[]> {
  const { channels } = await useAuthStore.getState().api.listChannels({ kind: 'whatsapp_cloud', per_page: 50 });
  return channels.sort((a, b) => Number(isOff(a)) - Number(isOff(b)));
}

// A disabled account is disconnected, and confirming that Meta lifted it is what reconnects it.
// Lifting a utility restriction reconnects nothing.
const isOff = (n: ChannelSummary) =>
  n.connection_status === 'disconnected' &&
  !(n.restriction?.confirmable && n.restriction.reason === 'account_restricted');

const QUALITY = ['GREEN', 'YELLOW', 'RED'];

/** `left` is what the page needs for the confirm dialog: null when there is no number to show. */
function NumberHealth({ channelId, onLeft }: { channelId: number; onLeft: (left: number | null) => void }) {
  const { t, i18n } = useTranslation();
  const [limit, setLimit] = useState<MessagingLimit | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    useAuthStore
      .getState()
      .api.getChannelMessagingLimit(channelId)
      .then((answer) => {
        if (!alive) return;
        setLimit(answer);
        const state = limitState(answer);
        onLeft(state.kind === 'count' ? state.left : null);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [channelId, onLeft]);

  if (failed) return <p role="status" className="mt-4 text-sm text-[#B54708]">{t('campaigns.health.error')}</p>;

  const number = new Intl.NumberFormat(i18n.language);
  const state = limit && limitState(limit);
  return (
    <div role="status">
      <dl className="mt-4 grid min-h-14 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-[var(--omni-text-secondary)]">{t('campaigns.health.dailyLimit')}</dt>
          <dd>
            {!state ? (
              t('campaigns.health.checkingLimit')
            ) : state.kind === 'count' ? (
              <>
                <span className="flex items-center gap-1 font-semibold">
                  {number.format(state.limit)}
                  <InfoTip text={t('campaigns.health.canMessage', { limit: number.format(state.limit) })} />
                </span>
                <span>
                  {t('campaigns.health.left')}: <strong>{number.format(state.left)}</strong>
                </span>
              </>
            ) : (
              t(state.kind === 'none' ? 'campaigns.health.noCap' : 'campaigns.health.unknown')
            )}
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1 text-[var(--omni-text-secondary)]">
            {t('campaigns.health.templates')}
            <InfoTip text={t('campaigns.health.templatesHelp')} />
          </dt>
          <dd className="font-semibold">
            {limit ? number.format(limit.template_sent_24h) : t('campaigns.health.checkingTemplates')}
          </dd>
        </div>
        {limit?.quality_rating && QUALITY.includes(limit.quality_rating) && (
          <div>
            <dt className="text-[var(--omni-text-secondary)]">{t('campaigns.health.quality')}</dt>
            <dd>
              <OmniBadge tone={limit.quality_rating === 'GREEN' ? 'success' : limit.quality_rating === 'YELLOW' ? 'warning' : 'danger'}>
                {t(`campaigns.health.${limit.quality_rating}`)}
              </OmniBadge>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

interface Props {
  channelId: number | null;
  onPick: (id: number, restriction: ChannelRestriction | null) => void;
  onLeft: (left: number | null) => void;
}

export function ChannelStep({ channelId, onPick, onLeft }: Props) {
  const { t, i18n } = useTranslation();
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const [numbers, setNumbers] = useState<ChannelSummary[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    fetchNumbers().then(setNumbers).catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const connected = numbers?.filter((n) => n.connection_status !== 'disconnected').length ?? 0;
  const held = numbers?.find((n) => n.id === channelId)?.restriction;

  return (
    <StepCard
      number={1}
      title={t('campaigns.channel.title')}
      caption={numbers ? t('campaigns.channel.connectedCount', { n: connected }) : ''}
      done={channelId !== null}
    >
      {failed ? (
        <div>
          <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">{t('campaigns.channel.error')}</p>
          <OmniButton variant="secondary" onClick={load}>{t('campaigns.tryAgain')}</OmniButton>
        </div>
      ) : !numbers ? (
        <p role="status" className="text-sm">{t('campaigns.channel.loading')}</p>
      ) : (
        <>
          {numbers.length > 0 && (
            <fieldset>
              <legend className="mb-2 text-xs uppercase text-[var(--omni-text-secondary)]">{t('campaigns.channel.sendFrom')}</legend>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {numbers.map((n) => {
                  const off = isOff(n);
                  const down = n.connection_status === 'disconnected';
                  return (
                    <label
                      key={n.id}
                      title={n.name}
                      className={clsx(
                        'block rounded-lg border p-3 focus-within:ring-2 focus-within:ring-[var(--omni-primary)]/40',
                        channelId === n.id ? 'border-[var(--omni-primary)]' : 'border-[var(--omni-border)]',
                        off ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="campaign-channel"
                          disabled={off}
                          checked={channelId === n.id}
                          onChange={() => onPick(n.id, n.restriction ?? null)}
                        />
                        <bdi className="truncate font-medium text-sm">{n.name}</bdi>
                        <OmniBadge tone={down ? 'danger' : 'success'} className="ms-auto">
                          {t(down ? 'campaigns.channel.disconnected' : 'campaigns.channel.connected')}
                        </OmniBadge>
                      </span>
                      <span dir="ltr" className="ms-6 mt-1 block w-fit text-sm">{n.phone_masked}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
          {connected === 0 && (
            <p className="mt-2 text-sm">
              {t('campaigns.channel.none')}{' '}
              <Link to="/setup/channels" className="text-[var(--omni-primary)] underline">{t('campaigns.channel.connect')}</Link>
            </p>
          )}
          {held?.active && (
            <p className="mt-3 flex flex-wrap items-center gap-1 text-sm text-[var(--omni-danger-dark)]">
              {t(`campaigns.pause.${held.reason}.reason`)}
              {held.until && <span>· {t('campaigns.until', { date: date.format(new Date(held.until)) })}</span>}
              <InfoTip text={t(`campaigns.pause.${held.reason}.todo`)} />
            </p>
          )}
          {channelId !== null && <NumberHealth key={channelId} channelId={channelId} onLeft={onLeft} />}
        </>
      )}
    </StepCard>
  );
}
