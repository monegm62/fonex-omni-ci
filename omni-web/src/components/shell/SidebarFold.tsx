import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';

const FOLD_MS = 200;

/**
 * Opens and closes its content by height. The content stays drawn until the closing is over.
 * `still`: at once, without the movement, for when the whole sidebar changes its width.
 */
export function SidebarFold({
  open,
  still = false,
  testId,
  children,
}: {
  open: boolean;
  still?: boolean;
  testId: string;
  children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(open);
  useEffect(() => {
    if (open) {
      setDrawn(true);
      return undefined;
    }
    const timer = setTimeout(() => setDrawn(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open]);

  if (!open && (still || !drawn)) return null;
  return (
    <div
      data-testid={open ? testId : undefined}
      inert={!open}
      className={clsx(
        'grid',
        !still && 'transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
        open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        open && !still && 'starting:grid-rows-[0fr] starting:opacity-0'
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
