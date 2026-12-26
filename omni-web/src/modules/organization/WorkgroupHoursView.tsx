import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { resolveWorkspaceTimezone } from '@/design-system/companyZone';
import {
  ApiError,
  type WeekDay,
  type WorkAvailability,
  type WorkgroupHoursResponse,
} from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { Modal } from '@/components/shared/Modal';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { HoursEditor } from './HoursEditor';
import { normalizeAvailability, validateAvailability, type DayError } from './hours';

interface WorkgroupHoursForm {
  workgroup_id: number;
  timezone: string;
  source: WorkgroupHoursResponse['source'];
  use_workspace_hours: boolean;
  work_availability: WorkAvailability;
}

function toForm(res: WorkgroupHoursResponse): WorkgroupHoursForm {
  return {
    workgroup_id: res.workgroup_id,
    timezone: resolveWorkspaceTimezone(res.timezone),
    source: res.source,
    use_workspace_hours: res.work_availability === null,
    work_availability: normalizeAvailability(res.work_availability ?? res.effective_hours),
  };
}

export function WorkgroupHoursView() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const pushToast = useUiStore((s) => s.pushToast);

  const [loaded, setLoaded] = useState<WorkgroupHoursForm | null>(null);
  const [form, setForm] = useState<WorkgroupHoursForm | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dayErrors, setDayErrors] = useState<Partial<Record<WeekDay, DayError>>>({});
  const [saving, setSaving] = useState(false);
  const allowLeaveRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setForbidden(false);
    setError(null);
    useAuthStore
      .getState()
      .api.getWorkgroupHours(id)
      .then((res) => {
        if (cancelled) return;
        const next = toForm(res);
        setLoaded(next);
        setForm(structuredClone(next));
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 403) {
          setForbidden(true);
        } else {
          setError(t('businessInfo.loadFailed'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  const dirty = useMemo(
    () => Boolean(loaded && form && JSON.stringify(loaded) !== JSON.stringify(form)),
    [loaded, form]
  );

  const blocker = useBlocker(() => dirty && !allowLeaveRef.current);

  if (forbidden) {
    return (
      <div className="space-y-5" data-testid="workgroup-hours-forbidden">
        <OmniBreadcrumbCard
          items={[
            { label: t('workgroups.title'), to: '/supervisor/workgroups' },
            { label: t('businessInfo.workgroupHours') },
          ]}
        />
        <OmniCard>
          <p className="text-sm text-[var(--omni-danger)] mb-3" role="alert">
            {t('businessInfo.workgroupHoursForbidden')}
          </p>
          <Link
            to="/supervisor/workgroups"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--omni-primary)] hover:underline"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            {t('workgroups.title')}
          </Link>
        </OmniCard>
      </div>
    );
  }

  if (error && !form) {
    return (
      <div className="space-y-5" data-testid="workgroup-hours-error">
        <OmniBreadcrumbCard
          items={[
            { label: t('workgroups.title'), to: '/supervisor/workgroups' },
            { label: t('businessInfo.workgroupHours') },
          ]}
        />
        <OmniCard>
          <div role="alert" className="text-sm text-[var(--omni-danger)]">
            {error}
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

  async function handleSave() {
    if (!form) return;
    setError(null);
    if (!form.use_workspace_hours) {
      const errors = validateAvailability(form.work_availability);
      setDayErrors(errors);
      if (Object.keys(errors).length > 0) {
        setError(t('businessInfo.closeAfterOpen'));
        return;
      }
    } else {
      setDayErrors({});
    }

    setSaving(true);
    try {
      const updated = await useAuthStore.getState().api.updateWorkgroupHours(id, {
        work_availability: form.use_workspace_hours ? null : form.work_availability,
      });
      const next = toForm(updated);
      setLoaded(next);
      setForm(structuredClone(next));
      pushToast({ type: 'success', title: t('businessInfo.saved') });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setForbidden(true);
      } else if (err instanceof ApiError && err.message) {
        setError(err.message);
      } else {
        setError(t('businessInfo.saveFailed'));
      }
    } finally {
      setSaving(false);
    }
  }

  const sourceLabelKey =
    form.source === 'workgroup'
      ? 'businessInfo.sourceWorkgroup'
      : form.source === 'workspace'
        ? 'businessInfo.sourceWorkspace'
        : 'businessInfo.sourceAlwaysOpen';

  return (
    <div className="space-y-5" data-testid="workgroup-hours-view">
      <OmniBreadcrumbCard
        items={[
          { label: t('workgroups.title'), to: '/supervisor/workgroups' },
          { label: t('businessInfo.workgroupHours') },
        ]}
      />

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-[var(--omni-danger)]">
          {error}
        </div>
      )}

      <OmniCard>
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('businessInfo.workgroupHours')}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-[var(--omni-text-secondary)]">{form.timezone}</span>
              <span data-testid="workgroup-hours-source">
                <OmniBadge tone={form.source === 'workgroup' ? 'info' : 'neutral'}>
                  {t(sourceLabelKey)}
                </OmniBadge>
              </span>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              data-testid="use-workspace-hours-toggle"
              checked={form.use_workspace_hours}
              onChange={(e) => setForm({ ...form, use_workspace_hours: e.target.checked })}
            />
            {t('businessInfo.useWorkspaceHours')}
          </label>

          {!form.use_workspace_hours && (
            <HoursEditor
              key={form.workgroup_id}
              value={form.work_availability}
              errors={dayErrors}
              onChange={(work_availability) => setForm({ ...form, work_availability })}
            />
          )}

          <div className="flex justify-end gap-3">
            <OmniButton
              data-testid="save-workgroup-hours-btn"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {t('businessInfo.saveChanges')}
            </OmniButton>
          </div>
        </div>
      </OmniCard>

      <Modal
        open={blocker.state === 'blocked'}
        onClose={() => {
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
            onClick={() => {
              if (blocker.state === 'blocked') blocker.reset();
            }}
          >
            {t('businessInfo.stay')}
          </OmniButton>
          <OmniButton
            variant="danger"
            onClick={() => {
              if (blocker.state === 'blocked') {
                allowLeaveRef.current = true;
                blocker.proceed();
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
