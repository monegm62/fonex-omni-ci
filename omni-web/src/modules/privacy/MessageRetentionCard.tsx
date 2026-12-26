import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { Frame, inputClass } from '@/modules/workspaces/CompanyDialogs';
import { useUiStore } from '@/stores/ui.store';
import type { MessageRetention, privacyApi } from './privacyApi';

const endless = (months: number) => (months === 0 ? Infinity : months);

/** How long the company keeps its messages. A shorter time is confirmed first, and starts after seven days. */
export function MessageRetentionCard({ api }: { api: ReturnType<typeof privacyApi> }) {
  const { t, i18n } = useTranslation();
  const [kept, setKept] = useState<MessageRetention | null>(null);
  const [failed, setFailed] = useState(false);
  const [shorter, setShorter] = useState<{ months: number; messages: number | null } | null>(null);

  useEffect(() => {
    let gone = false;
    api
      .retention()
      .then((res) => !gone && setKept(res.message_retention))
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [api]);

  const refused = () => useUiStore.getState().pushToast({ type: 'error', title: t('common.error') });

  async function choose(months: number): Promise<void> {
    try {
      if (kept && endless(months) < endless(kept.months)) {
        setShorter({ months, messages: (await api.olderMessages(months)).messages });
      } else {
        setKept((await api.setRetention(months)).message_retention);
      }
    } catch {
      refused();
    }
  }

  const number = (value: number) => value.toLocaleString(i18n.language);

  return (
    <OmniCard data-testid="message-retention">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-[#101828]">
          <span id="message-retention-title">{t('messageRetention.title')}</span>
          <InfoTip text={t('messageRetention.info')} />
        </h2>
        {kept && (
          <select
            aria-labelledby="message-retention-title"
            className={`${inputClass} sm:w-56`}
            value={kept.months}
            onChange={(e) => void choose(Number(e.target.value))}
          >
            {kept.choices.map((months) => (
              <option key={months} value={months}>
                {t(`messageRetention.time.${months}`)}
              </option>
            ))}
          </select>
        )}
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-sm text-[var(--omni-danger)]">
          {t('common.error')}
        </p>
      )}
      {kept?.pending_at && kept.pending_months !== null && (
        <div data-testid="message-retention-pending" className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            {t('messageRetention.pending', {
              time: t(`messageRetention.time.${kept.pending_months}`),
              date: new Date(kept.pending_at).toLocaleDateString(i18n.language),
            })}
          </span>
          <OmniButton
            variant="secondary"
            onClick={() =>
              void api
                .takeBackRetention()
                .then((res) => setKept(res.message_retention))
                .catch(refused)
            }
          >
            {t('writing.undo')}
          </OmniButton>
        </div>
      )}
      {kept && !kept.on && <p className="mt-3 text-sm text-[var(--omni-text-secondary)]">{t('messageRetention.off')}</p>}
      {shorter && (
        <Frame
          testId="message-retention-dialog"
          title={t('messageRetention.title')}
          submitLabel={t('common.save')}
          danger
          onClose={() => setShorter(null)}
          onSubmit={async () => setKept((await api.setRetention(shorter.months)).message_retention)}
        >
          <p className="text-[13px] leading-relaxed">
            {shorter.messages === null
              ? t('messageRetention.confirmMany', { time: t(`messageRetention.time.${shorter.months}`) })
              : t('messageRetention.confirm', {
                  time: t(`messageRetention.time.${shorter.months}`),
                  messages: number(shorter.messages),
                })}
          </p>
        </Frame>
      )}
    </OmniCard>
  );
}
