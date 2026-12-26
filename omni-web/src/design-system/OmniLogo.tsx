import clsx from 'clsx';

export interface OmniLogoProps {
  variant?: 'light' | 'dark';
  compact?: boolean;
  /** The name fades and keeps its place, for a space that is getting narrow and cuts it off. */
  nameHidden?: boolean;
  size?: 'md' | 'lg';
  productName?: string;
}

export function OmniLogo({
  variant = 'light',
  compact = false,
  nameHidden = false,
  size = 'md',
  productName = 'fonex',
}: OmniLogoProps) {
  const eyes = variant === 'light' ? 'var(--omni-brand)' : 'var(--omni-primary)';
  return (
    <div className="inline-flex items-center gap-2.5 select-none" aria-label={productName}>
      <svg
        className={clsx('shrink-0', size === 'lg' ? 'h-9 w-9' : 'h-8 w-8')}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect
          x="1"
          y="1"
          width="34"
          height="34"
          rx="9"
          fill={variant === 'light' ? 'color-mix(in srgb, var(--color-white) 16%, transparent)' : 'var(--omni-primary)'}
        />
        <path
          d="M10.5 13C10.5 11.6193 11.6193 10.5 13 10.5H23C24.3807 10.5 25.5 11.6193 25.5 13V20.5C25.5 21.8807 24.3807 23 23 23H16.8L12 27.2V23H13C11.6193 23 10.5 21.8807 10.5 20.5V13Z"
          fill="var(--color-white)"
        />
        <path d="M14.6 16.8H21.4" stroke="var(--omni-accent)" strokeWidth="1.6" />
        <circle cx="14.2" cy="16.8" r="1.8" fill={eyes} />
        <circle cx="21.8" cy="16.8" r="1.8" fill={eyes} />
      </svg>
      {!compact && (
        <span
          dir="ltr"
          className={clsx(
            'font-bold tracking-tight leading-none transition-opacity duration-150 motion-reduce:transition-none',
            nameHidden && 'opacity-0',
            size === 'lg' ? 'text-[31px]' : 'text-[24px]',
            variant === 'light' ? 'text-white' : 'text-[var(--omni-primary-dark)]'
          )}
        >
          {productName}
          <span className="text-[var(--omni-accent)]">.</span>
        </span>
      )}
    </div>
  );
}
