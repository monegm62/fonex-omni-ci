import clsx from 'clsx';

export interface PillTabItem {
  id: string;
  label: string;
}

export interface OmniPillTabsProps {
  tabs: PillTabItem[];
  value: string;
  onChange: (value: string) => void;
}

export function OmniPillTabs({ tabs, value, onChange }: OmniPillTabsProps) {
  return (
    <div className="inline-flex items-center gap-2" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === value}
          className={clsx(
            'inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium transition-colors cursor-pointer',
            tab.id === value
              ? 'bg-[var(--omni-primary)] text-white shadow-xs'
              : 'bg-transparent text-[var(--omni-text-primary)] hover:bg-gray-100'
          )}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
