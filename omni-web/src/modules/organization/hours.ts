import type { WeekDay, WorkAvailability, WorkWindow } from '@/app/api';

export const WEEK_DAYS: WeekDay[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export type DayError = 'zero' | 'invalid';

const TIME_RE = /^(?:([01]\d|2[0-3]):([0-5]\d)|24:00)$/;

export function toMinutes(time: string): number | null {
  const match = TIME_RE.exec(time.trim());
  if (!match) return null;
  if (time.trim() === '24:00') return 24 * 60;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** True when close time is earlier than open time (overnight / night shift crossing midnight). */
export function isNightShift(window: WorkWindow | null | undefined): boolean {
  if (!window) return false;
  const open = toMinutes(window.open);
  const close = toMinutes(window.close);
  if (open === null || close === null) return false;
  return close < open;
}

/**
 * Matches Omni::WorkingHours.validate_and_normalize! on omni-core:
 * - close < open is a valid overnight shift (crosses midnight into the next day).
 * - close == open is invalid ("Close time should be greater than open time").
 * - open == 24:00 or malformed HH:MM is invalid.
 */
export function validateAvailability(
  availability: WorkAvailability
): Partial<Record<WeekDay, DayError>> {
  const errors: Partial<Record<WeekDay, DayError>> = {};
  for (const day of WEEK_DAYS) {
    const win = availability.days[day];
    if (!win) continue;
    const open = toMinutes(win.open);
    const close = toMinutes(win.close);
    if (open === null || close === null || win.open.trim() === '24:00') {
      errors[day] = 'invalid';
      continue;
    }
    if (close === open) {
      errors[day] = 'zero';
    }
  }
  return errors;
}

export function defaultAvailability(): WorkAvailability {
  const win: WorkWindow = { open: '09:00', close: '17:00' };
  return {
    mode: 'same',
    days: {
      sun: { ...win },
      mon: { ...win },
      tue: { ...win },
      wed: { ...win },
      thu: { ...win },
      fri: null,
      sat: null,
    },
  };
}

export function normalizeAvailability(raw: WorkAvailability | null | undefined): WorkAvailability {
  if (!raw || !raw.days) return defaultAvailability();
  const days = Object.fromEntries(
    WEEK_DAYS.map((day) => {
      const win = raw.days[day];
      return [day, win ? { open: win.open, close: win.close } : null];
    })
  ) as Record<WeekDay, WorkWindow | null>;
  return {
    mode: raw.mode === 'different' ? 'different' : 'same',
    days,
  };
}
