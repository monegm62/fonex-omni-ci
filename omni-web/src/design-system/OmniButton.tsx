import type { ButtonHTMLAttributes, ReactNode } from 'react';
import clsx from 'clsx';

export interface OmniButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  children?: ReactNode;
}

export function OmniButton({
  variant = 'primary',
  type = 'button',
  disabled = false,
  className,
  children,
  ...rest
}: OmniButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={clsx(
        'omni-btn inline-flex items-center justify-center gap-2 px-4 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed',
        {
          'bg-[var(--omni-primary)] text-white hover:bg-[var(--omni-primary-dark)] border border-transparent':
            variant === 'primary',
          'bg-white text-[var(--omni-primary)] border border-[#D0D5DD] hover:bg-[#F9FAFB]':
            variant === 'secondary',
          'bg-transparent text-[var(--omni-text-primary)] border border-transparent hover:bg-gray-100 shadow-none':
            variant === 'ghost',
          'bg-[var(--omni-danger)] text-white hover:bg-[var(--omni-danger-dark)] border border-transparent':
            variant === 'danger',
        },
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
