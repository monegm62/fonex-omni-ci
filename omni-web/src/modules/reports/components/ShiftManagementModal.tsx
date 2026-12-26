import { useEffect, useId, useState, type FormEvent } from 'react';
import { Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { TimezoneSelect } from '@/design-system/TimezoneSelect';
import { useAuthStore } from '@/stores/auth.store';
import { useReportsStore } from '@/stores/reports.store';
import { ReportFilterPill } from './ReportFilterPill';
import { dateErrorKey, dateRangeError, isValidIsoDate } from './reportDates';
import { toDateField } from '@/lib/dates';

export interface ShiftManagementModalProps {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}

const EMPTY_AGENTS: Array<{ id: number; name: string; email: string }> = [];

export function ShiftManagementModal({ open, onClose, onChanged }: ShiftManagementModalProps) {
  const { t } = useTranslation();
  const shifts = useReportsStore((s) => s.shifts);
  const schedules = useReportsStore((s) => s.schedules);
  const agents = useReportsStore((s) => s.options?.agents ?? EMPTY_AGENTS);

  const [tab, setTab] = useState<'shifts' | 'schedules'>('shifts');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const workspaceTz = useAuthStore((s) => s.activeWorkspace?.timezone) || 'Africa/Cairo';
  const [timezone, setTimezone] = useState(workspaceTz);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('17:00');
  const [breakAllowance, setBreakAllowance] = useState(60);

  const [shiftId, setShiftId] = useState('');
  const [userId, setUserId] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(() => toDateField(Date.now()).slice(0, 10));
  const [effectiveTo, setEffectiveTo] = useState('');
  const fromInputId = useId();
  const toInputId = useId();
  const scheduleErrorId = useId();
  // R8 F8: both dates must be real and From <= To before a schedule is assigned.
  const scheduleDateError =
    effectiveFrom.trim() !== '' && !isValidIsoDate(effectiveFrom.trim())
      ? ('invalidDate' as const)
      : dateRangeError(effectiveFrom, effectiveTo);

  useEffect(() => {
    if (!open) return;
    void useReportsStore.getState().fetchShiftsAndSchedules();
  }, [open]);

  async function handleCreateShift(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await useAuthStore.getState().api.createReportShift({
        name: name.trim(),
        timezone: timezone.trim() || workspaceTz,
        start_time: startTime,
        end_time: endTime,
        break_allowance_min: Number(breakAllowance) || 0,
        days_of_week: [0, 1, 2, 3, 4],
      });
      setName('');
      await useReportsStore.getState().fetchShiftsAndSchedules();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteShift(id: number): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await useAuthStore.getState().api.deleteReportShift(id);
      await useReportsStore.getState().fetchShiftsAndSchedules();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.deleteFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignSchedule(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!shiftId || !userId || !effectiveFrom.trim() || scheduleDateError) return;
    setBusy(true);
    setError(null);
    try {
      await useAuthStore.getState().api.createShiftSchedule({
        shift_id: Number(shiftId),
        user_id: Number(userId),
        effective_from: effectiveFrom.trim(),
        effective_to: effectiveTo.trim() || null,
      });
      await useReportsStore.getState().fetchShiftsAndSchedules();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSchedule(id: number): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await useAuthStore.getState().api.deleteShiftSchedule(id);
      await useReportsStore.getState().fetchShiftsAndSchedules();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.deleteFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      testId="shift-management-modal"
      ariaLabel={t('reports.shifts.modalTitle')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[#E5E7EB] overflow-hidden"
    >
      <div className="px-6 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
        <h3 className="text-base font-semibold text-[var(--omni-primary)]">
          {t('reports.shifts.modalTitle')}
        </h3>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="px-6 pt-3 border-b border-[#E5E7EB] flex gap-4 text-xs font-semibold">
        <button
          type="button"
          data-testid="shift-modal-tab-shifts"
          onClick={() => setTab('shifts')}
          className={`pb-2.5 border-b-2 cursor-pointer ${
            tab === 'shifts'
              ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
              : 'border-transparent text-[#6B7280]'
          }`}
        >
          {t('reports.shifts.shiftsTab')} ({shifts.length})
        </button>
        <button
          type="button"
          data-testid="shift-modal-tab-schedules"
          onClick={() => setTab('schedules')}
          className={`pb-2.5 border-b-2 cursor-pointer ${
            tab === 'schedules'
              ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
              : 'border-transparent text-[#6B7280]'
          }`}
        >
          {t('reports.shifts.schedulesTab')} ({schedules.length})
        </button>
      </div>

      <div className="p-6 overflow-y-auto space-y-5">
        {error && (
          <div data-testid="shift-modal-error" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        {tab === 'shifts' ? (
          <>
            <form onSubmit={(e) => void handleCreateShift(e)} className="grid grid-cols-1 sm:grid-cols-6 gap-3 items-end">
              <div className="sm:col-span-2">
                <label htmlFor="shift-management-name" className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.name')}</label>
                <input id="shift-management-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="shift-name-input"
                  required
                  className="w-full h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              <div>
                <label htmlFor="shift-management-timezone" className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.timezone')}</label>
                <TimezoneSelect id="shift-management-timezone"
                  value={timezone}
                  onChange={setTimezone}
                  testId="shift-tz-input"
                />
              </div>
              <div>
                <label htmlFor="shift-management-start-time" className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.startTime')}</label>
                <input id="shift-management-start-time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  type="time"
                  data-testid="shift-start-input"
                  className="w-full h-9 px-2 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              <div>
                <label htmlFor="shift-management-end-time" className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.endTime')}</label>
                <input id="shift-management-end-time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  type="time"
                  data-testid="shift-end-input"
                  className="w-full h-9 px-2 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              <div>
                <label htmlFor="shift-management-break-allowance" className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.breakAllowance')}</label>
                <input id="shift-management-break-allowance"
                  value={breakAllowance}
                  onChange={(e) => setBreakAllowance(Number(e.target.value))}
                  type="number"
                  min={0}
                  max={720}
                  className="w-full h-9 px-2 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              <div className="sm:col-span-6">
                <button
                  type="submit"
                  disabled={busy}
                  data-testid="btn-create-shift"
                  className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {t('reports.shifts.createShift')}
                </button>
              </div>
            </form>

            <div className="divide-y divide-[#E5E7EB] border border-[#E5E7EB] rounded-lg">
              {shifts.map((s) => (
                <div key={s.id} className="px-4 py-3 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-[#1A1D24]">{s.name}</span>
                    {s.overnight && (
                      <span className="ms-2 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-medium">
                        {t('reports.shifts.overnightBadge')}
                      </span>
                    )}
                    <div className="text-[#6B7280] mt-0.5">
                      {s.start_time} &ndash; {s.end_time} ({s.timezone}) &middot; {s.break_allowance_min}m
                    </div>
                  </div>
                  <button
                    aria-label={`${t('common.delete')} ${s.name}`}
                    type="button"
                    onClick={() => void handleDeleteShift(s.id)}
                    className="text-red-600 hover:bg-red-50 p-1.5 rounded cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {shifts.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-[#6B7280]">{t('reports.noData')}</div>
              )}
            </div>
          </>
        ) : (
          <>
            <form onSubmit={(e) => void handleAssignSchedule(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <span className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.agent')}</span>
                <ReportFilterPill
                  label={t('reports.shifts.agent')}
                  icon="text"
                  testId="schedule-agent-select"
                  valueLabel={agents.map((a) => ({ value: String(a.id), label: a.name })).find((opt) => opt.value === userId)?.label ?? null}
                  onClear={() => setUserId('')}
                >
                  {(close) => (
                    <div className="max-h-56 space-y-0.5 overflow-y-auto">
                      {agents.map((a) => ({ value: String(a.id), label: a.name })).map((opt) => (
                        <label
                          key={opt.value}
                          className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[13px] text-[#374151] hover:bg-[#F3F4F6]"
                        >
                          <input
                            type="checkbox"
                            data-testid={`schedule-agent-select-option-${opt.value}`}
                            checked={userId === opt.value}
                            onChange={() => {
                              setUserId(opt.value);
                              close();
                            }}
                            className="h-4 w-4 accent-[var(--omni-primary)]"
                          />
                          <span className="truncate">{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </ReportFilterPill>
              </div>
              <div>
                <span className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.shift')}</span>
                <ReportFilterPill
                  label={t('reports.shifts.shift')}
                  icon="text"
                  testId="schedule-shift-select"
                  valueLabel={shifts.map((sh) => ({ value: String(sh.id), label: sh.name })).find((opt) => opt.value === shiftId)?.label ?? null}
                  onClear={() => setShiftId('')}
                >
                  {(close) => (
                    <div className="max-h-56 space-y-0.5 overflow-y-auto">
                      {shifts.map((sh) => ({ value: String(sh.id), label: sh.name })).map((opt) => (
                        <label
                          key={opt.value}
                          className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[13px] text-[#374151] hover:bg-[#F3F4F6]"
                        >
                          <input
                            type="checkbox"
                            data-testid={`schedule-shift-select-option-${opt.value}`}
                            checked={shiftId === opt.value}
                            onChange={() => {
                              setShiftId(opt.value);
                              close();
                            }}
                            className="h-4 w-4 accent-[var(--omni-primary)]"
                          />
                          <span className="truncate">{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </ReportFilterPill>
              </div>
              <div>
                <label htmlFor={fromInputId} className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.effectiveFrom')}</label>
                <input
                  id={fromInputId}
                  data-testid="schedule-effective-from"
                  aria-invalid={scheduleDateError != null}
                  aria-describedby={scheduleDateError ? scheduleErrorId : undefined}
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                  type="text"
                  inputMode="numeric"
                  placeholder="YYYY-MM-DD"
                  required
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              <div>
                <label htmlFor={toInputId} className="block text-[11px] font-medium text-[#4B5563] mb-1">{t('reports.shifts.effectiveTo')}</label>
                <input
                  id={toInputId}
                  data-testid="schedule-effective-to"
                  aria-invalid={scheduleDateError != null}
                  aria-describedby={scheduleDateError ? scheduleErrorId : undefined}
                  value={effectiveTo}
                  onChange={(e) => setEffectiveTo(e.target.value)}
                  type="text"
                  inputMode="numeric"
                  placeholder="YYYY-MM-DD"
                  className="w-full h-9 px-2.5 rounded-lg border border-[#D1D5DB] text-xs"
                />
              </div>
              {scheduleDateError && (
                <p
                  id={scheduleErrorId}
                  role="alert"
                  data-testid="schedule-date-error"
                  className="sm:col-span-4 text-[12px] font-medium text-[#B91C1C]"
                >
                  {t(dateErrorKey(scheduleDateError))}
                </p>
              )}
              <div className="sm:col-span-4">
                <button
                  type="submit"
                  disabled={busy || scheduleDateError != null}
                  data-testid="btn-assign-schedule"
                  className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {t('reports.shifts.assignSchedule')}
                </button>
              </div>
            </form>

            <div className="divide-y divide-[#E5E7EB] border border-[#E5E7EB] rounded-lg">
              {schedules.map((sc) => (
                <div key={sc.id} className="px-4 py-3 flex items-center justify-between text-xs">
                  <div>
                    <span className="font-semibold text-[#1A1D24]">{sc.user_name}</span>
                    <span className="mx-2 text-[#6B7280]">&rarr;</span>
                    <span className="font-medium text-[var(--omni-primary)]">{sc.shift_name}</span>
                    <div className="text-[#6B7280] mt-0.5">
                      {sc.effective_from} &ndash; {sc.effective_to || '∞'}
                    </div>
                  </div>
                  <button
                    aria-label={`${t('common.delete')} ${sc.user_name}`}
                    type="button"
                    onClick={() => void handleDeleteSchedule(sc.id)}
                    className="text-red-600 hover:bg-red-50 p-1.5 rounded cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              {schedules.length === 0 && (
                <div className="px-4 py-6 text-center text-xs text-[#6B7280]">{t('reports.noData')}</div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
