import type { ReactNode } from 'react';
import clsx from 'clsx';

export interface OmniBadgeProps {
  tone?: 'teal' | 'success' | 'info' | 'warning' | 'danger' | 'neutral';
  className?: string;
  children?: ReactNode;
}

export function OmniBadge({ tone = 'teal', className, children }: OmniBadgeProps) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-xs font-medium',
        {
          'bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)]': tone === 'teal',
          'bg-[var(--omni-badge-success-bg)] text-[var(--omni-success)]': tone === 'success',
          'bg-[var(--omni-badge-info-bg)] text-[#026AA2]': tone === 'info',
          'bg-[var(--omni-badge-warn-bg)] text-[#B54708]': tone === 'warning',
          'bg-[var(--omni-badge-danger-bg)] text-[var(--omni-danger-dark)]': tone === 'danger',
          'bg-gray-100 text-[var(--omni-text-secondary)]': tone === 'neutral',
        },
        className
      )}
    >
      {children}
    </span>
  );
}
