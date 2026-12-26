import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { inputClass } from './campaignUi';
import { LiftCheck } from './LiftCheck';
import { fromDateField } from '@/lib/dates';
import { ZoneTip } from '@/design-system/ZoneTip';

/** The answer was lost: the campaign may or may not have started. */
export const UNKNOWN_RESULT = 'campaigns.send.unknown';

interface Props {
  people: number;
  /** What is left of the number's daily limit, when it has one. */
  left: number | null;
  busy: boolean;
  error: string[] | null;
  /** The number is restricted and the server takes an admin's word that Meta lifted it. */
  lift: boolean;
  onSend: (scheduledAt?: string, lifted?: boolean) => void;
  onCancel: () => void;
}

export function SendDialog({ people, left, busy, error, lift, onSend, onCancel }: Props) {
  const { t, i18n } = useTranslation();
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const [past, setPast] = useState(false);
  const [lifted, setLifted] = useState(false);
  const number = new Intl.NumberFormat(i18n.language);
  const typed = later ? fromDateField(when) : null;
  const time = typed ? new Date(typed) : null;

  return (
    <ConfirmDialog
      title={t('campaigns.send.title')}
      confirmLabel={t(later ? 'campaigns.send.confirmLater' : 'campaigns.send.confirmNow')}
      danger={false}
      busy={busy}
      cancelDisabled={busy}
      confirmDisabled={(lift && !lifted) || (later && (!time || time.getTime() <= Date.now()))}
      onConfirm={() => {
        if (!later) return onSend(undefined, lift);
        // Checked again at the click: the dialog may have been open past the chosen time.
        if (time && time.getTime() > Date.now()) return onSend(time.toISOString(), lift);
        setPast(true);
      }}
      onCancel={onCancel}
    >
      <p className="font-semibold text-[var(--omni-text-primary)]">
        {t('campaigns.send.people', { n: number.format(people) })}
      </p>
      {left !== null && people > left && (
        <p className="text-[#B54708]">{t('campaigns.send.overLimit', { left: number.format(left) })}</p>
      )}
      <fieldset className="flex gap-5 text-[var(--omni-text-primary)]">
        <legend className="mb-1">{t('campaigns.send.when')}</legend>
        {[false, true].map((value) => (
          <label key={String(value)} className="flex items-center gap-2">
            <input type="radio" name="campaign-when" disabled={busy} checked={later === value} onChange={() => setLater(value)} />
            {t(value ? 'campaigns.send.laterOption' : 'campaigns.send.nowOption')}
          </label>
        ))}
      </fieldset>
      {later ? (
        <div className="text-[var(--omni-text-primary)]">
          <div className="flex items-center gap-1">
            <label htmlFor="campaign-send-at">{t('campaigns.send.dateTime')}</label>
            <ZoneTip />
          </div>
          <input id="campaign-send-at" type="datetime-local" className={inputClass} value={when} onChange={(e) => { setWhen(e.target.value); setPast(false); }} />
        </div>
      ) : (
        <p>{t('campaigns.send.warning')}</p>
      )}
      {lift && <LiftCheck checked={lifted} onChange={setLifted} />}
      {later && past && (
        <p role="alert" className="text-[var(--omni-danger-dark)]">{t('campaigns.send.past')}</p>
      )}
      {error && (
        <div role="alert" className="text-[var(--omni-danger-dark)]">
          {error.map((key) => (
            <p key={key}>{t(key)}</p>
          ))}
          {error[0] === UNKNOWN_RESULT && (
            <Link to="/setup/campaigns" className="text-[var(--omni-primary)] underline">{t('campaigns.create.back')}</Link>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
