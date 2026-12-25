import clsx from 'clsx';

export interface PillTabItem {
  id: string;
  label: string;
}

export interface OmniPillTabsProps {
  tabs: PillTabItem[];
  value: string;
  onChange: (value: string) => void;
  /** Teal underline instead of filled pills (the reference's MCPs tabs). */
  underline?: boolean;
}

export function OmniPillTabs({ tabs, value, onChange, underline = false }: OmniPillTabsProps) {
  return (
    <div
      className={clsx('flex items-center', underline ? 'gap-6 border-b border-[var(--omni-border)]' : 'w-fit gap-2')}
      role="tablist"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          className={clsx(
            'inline-flex items-center gap-2 py-2 text-sm font-medium transition-colors cursor-pointer',
            underline
              ? [
                  '-mb-px border-b-2 px-1',
                  tab.id === value
                    ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
                    : 'border-transparent text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)]',
                ]
              : [
                  'rounded-md px-4',
                  tab.id === value
                    ? 'bg-[var(--omni-primary)] text-white shadow-xs'
                    : 'bg-transparent text-[var(--omni-text-primary)] hover:bg-gray-100',
                ]
          )}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
