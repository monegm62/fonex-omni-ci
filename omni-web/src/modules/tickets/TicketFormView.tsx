import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ChevronRight,
  Paperclip,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Modal } from '@/components/shared/Modal';
import type { InboxTicketItem, TicketPendingUploadItem } from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useTicketsStore } from '@/stores/tickets.store';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';
import {
  TicketPropertiesSidebar,
  type TicketPropertiesModel,
} from './TicketPropertiesSidebar';
import { LoadFailed } from '@/design-system/LoadFailed';
import { cleanDescription } from '@/lib/descriptionHtml';
import { RichTextEditor } from '@/modules/help-center/RichTextEditor';
import { fromDateField, toDateField } from '@/lib/dates';
import { sortTicketFiles } from './ticketFiles';

let nextFileClientId = 1;
function createFileClientId(): string {
  return `ticket-file-${nextFileClientId++}`;
}
interface DraftFileEntry {
  clientId: string;
  file: File;
}
export function TicketFormView() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { t } = useTranslation();

  const ticketId = id ? String(id) : null;
  const isEdit = Boolean(ticketId);
  const initialContactId = searchParams.get('contact_id') || '';

  const options = useTicketsStore((s) => s.options);

  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingTicket, setExistingTicket] = useState<InboxTicketItem | null>(null);
  const [contactsList, setContactsList] = useState<
    Array<{ id: number; name: string; email?: string | null }>
  >([]);

  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [propsModel, setPropsModel] = useState<TicketPropertiesModel>({
    ticket_type: 'problem',
    priority: 'medium',
    inbox_id: '',
    workgroup_id: '',
    assignee_id: '',
    status: 'open',
    due_at: '',
    contact_id: initialContactId,
  });
  const [customAttrs, setCustomAttrs] = useState<Record<string, unknown>>({});
  const [newFiles, setNewFiles] = useState<DraftFileEntry[]>([]);
  const [pendingUploads, setPendingUploads] = useState<TicketPendingUploadItem[]>([]);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadFailed(false);
      try {
        const api = useAuthStore.getState().api;
        await useTicketsStore.getState().fetchOptions();
        const contactsRes = await api.listContacts({ per_page: 50 }).catch(() => ({ contacts: [] }));
        if (cancelled) return;
        setContactsList(
          contactsRes.contacts.map((c) => ({ id: c.id, name: c.name, email: c.email }))
        );

        if (ticketId) {
          const res = await api.getTicket(ticketId);
          if (cancelled) return;
          setExistingTicket(res.ticket);
          setSubject(res.ticket.subject);
          setDescription(cleanDescription(res.ticket.description_html || ''));
          setPropsModel({
            ticket_type: res.ticket.ticket_type || 'inquiry',
            priority: res.ticket.priority || 'medium',
            inbox_id: res.ticket.inbox_id ? String(res.ticket.inbox_id) : '',
            workgroup_id: res.ticket.workgroup_id ? String(res.ticket.workgroup_id) : '',
            assignee_id: res.ticket.assignee_id ? String(res.ticket.assignee_id) : '',
            status: res.ticket.status || 'open',
            due_at: toDateField(res.ticket.due_at),
            contact_id: res.ticket.contact_id ? String(res.ticket.contact_id) : '',
          });
          setCustomAttrs({ ...(res.ticket.custom_attributes || {}) });
        } else {
          const opts = useTicketsStore.getState().options;
          if (opts?.workgroups.length === 1) {
            setPropsModel((prev) =>
              prev.workgroup_id ? prev : { ...prev, workgroup_id: String(opts.workgroups[0].id) }
            );
          }
        }
      } catch {
        // Never an empty form in its place: saving that would empty the ticket.
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [ticketId, attempt]);

  async function uploadImage(file: File): Promise<string> {
    const { upload } = await useAuthStore.getState().api.uploadTicketImage(file);
    setPendingUploads((prev) => [...prev, upload]);
    return upload.url;
  }

  function onSelectFiles(event: ChangeEvent<HTMLInputElement>): void {
    const { accepted, refused } = sortTicketFiles(Array.from(event.target.files ?? []), t);
    setError(refused.length > 0 ? refused.join('\n') : null);
    setNewFiles((prev) => [...prev, ...accepted.map((file) => ({ clientId: createFileClientId(), file }))]);
    event.target.value = '';
  }

  async function removeExistingAttachment(attId: number): Promise<void> {
    if (!ticketId || !existingTicket) return;
    try {
      await useAuthStore.getState().api.deleteTicketAttachment(ticketId, attId);
      setExistingTicket((prev) =>
        prev ? { ...prev, attachments: prev.attachments.filter((a) => a.id !== attId) } : null
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('agenticAi.common.deleteFailed'));
    }
  }

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!subject.trim() || uploading) return;
    setSaving(true);
    setError(null);
    try {
      // Not touched: the very same moment goes back. The field has no seconds.
      const untouched = existingTicket && propsModel.due_at === toDateField(existingTicket.due_at);
      const typed = fromDateField(propsModel.due_at);
      const dueAt = untouched ? (existingTicket.due_at ?? null) : typed;
      const payload = {
        subject: subject.trim(),
        description_html: cleanDescription(description),
        ticket_type: propsModel.ticket_type || 'problem',
        priority: propsModel.priority || 'medium',
        status: propsModel.status || 'open',
        inbox_id: propsModel.inbox_id ? Number(propsModel.inbox_id) : null,
        workgroup_id: propsModel.workgroup_id ? Number(propsModel.workgroup_id) : null,
        assignee_id: propsModel.assignee_id ? Number(propsModel.assignee_id) : null,
        contact_id: propsModel.contact_id ? Number(propsModel.contact_id) : null,
        due_at: dueAt,
        custom_attributes: customAttrs,
        pending_blob_signed_ids: pendingUploads.map((u) => u.signed_id),
        attachments: newFiles.map((entry) => entry.file),
      };

      const api = useAuthStore.getState().api;
      if (isEdit && ticketId) {
        await api.updateTicket(ticketId, payload);
      } else {
        await api.createTicket(payload);
      }
      void navigate('/service-desk/ticketing');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(): Promise<void> {
    if (!ticketId) return;
    try {
      await useAuthStore.getState().api.deleteTicket(ticketId);
      setDeleteConfirmOpen(false);
      void navigate('/service-desk/ticketing');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('agenticAi.common.deleteFailed'));
    }
  }

  return (
    <div data-testid="ticket-form-view" className="space-y-5">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex items-center gap-2 text-[17px]">
          <button
            type="button"
            className="font-medium text-[#6B7280] hover:text-[var(--omni-primary)] cursor-pointer"
            onClick={() => void navigate('/service-desk/ticketing')}
          >
            {t('tickets.title')}
          </button>
          <ChevronRight className="h-4 w-4 text-[#9CA3AF] rtl:rotate-180" />
          <h1 className="font-semibold text-[var(--omni-primary)]">
            {isEdit ? existingTicket?.display_number || t('tickets.editTicket') : t('tickets.newTicket')}
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] text-[11px] font-semibold">
            {t('common.earlyAccess')}
          </span>
        </div>

        {isEdit && existingTicket?.can_delete && (
          <button
            type="button"
            data-testid="btn-delete-ticket"
            className="h-9 px-3.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-[#DC3545] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('common.delete')}</span>
          </button>
        )}
      </div>

      {error && (
        <div
          data-testid="ticket-form-error"
          className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 whitespace-pre-line"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-sm text-[#6B7280]">{t('common.loading')}</div>
      ) : loadFailed ? (
        <LoadFailed className="omni-card p-6" onRetry={() => setAttempt((n) => n + 1)} />
      ) : (
        <form
          className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-5 items-start"
          onSubmit={(e) => void handleSubmit(e)}
        >
          <div className="space-y-4">
            <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-6 space-y-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <div>
                <label htmlFor="ticket-form-subject-label" className="block text-[13px] font-medium text-[#1F2937] mb-2">
                  {t('tickets.form.subjectLabel')}
                </label>
                <input id="ticket-form-subject-label"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  type="text"
                  required
                  data-testid="ticket-form-subject"
                  placeholder={t('tickets.placeholders.subject')}
                  className="w-full h-11 px-3.5 rounded-[8px] border border-[#E5E7EB] text-[13px] text-[#111827] focus:outline-none focus:border-[var(--omni-primary)]"
                />
              </div>

              <div>
                <span className="block text-[13px] font-medium text-[#1F2937] mb-2">{t('tickets.form.descriptionLabel')}</span>
                <RichTextEditor
                  initial={description}
                  dir="auto"
                  tools={['bold', 'italic', 'bullets']}
                  uploadImage={uploadImage}
                  onUploading={setUploading}
                  label={t('tickets.form.descriptionLabel')}
                  placeholder={t('tickets.placeholders.description')}
                  testId="ticket-form-description"
                  className="min-h-40"
                  onChange={setDescription}
                />
              </div>
            </div>

            <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-6 space-y-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold text-[#111827]">
                  {t('tickets.form.attachments')}
                </h2>
                <label
                  data-testid="btn-ticket-attach"
                  className="h-9 w-9 rounded-lg border border-[#E5E7EB] hover:bg-[var(--omni-tint)] text-[#374151] inline-flex items-center justify-center cursor-pointer"
                >
                  <Paperclip className="h-4 w-4" />
                  <input type="file" multiple className="hidden" onChange={onSelectFiles} />
                </label>
              </div>

              {(existingTicket?.attachments.length || 0) + pendingUploads.length + newFiles.length >
                0 && (
                <div className="space-y-2">
                  {(existingTicket?.attachments || []).map((att) => {
                    const href = safeAttachmentHref(att.download_url);
                    return (
                      <div
                        key={`ex-${att.id}`}
                        className="flex items-center justify-between px-3 py-2 rounded-lg border border-[#E5E7EB] text-xs"
                      >
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[var(--omni-primary)] hover:underline truncate"
                          >
                            {att.filename}
                          </a>
                        ) : (
                          <span className="truncate">{att.filename}</span>
                        )}
                        {existingTicket?.can_delete_attachments && (
                          <button
                            aria-label={t('agenticAi.common.removeItem', { name: att.filename })}
                            type="button"
                            data-testid={`btn-remove-attachment-${att.id}`}
                            className="text-red-600 hover:bg-red-50 p-1 rounded cursor-pointer"
                            onClick={() => void removeExistingAttachment(att.id)}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {pendingUploads.map((up, idx) => (
                    <div
                      key={`pend-${up.signed_id}`}
                      className="flex items-center justify-between px-3 py-2 rounded-lg bg-[var(--omni-tint)] border border-[var(--omni-primary)]/20 text-xs"
                    >
                      <span className="truncate">
                        {up.filename} ({t('tickets.form.pastedImage')})
                      </span>
                      <button
                        aria-label={t('agenticAi.common.removeItem', { name: up.filename })}
                        type="button"
                        className="text-red-600 cursor-pointer"
                        onClick={() =>
                          setPendingUploads((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}

                  {newFiles.map((entry) => (
                    <div
                      key={entry.clientId}
                      className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#F9FAFB] border border-[#E5E7EB] text-xs"
                    >
                      <span className="truncate">{entry.file.name}</span>
                      <button
                        aria-label={t('agenticAi.common.removeItem', { name: entry.file.name })}
                        type="button"
                        className="text-red-600 cursor-pointer"
                        onClick={() =>
                          setNewFiles((prev) => prev.filter((item) => item.clientId !== entry.clientId))
                        }
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(options?.custom_field_templates || []).length > 0 && (
              <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-6 space-y-3 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
                <h2 className="text-[15px] font-semibold text-[#111827]">
                  {t('customFields.title')}
                </h2>
                <DynamicCustomFieldsSection
                  value={customAttrs}
                  onChange={setCustomAttrs}
                  templates={options?.custom_field_templates || []}
                />
              </div>
            )}

            <div className="flex items-center gap-3">
              <button
                type="button"
                className="h-10 px-5 rounded-[6px] border border-[#D1D5DB] bg-white hover:bg-[#F9FAFB] text-[#374151] text-[13px] font-medium cursor-pointer"
                onClick={() => void navigate('/service-desk/ticketing')}
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                data-testid="btn-ticket-form-submit"
                disabled={saving || uploading || !subject.trim()}
                className="h-10 px-6 rounded-[6px] bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-[13px] font-semibold disabled:opacity-40 cursor-pointer"
              >
                {isEdit ? t('common.saveChanges') : t('common.create')}
              </button>
            </div>
          </div>

          <TicketPropertiesSidebar
            value={propsModel}
            onChange={setPropsModel}
            options={options}
            contacts={contactsList}
            requireWorkgroup={!isEdit}
          />
        </form>
      )}

      {deleteConfirmOpen && (
        <Modal
          open
          onClose={() => setDeleteConfirmOpen(false)}
          testId="ticket-delete-confirm"
          ariaLabel={t('tickets.deleteTitle')}
          overlayClassName="bg-black/45"
          panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
        >
          <h3 className="text-base font-semibold text-[#111827]">{t('tickets.deleteTitle')}</h3>
          <p className="text-xs text-[#4B5563]">{t('tickets.deleteBody')}</p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="h-9 px-4 rounded-lg border border-[#D1D5DB] text-xs cursor-pointer"
              onClick={() => setDeleteConfirmOpen(false)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              data-testid="btn-confirm-delete-ticket"
              className="h-9 px-4 rounded-lg bg-[#DC3545] text-white text-xs font-semibold cursor-pointer"
              onClick={() => void handleDelete()}
            >
              {t('common.delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
