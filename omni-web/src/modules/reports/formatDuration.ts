export function formatDurationSec(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '-';
  const total = Math.round(seconds);
  if (total < 3600) {
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  return `${hours}h ${mins}m`;
}

/**
 * KPI duration scalar: a missing metric stays null so the card shows the
 * empty state instead of a made-up "00:00" (work order R8 F11).
 */
export function durationScalar(seconds: number | null | undefined): string | null {
  return seconds == null || !Number.isFinite(seconds) || seconds < 0
    ? null
    : formatDurationSec(seconds);
}
