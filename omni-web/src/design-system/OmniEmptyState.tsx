import type { ReactNode } from 'react';

export interface OmniEmptyStateProps {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}

export function OmniEmptyState({ title, subtitle, action }: OmniEmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-12 px-6 text-center">
      <svg
        className="h-20 w-20 mb-4 text-[var(--omni-primary)] opacity-80"
        viewBox="0 0 80 80"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect x="12" y="18" width="56" height="44" rx="10" fill="#E0F2F5" />
        <rect
          x="20"
          y="26"
          width="40"
          height="28"
          rx="6"
          fill="#FFFFFF"
          stroke="#0C646E"
          strokeWidth="2"
        />
        <path d="M28 36H52" stroke="#1AB296" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M28 43H44" stroke="#98A2B3" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <h3 className="text-base font-semibold text-[var(--omni-text-primary)] mb-1">{title}</h3>
      {subtitle && (
        <p className="text-sm text-[var(--omni-text-secondary)] max-w-md mb-5">{subtitle}</p>
      )}
      {action}
    </div>
  );
}
