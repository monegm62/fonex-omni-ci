import { useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { WeekDay, WorkAvailability, WorkWindow } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { WEEK_DAYS, isNightShift, type DayError } from './hours';

const inputClass =
  'rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-sm bg-white text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)]';

function WindowInputs({
  windowValue,
  dayPrefix,
  onChange,
}: {
  windowValue: WorkWindow;
  dayPrefix: string;
  onChange: (next: WorkWindow) => void;
}) {
  const { t } = useTranslation();
  const night = isNightShift(windowValue);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-sm text-[var(--omni-text-secondary)]">
        <span>{t('businessInfo.openTime')}</span>
        <input
          type="time"
          dir="ltr"
          data-testid={`open-time-${dayPrefix}`}
          aria-label={t('businessInfo.openTime')}
          className={inputClass}
          value={windowValue.open}
          onChange={(e) => onChange({ ...windowValue, open: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-1.5 text-sm text-[var(--omni-text-secondary)]">
        <span>{t('businessInfo.closeTime')}</span>
        <input
          type="time"
          dir="ltr"
          data-testid={`close-time-${dayPrefix}`}
          aria-label={t('businessInfo.closeTime')}
          className={inputClass}
          value={windowValue.close}
          onChange={(e) => onChange({ ...windowValue, close: e.target.value })}
        />
      </label>
      {night && (
        <span data-testid={`next-day-badge-${dayPrefix}`}>
          <OmniBadge tone="info">{t('businessInfo.nextDay')}</OmniBadge>
        </span>
      )}
    </div>
  );
}

export function HoursEditor({
  value,
  errors,
  onChange,
  showInfoTip = true,
}: {
  value: WorkAvailability;
  errors: Partial<Record<WeekDay, DayError>>;
  onChange: (next: WorkAvailability) => void;
  showInfoTip?: boolean;
}) {
  const { t } = useTranslation();
  const [sameWindow, setSameWindow] = useState<WorkWindow>(() => {
    const first = WEEK_DAYS.map((day) => value.days[day]).find((w): w is WorkWindow => Boolean(w));
    return first ? { ...first } : { open: '09:00', close: '17:00' };
  });

  const activeDays = WEEK_DAYS.filter((day) => Boolean(value.days[day]));

  function emitSame(days: WeekDay[], win: WorkWindow) {
    const nextDays = Object.fromEntries(
      WEEK_DAYS.map((day) => [day, days.includes(day) ? { ...win } : null])
    ) as Record<WeekDay, WorkWindow | null>;
    onChange({ mode: 'same', days: nextDays });
  }

  function setMode(mode: 'same' | 'different') {
    if (mode === 'same') {
      emitSame(activeDays.length > 0 ? activeDays : ['sun', 'mon', 'tue', 'wed', 'thu'], sameWindow);
    } else {
      onChange({ mode: 'different', days: { ...value.days } });
    }
  }

  function toggleSameDay(day: WeekDay) {
    const next = activeDays.includes(day)
      ? activeDays.filter((d) => d !== day)
      : [...activeDays, day];
    emitSame(next, sameWindow);
  }

  function toggleDifferentDay(day: WeekDay) {
    const current = value.days[day];
    onChange({
      mode: 'different',
      days: {
        ...value.days,
        [day]: current ? null : { ...sameWindow },
      },
    });
  }

  const sameErrorDay = activeDays.find((day) => errors[day]);

  return (
    <div className="flex flex-col gap-4" data-testid="hours-editor">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold text-[var(--omni-text-primary)]">
          {t('businessInfo.workAvailability')}
        </h3>
        {showInfoTip && (
          <InfoTip
            text={t('businessInfo.workAvailabilityInfo')}
            testId="work-availability-info"
          />
        )}
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-[var(--omni-text-primary)] mb-1">
          {t('businessInfo.businessTiming')}
        </legend>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="radio"
            name="availability-mode"
            data-testid="mode-same"
            checked={value.mode === 'same'}
            onChange={() => setMode('same')}
          />
          {t('businessInfo.sameHours')}
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="radio"
            name="availability-mode"
            data-testid="mode-different"
            checked={value.mode === 'different'}
            onChange={() => setMode('different')}
          />
          {t('businessInfo.differentHours')}
        </label>
      </fieldset>

      {value.mode === 'same' ? (
        <div className="flex flex-col gap-3">
          <div>
            <div className="text-sm font-medium mb-2 text-[var(--omni-text-primary)]">
              {t('businessInfo.workingDays')}
            </div>
            <div className="flex flex-wrap gap-2">
              {WEEK_DAYS.map((day) => {
                const active = activeDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    data-testid={`day-chip-${day}`}
                    aria-pressed={active}
                    onClick={() => toggleSameDay(day)}
                    className={clsx(
                      'px-3 py-1.5 rounded-full text-xs font-medium border cursor-pointer transition-colors',
                      active
                        ? 'bg-[var(--omni-primary)] text-white border-[var(--omni-primary)]'
                        : 'bg-white text-[var(--omni-text-secondary)] border-[#D0D5DD] hover:border-[var(--omni-primary)]'
                    )}
                  >
                    {t(`businessInfo.days.${day}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <WindowInputs
            windowValue={sameWindow}
            dayPrefix="same"
            onChange={(next) => {
              setSameWindow(next);
              emitSame(activeDays, next);
            }}
          />

          {sameErrorDay && (
            <div role="alert" className="text-sm text-[var(--omni-danger)]">
              {t('businessInfo.closeAfterOpen')}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {WEEK_DAYS.map((day) => {
            const win = value.days[day];
            const err = errors[day];
            return (
              <div
                key={day}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--omni-border)] p-3"
              >
                <label className="flex items-center gap-2 text-sm font-medium min-w-[72px] cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid={`day-toggle-${day}`}
                    checked={Boolean(win)}
                    onChange={() => toggleDifferentDay(day)}
                  />
                  {t(`businessInfo.days.${day}`)}
                </label>

                {win ? (
                  <div className="flex flex-col gap-1">
                    <WindowInputs
                      windowValue={win}
                      dayPrefix={day}
                      onChange={(next) =>
                        onChange({
                          mode: 'different',
                          days: { ...value.days, [day]: next },
                        })
                      }
                    />
                    {err && (
                      <div role="alert" className="text-xs text-[var(--omni-danger)]">
                        {t('businessInfo.closeAfterOpen')}
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="text-xs text-[var(--omni-text-muted)]">
                    {t('businessInfo.closed')}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
