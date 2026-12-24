import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { AutomationSettings } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import { SwitchField } from '@/design-system/SwitchField';
import { PageStateCard } from '@/modules/agentic-ai/PageStateCard';
import { FieldError, LINK_BUTTON_SECONDARY } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ApiKeysTab } from './ApiKeysTab';
import { CreateNewMenu } from './CreateNewMenu';
import { inputClass, labelClass, LeaveGuard } from './automationUi';

const MAX_SECONDS = 2_147_483_647;
const TIME_FIELDS = ['hours', 'minutes', 'seconds'] as const;

/** Unsaved edits only; kept across tabs. */
interface Draft {
  threshold?: string;
  hours?: string;
  minutes?: string;
  seconds?: string;
  language?: boolean;
}

const pick = (s: AutomationSettings): AutomationSettings => ({
  intent_confidence_threshold: s.intent_confidence_threshold,
  handover_timeout_sec: s.handover_timeout_sec,
  language_detection: s.language_detection,
});

const whole = (text: string, max: number) => (/^\d+$/.test(text) && Number(text) <= max ? Number(text) : null);

/** The reference's framed group with a title chip. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="rounded-md border border-[var(--omni-primary)] px-5 pb-5 pt-3">
      <legend className="rounded-md bg-[var(--omni-primary)] px-2 py-1 text-sm text-white">{title}</legend>
      <div className="flex flex-wrap items-end justify-between gap-4">{children}</div>
    </fieldset>
  );
}

export function ProfileSettingsView() {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<AutomationSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [tab, setTab] = useState('ai');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setSaved(pick(await useAuthStore.getState().api.getAutomationSettings()));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const breadcrumbs = [
    { label: t('automation.dashboard'), to: '/setup/automation' },
    { label: t('automation.profileSettings') },
  ];

  if (!saved) {
    return (
      <div className="p-6">
        <PageStateCard
          breadcrumbs={breadcrumbs}
          state={failed ? 'failed' : 'loading'}
          testIdPrefix="automation-settings"
          onRetry={() => void load()}
        />
      </div>
    );
  }

  const total = saved.handover_timeout_sec;
  const shown = {
    threshold: draft.threshold ?? String(saved.intent_confidence_threshold),
    hours: draft.hours ?? String(Math.floor(total / 3600)),
    minutes: draft.minutes ?? String(Math.floor((total % 3600) / 60)),
    seconds: draft.seconds ?? String(total % 60),
    language: draft.language ?? saved.language_detection,
  };
  const edit = (patch: Draft) => {
    setError('');
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  /** PUT needs all three: the server's values plus this tab's own, never another tab's edits. */
  async function save(patch: Partial<AutomationSettings>, fields: (keyof Draft)[]) {
    if (!saved) return;
    setError('');
    setBusy(true);
    const pushToast = useUiStore.getState().pushToast;
    try {
      const api = useAuthStore.getState().api;
      // Over the server's current values: another tab or admin may have changed them.
      const current = pick(await api.getAutomationSettings());
      const result = await api.saveAutomationSettings({ ...current, ...patch });
      setSaved(pick(result));
      setDraft((prev) => {
        const next = { ...prev };
        for (const field of fields) delete next[field];
        return next;
      });
      pushToast({ type: 'success', title: t('automation.settingsSaved') });
    } catch {
      pushToast({ type: 'error', title: t('automation.saveSettingsError') });
    } finally {
      setBusy(false);
    }
  }

  function saveThreshold() {
    const value = whole(shown.threshold, 100);
    if (value === null) return setError(t('automation.invalidValue'));
    void save({ intent_confidence_threshold: value }, ['threshold']);
  }

  function saveTimeout() {
    const hours = whole(shown.hours, Math.floor(MAX_SECONDS / 3600) - 1);
    const minutes = whole(shown.minutes, 59);
    const seconds = whole(shown.seconds, 59);
    if (hours === null || minutes === null || seconds === null) return setError(t('automation.invalidValue'));
    void save({ handover_timeout_sec: hours * 3600 + minutes * 60 + seconds }, [...TIME_FIELDS]);
  }

  const saveButton = (onClick: () => void) => (
    <OmniButton disabled={busy} onClick={onClick}>
      {t('automation.save')}
    </OmniButton>
  );

  return (
    <div className="p-6" data-testid="automation-profile-settings">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        actions={
          <>
            <Link to="/setup/automation/flows-audit" className={LINK_BUTTON_SECONDARY}>
              {t('observe.audit')}
            </Link>
            <Link to="/setup/automation/functions" className={LINK_BUTTON_SECONDARY}>
              {t('functions.title')}
            </Link>
            <CreateNewMenu />
          </>
        }
      />
      <div className="mb-5 border-b border-[var(--omni-border)]">
        <OmniPillTabs
          tabs={[
            { id: 'ai', label: t('automation.tabAi') },
            { id: 'routing', label: t('automation.routing') },
            { id: 'language', label: t('automation.languageDetection') },
            { id: 'keys', label: t('automation.webhookApiKey') },
          ]}
          value={tab}
          onChange={(next) => {
            setError('');
            setTab(next);
          }}
        />
      </div>

      <fieldset disabled={busy} className="contents">
      {tab === 'ai' && (
        <Group title={t('automation.intentThreshold')}>
          <div className="flex flex-1 flex-wrap items-center gap-4">
            <span className="text-sm">{t('automation.confidenceThreshold')}</span>
            <input
              type="range"
              min={0}
              max={100}
              aria-label={t('automation.confidenceThreshold')}
              className="min-w-40 flex-1 accent-[var(--omni-primary)]"
              value={whole(shown.threshold, 100) ?? 0}
              onChange={(e) => edit({ threshold: e.target.value })}
            />
            <span className="flex items-center gap-1 text-sm">
              <input
                inputMode="numeric"
                aria-label={`${t('automation.confidenceThreshold')} (%)`}
                className={`${inputClass} !w-20`}
                value={shown.threshold}
                onChange={(e) => edit({ threshold: e.target.value })}
              />
              %
            </span>
          </div>
          {saveButton(saveThreshold)}
        </Group>
      )}
      {tab === 'routing' && (
        <Group title={t('automation.handoverTimeout')}>
          <div className="flex gap-2">
            {TIME_FIELDS.map((field) => (
              <div key={field}>
                <label htmlFor={`timeout-${field}`} className={labelClass}>
                  {t(`automation.${field}`)}
                </label>
                <input
                  id={`timeout-${field}`}
                  inputMode="numeric"
                  className={`${inputClass} !w-24`}
                  value={shown[field]}
                  onChange={(e) => edit({ [field]: e.target.value })}
                />
              </div>
            ))}
          </div>
          {saveButton(saveTimeout)}
        </Group>
      )}
      {tab === 'language' && (
        <Group title={t('automation.enableLanguageDetection')}>
          <div className="w-72">
            <SwitchField
              layout="row"
              label={t('automation.enableLanguageDetection')}
              checked={shown.language}
              onChange={(language) => edit({ language })}
            />
          </div>
          {saveButton(() => void save({ language_detection: shown.language }, ['language']))}
        </Group>
      )}
      {tab === 'keys' && <ApiKeysTab />}
      </fieldset>
      <FieldError id={'ProfileSettingsView-error'} message={error} />
      <LeaveGuard dirty={Object.keys(draft).length > 0} />
    </div>
  );
}
