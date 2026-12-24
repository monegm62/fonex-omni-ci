import { useEffect, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from 'react';
import { Bold, Italic, List, Paperclip, Ticket, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { CustomFieldTemplateItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';

export interface CreateTicketSubmitPayload {
  subject: string;
  description_html: string;
  ticket_type?: string;
  priority: string;
  category: string;
  due_at?: string | null;
  tags: string[];
  custom_attributes?: Record<string, unknown>;
  pending_blob_signed_ids?: string[];
  attachments: File[];
}

export interface CreateTicketModalProps {
  resolveOnSubmit?: boolean;
  defaultSubject?: string;
  onClose: () => void;
  onSubmit: (payload: CreateTicketSubmitPayload) => void;
}

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export function CreateTicketModal({
  resolveOnSubmit = false,
  defaultSubject = '',
  onClose,
  onSubmit,
}: CreateTicketModalProps) {
  const { t } = useTranslation();

  const [ticketTemplates, setTicketTemplates] = useState<CustomFieldTemplateItem[]>([]);
  const [customAttrs, setCustomAttrs] = useState<Record<string, unknown>>({});
  const [pendingSignedIds, setPendingSignedIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);

  const [form, setForm] = useState({
    subject: defaultSubject,
    description: '',
    ticket_type: 'problem',
    priority: 'medium',
    category: 'General',
    due_at: '',
    tagsText: '',
  });

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      try {
        const list = await useCustomFieldsStore
          .getState()
          .fetchTemplates({ entity_type: 'ticket', active: true });
        if (!cancelled) setTicketTemplates(list);
      } catch {
        // optional
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onPasteDescription(event: ClipboardEvent<HTMLTextAreaElement>): Promise<void> {
    const items = Array.from(event.clipboardData?.items || []);
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    event.preventDefault();
    setFileError(null);
    try {
      const res = await useAuthStore.getState().api.uploadTicketImage(file);
      setPendingSignedIds((prev) => [...prev, res.upload.signed_id]);
      setForm((prev) => ({
        ...prev,
        description:
          `${prev.description}\n<img src="${res.upload.url}" alt="${res.upload.filename}">`.trim(),
      }));
    } catch {
      setAttachments((prev) => [...prev, file]);
    }
  }

  function wrapSelection(tag: 'b' | 'i' | 'li'): void {
    setForm((prev) => ({
      ...prev,
      description:
        tag === 'li'
          ? `${prev.description}\n<ul><li>Item</li></ul>`.trim()
          : `${prev.description} <${tag}>text</${tag}>`.trim(),
    }));
  }

  function onAttach(event: ChangeEvent<HTMLInputElement>): void {
    setFileError(null);
    if (!event.target.files) return;
    const accepted: File[] = [];
    for (const file of Array.from(event.target.files)) {
      if (file.size > MAX_BYTES) {
        setFileError(`${file.name}: exceeds 10 MB limit`);
        continue;
      }
      if (!ALLOWED_MIMES.has(file.type)) {
        setFileError(`${file.name}: unsupported file type`);
        continue;
      }
      accepted.push(file);
    }
    if (accepted.length > 0) {
      setAttachments((prev) => [...prev, ...accepted]);
    }
    event.target.value = '';
  }

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    if (!form.subject.trim()) return;
    const tags = form.tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const html = form.description.trim().startsWith('<')
      ? form.description.trim()
      : `<p>${form.description.trim()}</p>`;
    onSubmit({
      subject: form.subject.trim(),
      description_html: html,
      ticket_type: form.ticket_type,
      priority: form.priority,
      category: form.category,
      due_at: form.due_at ? new Date(form.due_at).toISOString() : null,
      tags,
      custom_attributes: Object.keys(customAttrs).length > 0 ? customAttrs : undefined,
      pending_blob_signed_ids: pendingSignedIds.length > 0 ? [...pendingSignedIds] : undefined,
      attachments: [...attachments],
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      closeOnEscape={false}
      testId="create-ticket-modal"
      ariaLabel={resolveOnSubmit ? t('inbox.resolveAndCreateTicket') : t('inbox.createTicket')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Ticket className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {resolveOnSubmit ? t('inbox.resolveAndCreateTicket') : t('inbox.createTicket')}
          </h3>
        </div>
        <button
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form className="p-5 space-y-3" onSubmit={handleSubmit}>
        <div>
          <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.ticketFields.subject')} *
          </label>
          <input
            value={form.subject}
            type="text"
            required
            data-testid="ticket-subject-input"
            className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
            onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))}
          />
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('tickets.fields.type')}
            </label>
            <select
              value={form.ticket_type}
              data-testid="ticket-type-select"
              className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs bg-white"
              onChange={(e) => setForm((p) => ({ ...p, ticket_type: e.target.value }))}
            >
              <option value="problem">{t('tickets.types.problem')}</option>
              <option value="task">{t('tickets.types.task')}</option>
              <option value="question">{t('tickets.types.question')}</option>
              <option value="inquiry">{t('tickets.types.inquiry')}</option>
              <option value="complaint">{t('tickets.types.complaint')}</option>
              <option value="request">{t('tickets.types.request')}</option>
              <option value="incident">{t('tickets.types.incident')}</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.ticketFields.priority')}
            </label>
            <select
              value={form.priority}
              data-testid="ticket-priority-select"
              className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs bg-white"
              onChange={(e) => setForm((p) => ({ ...p, priority: e.target.value }))}
            >
              <option value="low">{t('inbox.ticketPriorities.low')}</option>
              <option value="medium">{t('inbox.ticketPriorities.medium')}</option>
              <option value="high">{t('inbox.ticketPriorities.high')}</option>
              <option value="urgent">{t('inbox.ticketPriorities.urgent')}</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.ticketFields.category')}
            </label>
            <input
              value={form.category}
              type="text"
              data-testid="ticket-category-input"
              className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
              onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.ticketFields.description')}
          </label>
          <div className="rounded-lg border border-[var(--omni-border)] overflow-hidden">
            <div className="px-2 py-1.5 bg-[#F8FAFC] border-b border-[var(--omni-border)] flex items-center gap-1">
              <button
                type="button"
                className="h-6 w-6 rounded hover:bg-gray-200 inline-flex items-center justify-center cursor-pointer"
                onClick={() => wrapSelection('b')}
              >
                <Bold className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="h-6 w-6 rounded hover:bg-gray-200 inline-flex items-center justify-center cursor-pointer"
                onClick={() => wrapSelection('i')}
              >
                <Italic className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="h-6 w-6 rounded hover:bg-gray-200 inline-flex items-center justify-center cursor-pointer"
                onClick={() => wrapSelection('li')}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
            <textarea
              value={form.description}
              rows={4}
              data-testid="ticket-description-input"
              className="w-full p-2.5 text-xs focus:outline-none"
              onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
              onPaste={(e) => void onPasteDescription(e)}
            />
          </div>
        </div>

        {ticketTemplates.length > 0 && (
          <DynamicCustomFieldsSection
            value={customAttrs}
            templates={ticketTemplates}
            onChange={setCustomAttrs}
          />
        )}

        <div>
          <label className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.profileFields.tags')}
          </label>
          <input
            value={form.tagsText}
            type="text"
            placeholder="billing, followup"
            className="w-full h-8 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
            onChange={(e) => setForm((p) => ({ ...p, tagsText: e.target.value }))}
          />
        </div>

        <div>
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--omni-primary)] cursor-pointer hover:underline">
            <Paperclip className="h-3.5 w-3.5" />
            <span>{t('inbox.ticketFields.addAttachment')}</span>
            <input type="file" className="hidden" onChange={onAttach} />
          </label>
          {fileError && <p className="text-[11px] text-red-600 mt-1">{fileError}</p>}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {attachments.map((att) => (
                <span
                  key={`${att.name}-${att.size}-${att.lastModified}`}
                  className="px-2 py-0.5 rounded-full bg-slate-100 text-[11px] text-slate-700"
                >
                  {att.name}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--omni-border)] flex justify-end gap-2">
          <button
            type="button"
            className="h-8 px-3.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium cursor-pointer"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="btn-submit-ticket"
            disabled={!form.subject.trim()}
            className="h-8 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {resolveOnSubmit ? t('inbox.resolveAndCreateTicket') : t('inbox.createTicket')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
