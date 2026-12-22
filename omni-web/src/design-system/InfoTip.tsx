import { Tooltip } from '@/components/shared/Tooltip';

/** The (i) explanation next to a title or label (the product never writes it under the field). */
export function InfoTip({ text, testId }: { text: string; testId?: string }) {
  return (
    <Tooltip
      content={text}
      testId={testId}
      tooltipTestId={testId ? `${testId}-panel` : undefined}
      triggerClassName="h-7 w-7 -my-1.5 rounded-full focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/40"
      panelClassName="pointer-events-none absolute z-40 start-0 top-[calc(100%+4px)] w-72 rounded-lg bg-[#1A1D24] px-3 py-2 text-[12px] font-normal leading-relaxed text-white shadow-lg"
    />
  );
}
