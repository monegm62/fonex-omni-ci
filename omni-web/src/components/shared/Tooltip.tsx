import { useId, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import clsx from 'clsx';

export interface TooltipProps {
  content: ReactNode;
  children?: ReactNode;
  testId?: string;
  tooltipTestId?: string;
  ariaLabel?: string;
  className?: string;
  triggerClassName?: string;
  panelClassName?: string;
}

export function Tooltip({
  content,
  children,
  testId,
  tooltipTestId,
  ariaLabel,
  className,
  triggerClassName,
  panelClassName,
}: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const tooltipId = useId();
  const labelText = ariaLabel ?? (typeof content === 'string' ? content : undefined);

  return (
    <span
      className={clsx('relative inline-flex items-center', className)}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
      onClick={(e) => {
        if (children) {
          setVisible((prev) => !prev);
        } else {
          e.stopPropagation();
        }
      }}
    >
      {children ?? (
        <button
          type="button"
          data-testid={testId}
          aria-describedby={visible ? tooltipId : undefined}
          aria-label={labelText}
          title={labelText}
          onClick={(e) => {
            e.stopPropagation();
            setVisible(true);
          }}
          className={clsx(
            'inline-flex items-center justify-center text-[var(--omni-text-muted)] hover:text-[var(--omni-primary)] cursor-help focus:outline-none',
            triggerClassName
          )}
        >
          <Info className="h-3.5 w-3.5" />
        </button>
      )}
      {visible && (
        <span
          id={tooltipId}
          data-testid={tooltipTestId}
          role="tooltip"
          className={clsx(
            panelClassName ??
              'pointer-events-none absolute bottom-[calc(100%+6px)] start-1/2 -translate-x-1/2 rtl:translate-x-1/2 z-50 w-56 rounded-md bg-slate-900 px-2.5 py-1.5 text-[11px] font-normal leading-snug text-white shadow-lg'
          )}
        >
          {content}
        </span>
      )}
    </span>
  );
}
