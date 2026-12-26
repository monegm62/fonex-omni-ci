import { useEffect, useState, type FormEvent } from 'react';
import {
  ChevronRight,
  MessageSquare,
  Plus,
  SquarePen,
  StickyNote,
  Ticket,
  Trash2,
} from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import type { CustomFieldTemplateItem } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useContactsStore } from '@/stores/contacts.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';
import { ContactFormModal } from './ContactFormModal';
import { ContactPrivacyPanel } from '@/modules/privacy/ContactPrivacyPanel';
import { ContactMergePanel } from './ContactMergePanel';
import { MarketingStop } from './MarketingStop';
import { formatDateTime } from '@/lib/dates';
import { LoadFailed } from '@/design-system/LoadFailed';

const TABS = ['conversations', 'tickets', 'notes'] as const;

export function ContactDetailView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();

  const contactId = String(id || '');
  const role = useAuthStore((s) => s.role);
  const currentUserId = useAuthStore((s) => s.user?.id);
  const detail = useContactsStore((s) => s.activeDetail);
  const failed = useContactsStore((s) => s.detailError !== null);
  // Never the person who was open before.
  const contact = !failed && String(detail?.contact.id) === contactId ? (detail?.contact ?? null) : null;
  const canDelete = hasRole(role, 'supervisor');

  const [activeTab, setActiveTab] = useState<'conversations' | 'tickets' | 'notes'>('conversations');
  const [templates, setTemplates] = useState<CustomFieldTemplateItem[]>([]);
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      const [found, tpls] = await Promise.all([
        useContactsStore.getState().fetchContactDetail(contactId),
        useCustomFieldsStore.getState().fetchTemplates({ entity_type: 'contact', active: true }),
      ]);
      if (cancelled) return;
      setTemplates(tpls);
      // A contact that was merged into another: the server answers with the one that is left.
      const left = found?.contact.id;
      if (left && String(left) !== contactId) void navigate(`/service-desk/contacts/${left}`, { replace: true });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [contactId, navigate]);

  async function handleUpdate(payload: Record<string, unknown>): Promise<void> {
    if (!contact) return;
    setSaving(true);
    setModalError(null);
    try {
      await useAuthStore.getState().api.updateContact(contact.id, payload);
      setEditModalOpen(false);
      await useContactsStore.getState().fetchContactDetail(contactId);
    } catch (e) {
      setModalError(e instanceof Error ? e.message : t('agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function addNote(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!contact || !noteDraft.trim()) return;
    await useAuthStore.getState().api.createContactNote(contact.id, noteDraft.trim());
    setNoteDraft('');
    await useContactsStore.getState().fetchContactDetail(contactId);
  }

  async function removeNote(noteId: number): Promise<void> {
    if (!contact) return;
    await useAuthStore.getState().api.deleteContactNote(contact.id, noteId);
    await useContactsStore.getState().fetchContactDetail(contactId);
  }

  return (
    <div data-testid="contact-detail-view" className="space-y-5">
      <div className="bg-white rounded-[12px] border border-[#E5E7EB] px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-[17px]">
          <button
            type="button"
            className="font-medium text-[#6B7280] hover:text-[var(--omni-primary)] cursor-pointer"
            onClick={() => void navigate('/service-desk/contacts')}
          >
            {t('contacts.title')}
          </button>
          <ChevronRight className="h-4 w-4 text-[#9CA3AF] rtl:rotate-180" />
          <h1 className="font-semibold text-[var(--omni-primary)]">
            {contact?.name || t('common.loading')}
          </h1>
        </div>

        {contact && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="btn-contact-create-ticket"
              className="h-9 px-3.5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              onClick={() =>
                void navigate(`/service-desk/ticketing/new?contact_id=${encodeURIComponent(String(contact.id))}`)
              }
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t('tickets.createTicket')}</span>
            </button>
            <button
              type="button"
              data-testid="btn-contact-detail-edit"
              className="h-9 px-3.5 rounded-lg border border-[#D1D5DB] bg-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              onClick={() => setEditModalOpen(true)}
            >
              <SquarePen className="h-3.5 w-3.5" />
              <span>{t('common.edit')}</span>
            </button>
          </div>
        )}
      </div>

      {failed && (
        <LoadFailed
          className="omni-card p-6"
          onRetry={() => void useContactsStore.getState().fetchContactDetail(contactId)}
        />
      )}

      {contact && (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-5 items-start">
          <div className="space-y-5">
            <div className="bg-white rounded-[12px] border border-[#E5E7EB] p-5 space-y-4">
              <div className="flex items-center gap-3">
                <span className="h-12 w-12 rounded-full bg-[var(--omni-primary)] text-white font-bold text-sm inline-flex items-center justify-center">
                  {contact.initials}
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-[#111827] truncate">{contact.name}</div>
                  <div className="text-xs text-[#6B7280] truncate">{contact.email || '—'}</div>
                </div>
              </div>

              <div className="divide-y divide-[#F1F5F9] text-xs">
                <div className="py-2 flex justify-between">
                  <span className="text-[#6B7280]">{t('contacts.fields.phone')}</span>
                  <span className="font-mono" dir="ltr">
                    {contact.phone_number || '—'}
                  </span>
                </div>
                {(
                  [
                    ['contactMerge.otherPhones', contact.other_phone_numbers],
                    ['contactMerge.otherEmails', contact.other_emails],
                  ] as const
                ).map(
                  ([labelKey, values]) =>
                    values &&
                    values.length > 0 && (
                      <div key={labelKey} className="py-2 flex justify-between gap-3">
                        <span className="text-[#6B7280]">{t(labelKey)}</span>
                        <span className="font-mono break-all" dir="ltr">
                          {values.join(', ')}
                        </span>
                      </div>
                    )
                )}
                <div className="py-2 flex justify-between">
                  <span className="text-[#6B7280]">{t('contacts.fields.country')}</span>
                  <span>{contact.country || '—'}</span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-[#6B7280]">{t('contacts.fields.location')}</span>
                  <span>{contact.location || '—'}</span>
                </div>
                <div className="py-2 flex justify-between">
                  <span className="text-[#6B7280]">{t('contacts.fields.language')}</span>
                  <span>{contact.preferred_language || '—'}</span>
                </div>
                <div className="py-2">
                  <div className="text-[#6B7280] mb-1.5">{t('contacts.fields.tags')}</div>
                  <div className="flex flex-wrap gap-1">
                    {contact.tags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-full bg-[var(--omni-tint)] text-[var(--omni-primary)] text-[11px] font-medium"
                      >
                        {tag}
                      </span>
                    ))}
                    {contact.tags.length === 0 && <span className="text-[#9CA3AF]">—</span>}
                  </div>
                </div>
                <MarketingStop contactId={contact.id} />
              </div>

              {templates.length > 0 && (
                <div className="pt-2 border-t border-[#E5E7EB]">
                  <h3 className="text-xs font-semibold uppercase text-[#4B5563] mb-2">
                    {t('customFields.title')}
                  </h3>
                  <DynamicCustomFieldsSection
                    value={contact.custom_attributes}
                    templates={templates}
                    readonly
                  />
                </div>
              )}
            </div>
            {canDelete && (
              <ContactMergePanel
                contact={contact}
                fieldLabels={Object.fromEntries(
                  templates
                    .flatMap((tpl) => tpl.fields)
                    .map((f) => [f.field_key, (i18n.language === 'ar' && f.label_ar) || f.label])
                )}
                onMerged={(survivorId) => {
                  if (String(survivorId) === contactId) {
                    void useContactsStore.getState().fetchContactDetail(contactId);
                  } else {
                    void navigate(`/service-desk/contacts/${survivorId}`);
                  }
                }}
              />
            )}
            {hasRole(role, 'admin') && <ContactPrivacyPanel contactId={Number(contact.id)} />}
          </div>

          <div className="bg-white rounded-[12px] border border-[#E5E7EB] overflow-hidden">
            <div className="flex border-b border-[#E5E7EB] px-4">
              {TABS.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  data-testid={`contact-tab-${tab}`}
                  className={clsx(
                    'px-4 py-3 text-xs font-semibold border-b-2 inline-flex items-center gap-1.5 cursor-pointer',
                    activeTab === tab
                      ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
                      : 'border-transparent text-[#6B7280]'
                  )}
                  onClick={() => setActiveTab(tab)}
                >
                  {tab === 'conversations' && <MessageSquare className="h-3.5 w-3.5" />}
                  {tab === 'tickets' && <Ticket className="h-3.5 w-3.5" />}
                  {tab === 'notes' && <StickyNote className="h-3.5 w-3.5" />}
                  <span>{t(`contacts.tabs.${tab}`)}</span>
                </button>
              ))}
            </div>

            <div className="p-5">
              {activeTab === 'conversations' && (
                <div className="space-y-2.5">
                  {!detail?.conversations.length ? (
                    <div className="py-8 text-center text-xs text-[#6B7280]">
                      {t('contacts.noConversations')}
                    </div>
                  ) : (
                    detail.conversations.map((conv) => (
                      <button
                        key={conv.id}
                        type="button"
                        className="w-full p-3.5 rounded-xl border border-[#E5E7EB] hover:border-[var(--omni-primary)] flex items-center justify-between text-start cursor-pointer"
                        onClick={() =>
                          void navigate(`/service-desk/inbox?conversation=${encodeURIComponent(String(conv.id))}`)
                        }
                      >
                        <div>
                          <div className="text-xs font-semibold text-[#111827]">
                            #{conv.display_id} · {conv.inbox_name}
                          </div>
                          <div className="text-[11px] text-[#6B7280]">
                            {conv.assignee_name || t('common.unassigned')}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-[var(--omni-tint)] text-[var(--omni-primary)] text-[11px] font-semibold">
                          {conv.status}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'tickets' && (
                <div className="space-y-2.5">
                  {!detail?.tickets.length ? (
                    <div className="py-8 text-center text-xs text-[#6B7280]">
                      {t('inbox.noTickets')}
                    </div>
                  ) : (
                    detail.tickets.map((tkt) => (
                      <button
                        key={tkt.id}
                        type="button"
                        className="w-full p-3.5 rounded-xl border border-[#E5E7EB] hover:border-[var(--omni-primary)] flex items-center justify-between text-start cursor-pointer"
                        onClick={() => void navigate(`/service-desk/ticketing/${tkt.id}`)}
                      >
                        <div>
                          <div className="text-xs font-mono text-[var(--omni-primary)] font-bold">
                            {tkt.display_number}
                          </div>
                          <div className="text-xs font-semibold text-[#111827]">{tkt.subject}</div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-[#F1F5F9] text-xs font-medium">
                          {tkt.status}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'notes' && (
                <div className="space-y-4">
                  <form className="flex gap-2" onSubmit={(e) => void addNote(e)}>
                    <input
                      aria-label={t('contacts.addNotePlaceholder')}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      type="text"
                      data-testid="input-contact-note"
                      placeholder={t('contacts.addNotePlaceholder')}
                      className="flex-1 h-9 px-3 rounded-lg border border-[#D1D5DB] text-xs"
                    />
                    <button
                      type="submit"
                      data-testid="btn-add-contact-note"
                      disabled={!noteDraft.trim()}
                      className="h-9 px-4 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      {t('common.add')}
                    </button>
                  </form>
                  {!detail?.notes.length ? (
                    <div className="py-6 text-center text-xs text-[#6B7280]">
                      {t('contacts.noNotes')}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {detail.notes.map((n) => (
                        <div
                          key={n.id}
                          className="p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-start justify-between gap-2 text-xs"
                        >
                          <div>
                            <div className="text-[#111827]">{n.content}</div>
                            <div className="text-[11px] text-[#6B7280] mt-1">
                              {n.user_name || t('common.system')} ·{' '}
                              {formatDateTime(n.created_at)}
                            </div>
                          </div>
                          {(canDelete || n.user_id === currentUserId) && (
                            <button
                              aria-label={t('common.delete')}
                              type="button"
                              className="text-red-600 hover:bg-red-50 p-1 rounded cursor-pointer"
                              onClick={() => void removeNote(n.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {editModalOpen && contact && (
        <ContactFormModal
          contact={contact}
          saving={saving}
          error={modalError}
          onClose={() => setEditModalOpen(false)}
          onSubmit={(payload) => void handleUpdate(payload)}
        />
      )}
    </div>
  );
}
