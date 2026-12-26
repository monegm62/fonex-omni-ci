import clsx from 'clsx';
import { Tooltip } from '@/components/shared/Tooltip';

/** The (i) explanation next to a title or label (the product never writes it under the field). */
export function InfoTip({
  text,
  testId,
  panelTestId = testId && `${testId}-panel`,
  placement = 'below-start',
}: {
  text: string;
  testId?: string;
  panelTestId?: string;
  placement?: 'below-start' | 'above-end';
}) {
  return (
    <Tooltip
      content={text}
      testId={testId}
      tooltipTestId={panelTestId}
      triggerClassName="h-7 w-7 -my-1.5 rounded-full focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/40"
      panelClassName={clsx(
        'pointer-events-none absolute z-40 w-72 rounded-lg bg-[#1A1D24] px-3 py-2 text-[12px] font-normal leading-relaxed break-words text-white shadow-lg',
        placement === 'above-end' ? 'end-0 bottom-[calc(100%+4px)]' : 'start-0 top-[calc(100%+4px)]'
      )}
    />
  );
}
