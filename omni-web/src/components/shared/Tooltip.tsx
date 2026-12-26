import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

const EDGE = 8;

/** The part of the screen where the box can be seen: what cuts it off is the first parent that hides or scrolls. */
function visibleSides(from: HTMLElement): { left: number; right: number } {
  let left = 0;
  let right = document.documentElement.clientWidth || window.innerWidth;
  for (let parent = from.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowX;
    if (overflow && overflow !== 'visible') {
      const rect = parent.getBoundingClientRect();
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
      break;
    }
  }
  return { left: left + EDGE, right: right - EDGE };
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
  const panelRef = useRef<HTMLSpanElement>(null);

  // A box that would be cut off is moved back inside, on either side.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!visible || !panel) return;
    panel.style.transform = '';
    const rect = panel.getBoundingClientRect();
    const { left, right } = visibleSides(panel);
    const move = rect.left < left ? left - rect.left : Math.min(0, right - rect.right);
    if (move !== 0) panel.style.transform = `translateX(${Math.round(move)}px)`;
  }, [visible, content]);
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
          ref={panelRef}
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
