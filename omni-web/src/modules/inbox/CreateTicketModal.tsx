import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Paperclip, Ticket, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { CustomFieldTemplateItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';
import { cleanDescription } from '@/lib/descriptionHtml';
import { RichTextEditor } from '@/modules/help-center/RichTextEditor';
import { sortTicketFiles } from '@/modules/tickets/ticketFiles';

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
  // A picture that is still on its way would be missing from the ticket.
  const [uploading, setUploading] = useState(false);

  const [form, setForm] = useState({
    subject: defaultSubject,
    description: '',
    ticket_type: 'problem',
    priority: 'medium',
    category: t('automation.general'),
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

  async function uploadImage(file: File): Promise<string> {
    const { upload } = await useAuthStore.getState().api.uploadTicketImage(file);
    setPendingSignedIds((prev) => [...prev, upload.signed_id]);
    return upload.url;
  }

  function onAttach(event: ChangeEvent<HTMLInputElement>): void {
    const { accepted, refused } = sortTicketFiles(Array.from(event.target.files ?? []), t);
    setFileError(refused.length > 0 ? refused.join('\n') : null);
    if (accepted.length > 0) setAttachments((prev) => [...prev, ...accepted]);
    event.target.value = '';
  }

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    if (!form.subject.trim() || uploading) return;
    const tags = form.tagsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onSubmit({
      subject: form.subject.trim(),
      description_html: cleanDescription(form.description),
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
      panelClassName="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-[var(--omni-border)]"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Ticket className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {resolveOnSubmit ? t('inbox.resolveAndCreateTicket') : t('inbox.createTicket')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form className="p-5 space-y-3" onSubmit={handleSubmit}>
        <div>
          <label htmlFor="create-ticket-subject" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.ticketFields.subject')} *
          </label>
          <input id="create-ticket-subject"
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
            <label htmlFor="create-ticket-type" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('tickets.fields.type')}
            </label>
            <select id="create-ticket-type"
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
            <label htmlFor="create-ticket-priority" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.ticketFields.priority')}
            </label>
            <select id="create-ticket-priority"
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
            <label htmlFor="create-ticket-category" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.ticketFields.category')}
            </label>
            <input id="create-ticket-category"
              value={form.category}
              type="text"
              data-testid="ticket-category-input"
              className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
              onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
            />
          </div>
        </div>

        <div>
          <span className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.ticketFields.description')}
          </span>
          <RichTextEditor
            initial=""
            dir="auto"
            tools={['bold', 'italic', 'bullets']}
            uploadImage={uploadImage}
            onUploading={setUploading}
            label={t('inbox.ticketFields.description')}
            testId="ticket-description-input"
            className="min-h-24 max-h-60 overflow-y-auto"
            onChange={(description) => setForm((p) => ({ ...p, description }))}
          />
        </div>

        {ticketTemplates.length > 0 && (
          <DynamicCustomFieldsSection
            value={customAttrs}
            templates={ticketTemplates}
            onChange={setCustomAttrs}
          />
        )}

        <div>
          <label htmlFor="create-ticket-tags" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.profileFields.tags')}
          </label>
          <input id="create-ticket-tags"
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
            <input type="file" data-testid="ticket-files-input" className="hidden" onChange={onAttach} />
          </label>
          {fileError && <p role="alert" className="text-[11px] text-red-600 mt-1 whitespace-pre-line">{fileError}</p>}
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
            disabled={uploading || !form.subject.trim()}
            className="h-8 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {resolveOnSubmit ? t('inbox.resolveAndCreateTicket') : t('inbox.createTicket')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
