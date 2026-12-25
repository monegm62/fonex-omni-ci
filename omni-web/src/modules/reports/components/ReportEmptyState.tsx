import { useTranslation } from 'react-i18next';

/**
 * Empty card state (work order R7 C7): a small line illustration and
 * "No results!". Never an error or a blank card.
 */
export function ReportEmptyState({ testId }: { testId?: string }) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={testId}
      className="h-full flex flex-col items-center justify-center gap-2 py-6 text-center"
    >
      <svg
        viewBox="0 0 96 64"
        className="h-14 w-20 text-[#9CA3AF]"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 54h76" />
        <path d="M18 54V34" />
        <path d="M34 54V24" />
        <path d="M50 54V40" />
        <path d="M66 54V18" />
        <path d="M14 28l18-10 16 12 18-16" strokeDasharray="4 4" />
        <circle cx="74" cy="14" r="3" />
      </svg>
      <span className="text-[13px] font-medium text-[#6B7280]">{t('reports.noResults')}</span>
    </div>
  );
}
