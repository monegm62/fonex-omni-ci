import type { TFunction } from 'i18next';

/** What a ticket takes as a file: the list of the server (Omni::TicketAttachment), with the names people know. */
export const TICKET_FILES: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/msword': 'DOC',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/vnd.ms-excel': 'XLS',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'text/plain': 'TXT',
  'text/csv': 'CSV',
  'image/png': 'PNG',
  'image/jpeg': 'JPG',
  'image/webp': 'WEBP',
  'image/gif': 'GIF',
};
const MAX_MB = 10;

/** The files that can be sent, and one sentence for each of the others. */
export function sortTicketFiles(files: Iterable<File>, t: TFunction): { accepted: File[]; refused: string[] } {
  const accepted: File[] = [];
  const refused: string[] = [];
  for (const file of files) {
    // Marks that keep an English name in one piece inside an Arabic sentence.
    const name = `\u2068${file.name}\u2069`;
    if (file.size > MAX_MB * 1024 * 1024) refused.push(t('tickets.errors.fileTooLarge', { name, size: MAX_MB }));
    else if (!TICKET_FILES[file.type]) refused.push(t('tickets.errors.fileType', { name, types: Object.values(TICKET_FILES).join(', ') }));
    else accepted.push(file);
  }
  return { accepted, refused };
}
