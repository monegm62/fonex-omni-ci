import { useId } from 'react';
import clsx from 'clsx';
import { InfoTip } from './InfoTip';

export interface SwitchFieldProps {
  label: string;
  /** Id of more text for the accessible name, e.g. the row a table switch belongs to. */
  alsoLabelledBy?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  info?: string;
  /** On the switch; the row gets `${testId}-row` and the (i) `${testId}-info`. */
  testId?: string;
  /** Held in its state (e.g. Terminal while HITL is on, or a role that may only read it). */
  disabled?: boolean;
  /** Read with the switch (why it is held), from a hidden element. */
  description?: string;
  /** `inline`: switch, then label. `row`: settings row, label and (i) at the start, switch at the end. */
  layout?: 'inline' | 'row';
}

/** A labelled on/off switch; the whole row is at least 44px tall. */
export function SwitchField({
  label,
  alsoLabelledBy,
  checked,
  onChange,
  info,
  testId,
  disabled = false,
  description,
  layout = 'inline',
}: SwitchFieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = `${id}-description`;
  const isRow = layout === 'row';

  const control = (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={alsoLabelledBy ? `${labelId} ${alsoLabelledBy}` : labelId}
      aria-describedby={description ? descriptionId : undefined}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--omni-primary)]',
        checked ? 'bg-[var(--omni-primary)]' : 'bg-[#94A3B8]'
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          'inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none',
          checked ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'
        )}
      />
    </button>
  );

  const labelEl = (
    <label
      id={labelId}
      htmlFor={id}
      className={clsx(
        'text-sm text-[var(--omni-text-primary)]',
        isRow && 'font-medium',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer'
      )}
    >
      {label}
    </label>
  );
  const infoEl = info ? <InfoTip text={info} testId={testId ? `${testId}-info` : undefined} /> : null;
  const descriptionEl = description ? (
    <span id={descriptionId} className="sr-only">
      {description}
    </span>
  ) : null;

  if (isRow) {
    return (
      <div data-testid={testId ? `${testId}-row` : undefined} className="flex min-h-11 items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-1.5">
          {labelEl}
          {infoEl}
        </div>
        {control}
        {descriptionEl}
      </div>
    );
  }

  return (
    <div data-testid={testId ? `${testId}-row` : undefined} className="flex min-h-11 items-center gap-3">
      {control}
      {labelEl}
      {infoEl}
      {descriptionEl}
    </div>
  );
}
