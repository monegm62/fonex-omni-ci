import { ReportCardMenu } from './ReportCardMenu';

interface ReportNoteCardProps {
  text: string;
  testId?: string;
}

/**
 * Reference [text] card: a centered note in a plain card. Line breaks
 * in the note (bullet lists) are kept. A note has no server data key,
 * so its "⋯" download is the client-side export of its text.
 */
export function ReportNoteCard({ text, testId }: ReportNoteCardProps) {
  return (
    <div
      data-testid={testId}
      className="relative bg-white rounded-[12px] border border-[#E5E7EB] shadow-[0_1px_3px_rgba(16,24,40,0.04)] px-6 py-4 flex items-center justify-center text-center"
    >
      <p className="whitespace-pre-line text-[14px] font-medium text-[#374151] leading-relaxed">{text}</p>
      <div className="absolute end-3 top-3">
        <ReportCardMenu title={text} rows={[{ note: text }]} testId={testId} />
      </div>
    </div>
  );
}
