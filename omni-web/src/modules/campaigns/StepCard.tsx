import { useId, type ReactNode } from 'react';
import clsx from 'clsx';
import { Check } from 'lucide-react';

interface Props {
  number: number;
  title: string;
  caption: string;
  done: boolean;
  children: ReactNode;
}

/** One numbered card of the create page. */
export function StepCard({ number, title, caption, done, children }: Props) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="omni-card p-5 mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 id={titleId} className="flex items-center gap-2.5 text-base font-semibold">
          <span
            aria-hidden="true"
            className={clsx(
              'flex h-6 w-6 items-center justify-center rounded-full text-xs',
              done ? 'bg-[var(--omni-primary)] text-white' : 'bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)]'
            )}
          >
            {done ? <Check size={14} /> : number}
          </span>
          {title}
        </h2>
        <span className="text-xs uppercase tracking-wide text-[var(--omni-text-secondary)]">{caption}</span>
      </div>
      {children}
    </section>
  );
}
