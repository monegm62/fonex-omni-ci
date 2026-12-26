import { useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import { Building2, ImagePlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  type BusinessInfoResponse,
  type BusinessProfile,
  type QuietHours,
  type WeekDay,
  type WorkAvailability,
} from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { TimezoneSelect } from '@/design-system/TimezoneSelect';
import { getAllCountries } from '@/design-system/countries';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { HoursEditor } from './HoursEditor';
import { normalizeAvailability, validateAvailability, type DayError } from './hours';

const inputClass =
  'w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-sm bg-white text-[var(--omni-text-primary)] disabled:bg-slate-50 disabled:opacity-70 focus:outline-none focus:border-[var(--omni-primary)]';
const labelClass = 'block text-sm font-medium text-[var(--omni-text-primary)] mb-1';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

interface FormState {
  workspace_id: number;
  timezone: string;
  logo_url: string | null;
  business_profile: BusinessProfile;
  hours_enabled: boolean;
  work_availability: WorkAvailability;
  /** Missing on an older server. */
  quiet_hours?: QuietHours;
}

function toFormState(res: BusinessInfoResponse): FormState {
  return {
    workspace_id: res.workspace_id,
    timezone: res.timezone || 'Africa/Cairo',
    logo_url: res.logo_url ?? null,
    business_profile: { ...res.business_profile },
    hours_enabled: res.work_availability !== null,
    work_availability: normalizeAvailability(res.work_availability),
    ...(res.quiet_hours ? { quiet_hours: { ...res.quiet_hours } } : {}),
  };
}

function normalizeWebsiteForServer(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function stripProtocolForInput(raw: string | null | undefined): string {
  return (raw ?? '').replace(/^https?:\/\//i, '');
}

function QuietHoursFields({ value, onChange }: { value: QuietHours; onChange: (next: QuietHours) => void }) {
  const { t } = useTranslation();
  return (
    <div className="border-t border-[var(--omni-border)] pt-4 space-y-3">
      <SwitchField
        layout="row"
        testId="toggle-quiet-hours"
        label={t('quietHours.title')}
        info={t('quietHours.info')}
        checked={value.enabled}
        onChange={(enabled) => onChange({ ...value, enabled })}
      />
      {value.enabled && (
        <div className="flex flex-wrap gap-4">
          {(['from', 'to'] as const).map((edge) => (
            <label key={edge} className="flex items-center gap-2 text-sm">
              {t(`reports.filters.${edge}`)}
              <input
                type="time"
                dir="ltr"
                data-testid={`quiet-${edge}`}
                className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-sm bg-white"
                value={value[edge]}
                onChange={(e) => onChange({ ...value, [edge]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export function BusinessInfoView() {
  const { t, i18n } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loaded, setLoaded] = useState<FormState | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dayErrors, setDayErrors] = useState<Partial<Record<WeekDay, DayError>>>({});
  const [saving, setSaving] = useState(false);
  const [logoOpen, setLogoOpen] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const allowLeaveRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    useAuthStore
      .getState()
      .api.getBusinessInfo()
      .then((res) => {
        if (cancelled) return;
        const next = toFormState(res);
        setLoaded(next);
        setForm(structuredClone(next));
      })
      .catch(() => {
        if (!cancelled) setLoadError(t('businessInfo.loadFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const dirty = useMemo(
    () => Boolean(loaded && form && JSON.stringify(loaded) !== JSON.stringify(form)),
    [loaded, form]
  );

  const countries = useMemo(() => getAllCountries(i18n.language), [i18n.language]);

  const blocker = useBlocker(() => dirty && !allowLeaveRef.current);

  useEffect(() => {
    if (!dirty) return undefined;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  if (loadError) {
    return (
      <div className="space-y-5" data-testid="business-info-error">
        <OmniBreadcrumbCard items={[{ label: t('businessInfo.title') }]} />
        <OmniCard>
          <div role="alert" className="text-sm text-[var(--omni-danger)]">
            {loadError}
          </div>
        </OmniCard>
      </div>
    );
  }

  if (!form || !loaded) {
    return (
      <div className="p-6 text-sm text-[var(--omni-text-secondary)]">{t('app.loading')}</div>
    );
  }

  const profile = form.business_profile;
  const setProfile = (patch: Partial<BusinessProfile>) =>
    setForm({ ...form, business_profile: { ...profile, ...patch } });

  async function handleLogo(file: File) {
    setLogoError(null);
    if (!['image/png', 'image/jpeg'].includes(file.type)) {
      setLogoError(t('businessInfo.logoTypeError'));
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError(t('businessInfo.logoSizeError'));
      return;
    }
    setLogoUploading(true);
    try {
      const res = await useAuthStore.getState().api.uploadBusinessLogo(file);
      setForm((prev) => (prev ? { ...prev, logo_url: res.logo_url } : prev));
      setLoaded((prev) => (prev ? { ...prev, logo_url: res.logo_url } : prev));
      setLogoOpen(false);
      pushToast({ type: 'success', title: t('businessInfo.saved') });
    } catch (err) {
      if (err instanceof ApiError && err.message) {
        setLogoError(err.message);
      } else {
        setLogoError(t('businessInfo.saveFailed'));
      }
    } finally {
      setLogoUploading(false);
    }
  }

  async function handleSave() {
    if (!form) return;
    setSaveError(null);

    const rawWebsite = stripProtocolForInput(profile.website).trim();
    if (rawWebsite && !/^[^\s]+\.[^\s]+$/.test(rawWebsite)) {
      setSaveError(t('businessInfo.pleaseValidUrl'));
      return;
    }

    if (form.hours_enabled) {
      const errors = validateAvailability(form.work_availability);
      setDayErrors(errors);
      if (Object.keys(errors).length > 0) {
        setSaveError(t('businessInfo.closeAfterOpen'));
        return;
      }
    } else {
      setDayErrors({});
    }

    const quiet = form.quiet_hours;
    if (quiet?.enabled && (!quiet.from || !quiet.to || quiet.from === quiet.to)) {
      setSaveError(t('quietHours.sameTimes'));
      return;
    }

    setSaving(true);
    try {
      const updated = await useAuthStore.getState().api.updateBusinessInfo({
        timezone: form.timezone,
        business_profile: {
          business_name: profile.business_name ?? null,
          website: normalizeWebsiteForServer(profile.website),
          phone: profile.phone ?? null,
          phone_country: profile.phone_country ?? null,
          country: profile.country ?? null,
          address: profile.address ?? null,
          instagram: profile.instagram ?? null,
          facebook: profile.facebook ?? null,
          x_twitter: profile.x_twitter ?? null,
          whatsapp: profile.whatsapp ?? null,
        },
        work_availability: form.hours_enabled ? form.work_availability : null,
        // Turned off, the times may be half typed: the stored ones stay.
        ...(quiet ? { quiet_hours: quiet.enabled ? quiet : { ...(loaded?.quiet_hours ?? quiet), enabled: false } } : {}),
      });
      const next = toFormState(updated);
      setLoaded(next);
      setForm(structuredClone(next));
      // G6: propagate the saved workspace timezone into the auth store immediately so
      // open views (reports, analytics, home) reflect it without requiring a page reload.
      if (updated.timezone) {
        useAuthStore.setState((state) => ({
          activeWorkspace: state.activeWorkspace
            ? { ...state.activeWorkspace, timezone: updated.timezone }
            : state.activeWorkspace,
          workspaces: state.workspaces.map((ws) =>
            state.activeWorkspace && ws.id === state.activeWorkspace.id
              ? { ...ws, timezone: updated.timezone }
              : ws
          ),
        }));
      }
      pushToast({ type: 'success', title: t('businessInfo.saved') });
    } catch (err) {
      if (err instanceof ApiError && err.message) {
        setSaveError(err.message);
      } else {
        setSaveError(t('businessInfo.saveFailed'));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5" data-testid="business-info-view">
      <OmniBreadcrumbCard items={[{ label: t('businessInfo.title') }]} />

      {saveError && (
        <div
          role="alert"
          data-testid="business-info-save-error"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-[var(--omni-danger)]"
        >
          {saveError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <OmniCard>
          <div className="flex flex-col gap-5">
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('businessInfo.generalInfo')}
            </h2>

            <div>
              <div className="flex items-center gap-1.5 mb-2">
                <span className="text-sm font-medium text-[var(--omni-text-primary)]">
                  {t('businessInfo.businessLogo')}
                </span>
                <InfoTip
                  text={`${t('businessInfo.recommendedSize')} · ${t('businessInfo.supports')}`}
                  testId="business-logo-info"
                />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <div className="h-16 w-16 rounded-lg border border-[var(--omni-border)] bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                  {form.logo_url ? (
                    <img
                      src={form.logo_url}
                      alt={t('businessInfo.businessLogo')}
                      className="h-full w-full object-contain"
                      data-testid="business-logo-preview"
                    />
                  ) : (
                    <Building2 className="h-7 w-7 text-[var(--omni-text-muted)]" aria-hidden="true" />
                  )}
                </div>
                <OmniButton
                  variant="secondary"
                  data-testid="update-logo-btn"
                  onClick={() => {
                    setLogoError(null);
                    setLogoOpen(true);
                  }}
                >
                  <ImagePlus className="h-4 w-4" aria-hidden="true" />
                  <span>{t('businessInfo.updateImage')}</span>
                </OmniButton>
              </div>
              {logoError && !logoOpen && (
                <div role="alert" data-testid="logo-field-error" className="mt-1.5 text-xs text-[var(--omni-danger)]">
                  {logoError}
                </div>
              )}
            </div>

            <div>
              <label className={labelClass} htmlFor="business-name">
                {t('businessInfo.businessName')}
              </label>
              <input
                id="business-name"
                data-testid="business-name-input"
                className={inputClass}
                value={profile.business_name ?? ''}
                onChange={(e) => setProfile({ business_name: e.target.value })}
              />
            </div>

            <div>
              <label className={labelClass} htmlFor="website-link">
                {t('businessInfo.websiteLink')}
              </label>
              <div dir="ltr" className="flex rounded-md border border-[#D0D5DD] overflow-hidden focus-within:border-[var(--omni-primary)]">
                <span
                  dir="ltr"
                  className="bg-slate-50 px-3 py-2 text-sm text-[var(--omni-text-secondary)] border-e border-[#D0D5DD] shrink-0"
                >
                  https://
                </span>
                <input
                  id="website-link"
                  data-testid="website-link-input"
                  dir="ltr"
                  className="w-full px-3 py-2 text-sm bg-white text-[var(--omni-text-primary)] focus:outline-none"
                  value={stripProtocolForInput(profile.website)}
                  onChange={(e) => setProfile({ website: e.target.value })}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelClass} htmlFor="business-timezone">
                  {t('businessInfo.timezone')}
                </label>
                <TimezoneSelect
                  id="business-timezone"
                  testId="business-timezone"
                  value={form.timezone}
                  onChange={(tz) => setForm({ ...form, timezone: tz })}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="workspace-id">
                  {t('businessInfo.workspaceId')}
                </label>
                <input
                  id="workspace-id"
                  data-testid="business-workspace-id"
                  dir="ltr"
                  className={inputClass}
                  value={String(form.workspace_id)}
                  disabled
                />
              </div>
            </div>

            <div className="border-t border-[var(--omni-border)] pt-4 space-y-3">
              <label className="flex items-center gap-2 text-sm font-medium text-[var(--omni-text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="hours-enabled-toggle"
                  checked={form.hours_enabled}
                  onChange={(e) => setForm({ ...form, hours_enabled: e.target.checked })}
                />
                {t('businessInfo.enableWorkAvailability')}
              </label>

              {form.hours_enabled && (
                <HoursEditor
                  value={form.work_availability}
                  errors={dayErrors}
                  onChange={(work_availability) => setForm({ ...form, work_availability })}
                />
              )}
            </div>

            {form.quiet_hours && (
              <QuietHoursFields value={form.quiet_hours} onChange={(quiet_hours) => setForm({ ...form, quiet_hours })} />
            )}
          </div>
        </OmniCard>

        <OmniCard>
          <div className="flex flex-col gap-5">
            <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('businessInfo.contactInfo')}
            </h2>

            <div>
              <label className={labelClass} htmlFor="contact-email">
                {t('businessInfo.email')}
              </label>
              <input
                id="contact-email"
                data-testid="contact-email"
                dir="ltr"
                className={inputClass}
                value={profile.contact_email ?? ''}
                disabled
              />
            </div>

            <div>
              <label className={labelClass} htmlFor="contact-phone">
                {t('businessInfo.phoneNumber')}
              </label>
              <div dir="ltr" className="flex gap-2">
                <input
                  aria-label={t('businessInfo.phoneCountry')}
                  data-testid="phone-country-input"
                  dir="ltr"
                  className="w-24 rounded-md border border-[#D0D5DD] px-3 py-2 text-sm bg-white text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]"
                  placeholder="+20"
                  value={profile.phone_country ?? ''}
                  onChange={(e) => setProfile({ phone_country: e.target.value })}
                />
                <input
                  id="contact-phone"
                  data-testid="phone-input"
                  dir="ltr"
                  className={inputClass}
                  value={profile.phone ?? ''}
                  onChange={(e) => setProfile({ phone: e.target.value })}
                />
              </div>
            </div>

            <div>
              <label className={labelClass} htmlFor="contact-country">
                {t('businessInfo.country')}
              </label>
              <select
                id="contact-country"
                data-testid="country-select"
                className={inputClass}
                value={profile.country ?? ''}
                onChange={(e) => setProfile({ country: e.target.value || null })}
              >
                <option value="">—</option>
                {profile.country &&
                  !countries.some((c) => c.englishName === profile.country || c.name === profile.country) && (
                    <option value={profile.country}>{profile.country}</option>
                  )}
                {countries.map((country) => (
                  <option key={country.code} value={country.englishName}>
                    {country.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={labelClass} htmlFor="address">
                {t('businessInfo.address')}
              </label>
              <textarea
                id="address"
                data-testid="address-input"
                className={inputClass}
                rows={3}
                value={profile.address ?? ''}
                onChange={(e) => setProfile({ address: e.target.value })}
              />
            </div>

            <div className="border-t border-[var(--omni-border)] pt-4 space-y-4">
              <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
                {t('businessInfo.socialMediaLinks')}
              </h3>
              {(
                [
                  ['instagram', 'instagram'],
                  ['facebook', 'facebook'],
                  ['x_twitter', 'xTwitter'],
                  ['whatsapp', 'whatsapp'],
                ] as const
              ).map(([field, key]) => (
                <div key={field}>
                  <label className={labelClass} htmlFor={`social-${field}`}>
                    {t(`businessInfo.${key}`)}
                  </label>
                  <input
                    id={`social-${field}`}
                    data-testid={`social-${field}`}
                    className={inputClass}
                    dir="ltr"
                    value={profile[field] ?? ''}
                    onChange={(e) => setProfile({ [field]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          </div>
        </OmniCard>
      </div>

      <div className="flex flex-wrap justify-end gap-3">
        <OmniButton
          variant="secondary"
          data-testid="discard-button"
          disabled={!dirty || saving}
          onClick={() => {
            if (dirty) setDiscardOpen(true);
          }}
        >
          {t('businessInfo.discard')}
        </OmniButton>
        <OmniButton
          data-testid="save-business-info-btn"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {t('businessInfo.saveChanges')}
        </OmniButton>
      </div>

      <Modal
        open={logoOpen}
        onClose={() => setLogoOpen(false)}
        ariaLabel={t('businessInfo.updateImage')}
        panelClassName="w-full max-w-md rounded-[12px] bg-white p-6 shadow-xl border border-[var(--omni-border)] space-y-4"
      >
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('businessInfo.updateImage')}
        </h2>
        <div className="text-sm font-medium text-[var(--omni-text-primary)]">
          {t('businessInfo.uploadFromDeviceUrl')}
        </div>
        <label className="flex flex-col items-center gap-2 rounded-md border border-dashed border-[#D0D5DD] p-6 cursor-pointer text-sm text-center hover:border-[var(--omni-primary)]">
          {logoUploading ? t('app.loading') : t('businessInfo.dragDrop')}
          <input
            type="file"
            accept="image/png,image/jpeg"
            data-testid="logo-file-input"
            className="sr-only"
            disabled={logoUploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleLogo(file);
            }}
          />
        </label>
        {logoError && (
          <div role="alert" data-testid="logo-modal-error" className="text-sm text-[var(--omni-danger)]">
            {logoError}
          </div>
        )}
        <div className="flex justify-end">
          <OmniButton variant="secondary" onClick={() => setLogoOpen(false)}>
            {t('app.cancel')}
          </OmniButton>
        </div>
      </Modal>

      <Modal
        open={discardOpen || blocker.state === 'blocked'}
        onClose={() => {
          setDiscardOpen(false);
          if (blocker.state === 'blocked') blocker.reset();
        }}
        ariaLabel={t('businessInfo.unsavedChanges')}
        panelClassName="w-full max-w-md rounded-[12px] bg-white p-6 shadow-xl border border-[var(--omni-border)] space-y-4"
      >
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('businessInfo.unsavedChanges')}
        </h2>
        <p className="text-sm text-[var(--omni-text-secondary)]">
          {t('businessInfo.unsavedText')}
        </p>
        <div className="flex justify-end gap-3">
          <OmniButton
            variant="secondary"
            data-testid="unsaved-stay-btn"
            onClick={() => {
              setDiscardOpen(false);
              if (blocker.state === 'blocked') blocker.reset();
            }}
          >
            {t('businessInfo.stay')}
          </OmniButton>
          <OmniButton
            variant="danger"
            data-testid="unsaved-leave-btn"
            onClick={() => {
              setDiscardOpen(false);
              if (blocker.state === 'blocked') {
                allowLeaveRef.current = true;
                blocker.proceed();
              } else {
                setForm(structuredClone(loaded));
                setDayErrors({});
                setSaveError(null);
              }
            }}
          >
            {t('businessInfo.leavePage')}
          </OmniButton>
        </div>
      </Modal>
    </div>
  );
}
