import { useEffect, useId, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { installationApi, type Licence } from './installationApi';
import { formatDate } from '@/lib/dates';

const TONE = { active: 'success', ending: 'warning', grace: 'warning', ended: 'danger' } as const;
const ERRORS = ['missing', 'invalid', 'other_installation', 'older', 'ended'];

/** The licence of the whole installation: the owner sees it here and uploads a new one. */
export function LicenceCard() {
  const { t } = useTranslation();
  const fileId = useId();
  const [licence, setLicence] = useState<Licence | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    installationApi(useAuthStore.getState().api)
      .licence()
      .then((res) => setLicence(res.licence))
      .catch(() => setFailed(true));
  }, []);

  async function upload(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    setError('');
    try {
      // A licence is under 1 KB; nothing larger is read.
      const text = await file.slice(0, 10_000).text();
      setLicence((await installationApi(useAuthStore.getState().api).uploadLicence(text)).licence);
      useUiStore.getState().pushToast({ type: 'success', title: t('licence.uploaded') });
      void useAuthStore.getState().hydrateFromApi();
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
      setError(code && ERRORS.includes(code) ? `licence.error.${code}` : 'common.error');
    } finally {
      // The same file can be chosen again.
      input.value = '';
    }
  }

  const used = ({ used: count, limit }: { used: number; limit: number | null }) => (limit === null ? String(count) : `${count} / ${limit}`);
  const facts: Array<[string, string | null]> = licence
    ? [
        ['licence.customer', licence.customer],
        ['licence.plan', licence.plan_name],
        ['installation.expiresOn', formatDate(licence.ends_on)],
        ['licence.graceEndsOn', licence.grace_ends_on && formatDate(licence.grace_ends_on)],
        ['licence.workspaces', used(licence.limits.companies)],
        ['installation.maxUsers', used(licence.limits.users)],
        ['installation.maxChannels', used(licence.limits.channels)],
      ]
    : [];

  return (
    <OmniCard data-testid="licence-card">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {t('licence.title')}
          <InfoTip text={t('licence.info')} testId="licence-info" />
          {licence?.state === 'none' && <OmniBadge tone="neutral">{t('licence.none')}</OmniBadge>}
          {licence && licence.state !== 'none' && <OmniBadge tone={TONE[licence.state]}>{t(`licence.state.${licence.state}`)}</OmniBadge>}
        </h2>
        <div>
          <input id={fileId} data-testid="licence-file" type="file" accept=".lic,.txt" onChange={(e) => void upload(e)} className="peer sr-only" />
          <label
            htmlFor={fileId}
            className="omni-btn inline-flex cursor-pointer items-center justify-center border border-[#D0D5DD] bg-white px-4 text-[var(--omni-primary)] hover:bg-[#F9FAFB] peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--omni-primary)]"
          >
            {t('licence.upload')}
          </label>
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-[var(--omni-danger)]">
          {t(error)}
        </p>
      )}
      {/* A new licence can be uploaded even when the present one cannot be shown. */}
      {!licence && <p className="text-sm text-[var(--omni-text-secondary)]">{t(failed ? 'common.error' : 'app.loading')}</p>}
      {licence && (licence.problem || licence.clock_back) && (
        <p role="status" data-testid="licence-problem" className="mb-3 text-[13px] text-[var(--omni-danger)]">
          {licence.problem && t(`licence.error.${licence.problem}`)} {licence.clock_back && t('licence.clockBack')}
        </p>
      )}
      {licence && (
        <dl className="grid gap-3 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
          <div className="sm:col-span-2 lg:col-span-1">
            <dt className="text-[var(--omni-text-secondary)]">{t('licence.installationId')}</dt>
            <dd className="font-mono text-xs break-all select-all" dir="ltr">
              {licence.installation_id}
            </dd>
          </div>
          {facts.map(
            ([label, value]) =>
              value !== null && (
                <div key={label}>
                  <dt className="text-[var(--omni-text-secondary)]">{t(label)}</dt>
                  <dd className="font-medium">
                    <bdi>{value}</bdi>
                  </dd>
                </div>
              )
          )}
        </dl>
      )}
    </OmniCard>
  );
}
