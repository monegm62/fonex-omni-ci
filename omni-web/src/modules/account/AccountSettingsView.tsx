import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniCard } from '@/design-system/OmniCard';
import { InfoTip } from '@/design-system/InfoTip';
import { TimezoneSelect } from '@/design-system/TimezoneSelect';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniBadge } from '@/design-system/OmniBadge';
import { DEFAULT_BRANDING } from '@/design-system/branding';
import { readableInk, readableOn } from '@widget/colour';

import { LlmSettingsCard } from './LlmSettingsCard';
import { TranscriptionSettingsCard } from './TranscriptionSettingsCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import type { SupportedLocale } from '@/app/i18n';

export function AccountSettingsView() {
  const { t, i18n } = useTranslation();

  const user = useAuthStore((s) => s.user);
  const role = useAuthStore((s) => s.role);
  const branding = useAuthStore((s) => s.branding);
  const activeWorkspace = useAuthStore((s) => s.activeWorkspace);
  const pushToast = useUiStore((s) => s.pushToast);

  const [savingLang, setSavingLang] = useState(false);
  const [savingBranding, setSavingBranding] = useState(false);
  const [savingTimezone, setSavingTimezone] = useState(false);
  const [savingThresholds, setSavingThresholds] = useState(false);
  const [notReadyWarningMin, setNotReadyWarningMin] = useState(
    activeWorkspace?.not_ready_warning_min ?? 45
  );
  const [notReadyExceededMin, setNotReadyExceededMin] = useState(
    activeWorkspace?.not_ready_exceeded_min ?? 60
  );
  // R8 B13: workspace CSAT goal (the dashed Goal line on the CSAT charts).
  const [savingCsatGoal, setSavingCsatGoal] = useState(false);
  const [csatGoalInput, setCsatGoalInput] = useState(String(activeWorkspace?.csat_goal_pct ?? 80));
  const csatGoalEdited = useRef(false);
  const csatGoalInputId = useId();
  const csatGoalErrorId = useId();
  const csatGoalValue = /^\d+$/.test(csatGoalInput.trim()) ? Number(csatGoalInput.trim()) : NaN;
  const csatGoalValid = Number.isInteger(csatGoalValue) && csatGoalValue >= 1 && csatGoalValue <= 100;
  const [workspaceTimezone, setWorkspaceTimezone] = useState(
    activeWorkspace?.timezone || 'Africa/Cairo'
  );
  const [productName, setProductName] = useState(branding.product_name || 'Fonex Omni');
  const [primaryColor, setPrimaryColor] = useState(branding.primary_color || DEFAULT_BRANDING.primary_color);
  const [primaryDarkColor, setPrimaryDarkColor] = useState(
    branding.primary_dark_color || DEFAULT_BRANDING.primary_dark_color
  );
  const [accentColor, setAccentColor] = useState(branding.accent_color || DEFAULT_BRANDING.accent_color);

  const isAdmin = role === 'admin';
  const activeWorkspaceId = activeWorkspace?.id ?? null;
  // The id the requests are sent with (it changes before the workspace is loaded).
  const requestWorkspaceId = useAuthStore((s) => s.selectedWorkspaceId);
  const knownCsatGoal = activeWorkspace?.csat_goal_pct ?? null;

  // The saved goal is part of the workspace list item. When the active
  // workspace in memory does not carry it yet, read it from the list so
  // the field shows the stored value, not the default.
  useEffect(() => {
    if (!isAdmin || activeWorkspaceId == null || knownCsatGoal != null) return undefined;
    let cancelled = false;
    void useAuthStore
      .getState()
      .api.listWorkspaces()
      .then((res) => {
        const goal = res.workspaces.find((ws) => ws.id === activeWorkspaceId)?.csat_goal_pct;
        if (cancelled || typeof goal !== 'number') return;
        useAuthStore.setState((s) => ({
          activeWorkspace:
            s.activeWorkspace && s.activeWorkspace.id === activeWorkspaceId
              ? { ...s.activeWorkspace, csat_goal_pct: goal }
              : s.activeWorkspace,
        }));
        if (!csatGoalEdited.current) setCsatGoalInput(String(goal));
      })
      .catch(() => {
        // The field keeps the default; saving still works.
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, activeWorkspaceId, knownCsatGoal]);

  async function selectLanguage(nextLocale: SupportedLocale): Promise<void> {
    setSavingLang(true);
    try {
      await useAuthStore.getState().updateLanguage(nextLocale);
      pushToast({ type: 'success', title: t('accountSettings.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSavingLang(false);
    }
  }

  async function saveBranding(e: FormEvent): Promise<void> {
    e.preventDefault();
    setSavingBranding(true);
    try {
      await useAuthStore.getState().updateBranding({
        product_name: productName,
        primary_color: primaryColor,
        primary_dark_color: primaryDarkColor,
        accent_color: accentColor,
      });
      pushToast({ type: 'success', title: t('accountSettings.brandingSavedToast') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSavingBranding(false);
    }
  }

  async function saveTimezone(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!activeWorkspace) return;
    setSavingTimezone(true);
    try {
      await useAuthStore.getState().api.updateWorkspaceTimezone(activeWorkspace.id, workspaceTimezone);
      pushToast({ type: 'success', title: t('reports.workspaceTimezoneSaved') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSavingTimezone(false);
    }
  }

  async function saveThresholds(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!activeWorkspace) return;
    setSavingThresholds(true);
    try {
      await useAuthStore
        .getState()
        .api.updateNotReadyThresholds(activeWorkspace.id, notReadyWarningMin, notReadyExceededMin);
      pushToast({ type: 'success', title: t('reports.notReadyThresholdsSaved') });
    } catch {
      pushToast({ type: 'error', title: t('accountSettings.saveFailedToast') });
    } finally {
      setSavingThresholds(false);
    }
  }

  async function saveCsatGoal(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!activeWorkspace || !csatGoalValid) return;
    setSavingCsatGoal(true);
    try {
      const res = await useAuthStore.getState().api.updateCsatGoal(activeWorkspace.id, csatGoalValue);
      useAuthStore.setState((s) => ({
        activeWorkspace: s.activeWorkspace
          ? { ...s.activeWorkspace, csat_goal_pct: res.csat_goal_pct }
          : s.activeWorkspace,
      }));
      setCsatGoalInput(String(res.csat_goal_pct));
      pushToast({ type: 'success', title: t('reports.csatGoalSaved') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('accountSettings.saveFailedToast'),
        message: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingCsatGoal(false);
    }
  }

  return (
    <div data-testid="account-settings-view">
      <OmniBreadcrumbCard
        items={[{ label: t('accountSettings.title') }]}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-5">
        <OmniCard>
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)] mb-4">
            {t('accountSettings.profileSection')}
          </h2>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs text-[var(--omni-text-secondary)]">
                {t('accountSettings.fullName')}
              </dt>
              <dd className="font-medium mt-0.5">{user?.name ?? '-'}</dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--omni-text-secondary)]">
                {t('accountSettings.email')}
              </dt>
              <dd className="font-medium mt-0.5">{user?.email ?? '-'}</dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--omni-text-secondary)]">
                {t('accountSettings.role')}
              </dt>
              <dd className="mt-0.5">
                <OmniBadge tone="teal">{t(`roles.${role}`)}</OmniBadge>
              </dd>
            </div>
          </dl>
        </OmniCard>

        <OmniCard>
          <h2 className="mb-4 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('accountSettings.languageSection')}
          </h2>

          <div className="flex flex-wrap gap-3">
            <OmniButton
              variant={i18n.language === 'en' ? 'primary' : 'secondary'}
              disabled={savingLang}
              data-testid="lang-btn-en"
              onClick={() => void selectLanguage('en')}
            >
              {t('accountSettings.english')}
            </OmniButton>
            <OmniButton
              variant={i18n.language === 'ar' ? 'primary' : 'secondary'}
              disabled={savingLang}
              data-testid="lang-btn-ar"
              onClick={() => void selectLanguage('ar')}
            >
              {t('accountSettings.arabic')}
            </OmniButton>
          </div>
        </OmniCard>
      </div>

      {isAdmin && (
        <OmniCard>
          <h2 className="mb-4 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('accountSettings.brandingSection')}
          </h2>

          <form
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end"
            onSubmit={(e) => void saveBranding(e)}
          >
            <div>
              <label htmlFor="account-settings-product-name" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('accountSettings.productName')}
              </label>
              <input id="account-settings-product-name"
                value={productName}
                type="text"
                className="w-full h-10 rounded-[5px] border border-[var(--omni-border-input)] px-3 text-sm"
                onChange={(e) => setProductName(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="account-settings-primary-color" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('accountSettings.primaryColor')}
              </label>
              <input id="account-settings-primary-color"
                value={primaryColor}
                type="color"
                className="w-full h-10 rounded-[5px] border border-[var(--omni-border-input)] p-1 cursor-pointer"
                onChange={(e) => setPrimaryColor(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="account-settings-primary-dark-color" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('accountSettings.primaryDarkColor')}
              </label>
              <input id="account-settings-primary-dark-color"
                value={primaryDarkColor}
                type="color"
                className="w-full h-10 rounded-[5px] border border-[var(--omni-border-input)] p-1 cursor-pointer"
                onChange={(e) => setPrimaryDarkColor(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="account-settings-accent-color" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('accountSettings.accentColor')}
              </label>
              <input id="account-settings-accent-color"
                value={accentColor}
                type="color"
                className="w-full h-10 rounded-[5px] border border-[var(--omni-border-input)] p-1 cursor-pointer"
                onChange={(e) => setAccentColor(e.target.value)}
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-end gap-4 pt-2">
              {/* The result, before it is saved: text on the company's colour, and the colour as text. */}
              <span data-testid="branding-sample" className="inline-flex items-center gap-3 text-sm font-medium" aria-hidden="true">
                <span
                  className="rounded-[5px] px-4 py-2"
                  style={{ backgroundColor: primaryColor, color: readableOn(primaryColor) }}
                >
                  {productName}
                </span>
                <span style={{ color: readableInk(primaryColor) }}>{productName}</span>
              </span>
              <OmniButton type="submit" disabled={savingBranding} data-testid="save-branding-btn">
                {t('app.save')}
              </OmniButton>
            </div>
          </form>
        </OmniCard>
      )}

      {isAdmin && (
        <OmniCard className="mt-5">
          <div className="mb-4 flex items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('reports.workspaceTimezoneTitle')}
            </h2>
            <InfoTip text={t('reports.workspaceTimezoneDesc')} testId="workspace-timezone-title-info" />
          </div>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void saveTimezone(e)}>
            <TimezoneSelect
              value={workspaceTimezone}
              onChange={setWorkspaceTimezone}
              testId="workspace-timezone-select"
              className="min-w-[260px] flex-1 max-w-md"
            />
            <OmniButton type="submit" disabled={savingTimezone} data-testid="save-timezone-btn">
              {t('app.save')}
            </OmniButton>
          </form>
        </OmniCard>
      )}

      {isAdmin && (
        <OmniCard className="mt-5">
          <div className="mb-4 flex items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('reports.notReadyThresholdsTitle')}
            </h2>
            <InfoTip text={t('reports.notReadyThresholdsDesc')} testId="not-ready-thresholds-title-info" />
          </div>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => void saveThresholds(e)}>
            <div>
              <label htmlFor="account-settings-not-ready-warning-min" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('reports.notReadyWarningMin')}
              </label>
              <input id="account-settings-not-ready-warning-min"
                type="number"
                min={0}
                value={notReadyWarningMin}
                onChange={(e) => setNotReadyWarningMin(Number(e.target.value))}
                data-testid="not-ready-warning-min-input"
                className="h-10 w-36 rounded-[5px] border border-[var(--omni-border-input)] px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="account-settings-not-ready-exceeded-min" className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5">
                {t('reports.notReadyExceededMin')}
              </label>
              <input id="account-settings-not-ready-exceeded-min"
                type="number"
                min={0}
                value={notReadyExceededMin}
                onChange={(e) => setNotReadyExceededMin(Number(e.target.value))}
                data-testid="not-ready-exceeded-min-input"
                className="h-10 w-36 rounded-[5px] border border-[var(--omni-border-input)] px-3 text-sm"
              />
            </div>
            <OmniButton type="submit" disabled={savingThresholds} data-testid="save-thresholds-btn">
              {t('app.save')}
            </OmniButton>
          </form>
        </OmniCard>
      )}

      {isAdmin && (
        <OmniCard className="mt-5">
          <div className="mb-4 flex items-center gap-2">
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('reports.csatGoalTitle')}
            </h2>
            <InfoTip
              text={t('reports.csatGoalTooltip')}
              testId="csat-goal-info"
              panelTestId="csat-goal-tooltip"
            />
          </div>
          <form
            noValidate
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => void saveCsatGoal(e)}
          >
            <div>
              <label
                htmlFor={csatGoalInputId}
                className="block text-xs font-medium text-[var(--omni-text-primary)] mb-1.5"
              >
                {t('reports.csatGoalPct')}
              </label>
              <input
                id={csatGoalInputId}
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                step={1}
                value={csatGoalInput}
                onChange={(e) => {
                  csatGoalEdited.current = true;
                  setCsatGoalInput(e.target.value);
                }}
                aria-invalid={!csatGoalValid}
                aria-describedby={csatGoalValid ? undefined : csatGoalErrorId}
                data-testid="csat-goal-input"
                className="h-10 w-36 rounded-[5px] border border-[var(--omni-border-input)] px-3 text-sm"
              />
            </div>
            <OmniButton
              type="submit"
              disabled={savingCsatGoal || !csatGoalValid}
              data-testid="save-csat-goal-btn"
            >
              {t('app.save')}
            </OmniButton>
            {!csatGoalValid && (
              <p
                id={csatGoalErrorId}
                role="alert"
                data-testid="csat-goal-error"
                className="basis-full text-xs font-medium text-[#B91C1C]"
              >
                {t('reports.csatGoalInvalid')}
              </p>
            )}
          </form>
        </OmniCard>
      )}
      {isAdmin && <LlmSettingsCard key={requestWorkspaceId ?? 'none'} />}
      {isAdmin && <TranscriptionSettingsCard key={`tr-${requestWorkspaceId ?? 'none'}`} />}
    </div>
  );
}
