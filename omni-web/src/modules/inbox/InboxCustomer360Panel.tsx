import { useEffect, useState, type FormEvent } from 'react';
import { formatDate, formatDateTime } from '@/lib/dates';
import { AdReferralCard } from '@/modules/adSource/AdReferralCard';
import { useNavigate } from 'react-router';
import {
  ExternalLink,
  FileText,
  History,
  Image,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pencil,
  Plus,
  Save,
  Ticket,
  User,
  Video,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import clsx from 'clsx';
import type { CustomFieldTemplateItem } from '@/app/api';
import { hasCountryCode } from '@/components/shared/phone';
import { useInboxStore, type Customer360Tab } from '@/stores/inbox.store';
import { useCustomFieldsStore } from '@/stores/customFields.store';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { CsatRating } from '@/modules/inbox/CsatRating';
import { MarketingStop } from '@/modules/contacts/MarketingStop';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';

export interface SaveContactPayload {
  name: string;
  email: string | null;
  phone_number: string | null;
  gender: string | null;
  age: string | null;
  preferred_language: string | null;
  country: string | null;
  tags: string[];
  custom_attributes?: Record<string, unknown>;
}

export interface InboxCustomer360PanelProps {
  onSaveContact: (payload: SaveContactPayload) => void;
  onJumpConversation: (conversationId: number) => void;
  onOpenCreateTicket: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function priorityBadge(priority: string): string {
  switch (priority) {
    case 'urgent':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'high':
      return 'bg-orange-50 text-orange-700 border-orange-200';
    case 'low':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    default:
      return 'bg-[var(--omni-tint)] text-[var(--omni-primary)] border-[var(--omni-primary)]/20';
  }
}

export function InboxCustomer360Panel({
  onSaveContact,
  onJumpConversation,
  onOpenCreateTicket,
}: InboxCustomer360PanelProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const {
    conv,
    panelCollapsed,
    active360Tab,
    sessions,
    attachments,
    attachmentFilter,
    tickets,
    tabLoading,
    showMetadata,
  } = useInboxStore(
    useShallow((s) => ({
      conv: s.activeConversation,
      panelCollapsed: s.panelCollapsed,
      active360Tab: s.active360Tab,
      sessions: s.sessions,
      attachments: s.attachments,
      attachmentFilter: s.attachmentFilter,
      tickets: s.tickets,
      tabLoading: s.tabLoading,
      showMetadata: s.showMetadata,
    }))
  );

  const [contactTemplates, setContactTemplates] = useState<CustomFieldTemplateItem[]>([]);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone_number: '',
    gender: '',
    age: '',
    preferred_language: '',
    country: '',
  });
  const [phoneInvalid, setPhoneInvalid] = useState(false);
  const [tagsInput, setTagsInput] = useState('');
  const [customAttrsDraft, setCustomAttrsDraft] = useState<Record<string, unknown>>({});
  const [customAttrsTouched, setCustomAttrsTouched] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadTemplates(): Promise<void> {
      try {
        const list = await useCustomFieldsStore
          .getState()
          .fetchTemplates({ entity_type: 'contact', active: true });
        if (!cancelled) setContactTemplates(list);
      } catch {
        // non-fatal
      }
    }
    void loadTemplates();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!conv) return null;

  const contact = conv.contact || null;
  const editable = Boolean(conv.can_write && !conv.read_only);

  function startEditProfile(): void {
    setForm({
      name: contact?.name || '',
      email: contact?.email || '',
      phone_number: contact?.phone_number || '',
      gender: contact?.gender || '',
      age: contact?.age != null ? String(contact.age) : '',
      preferred_language: contact?.preferred_language || '',
      country: contact?.country || '',
    });
    setTagsInput((contact?.tags || []).join(', '));
    setCustomAttrsDraft({ ...(contact?.custom_attributes || {}) });
    setCustomAttrsTouched(false);
    setPhoneInvalid(false);
    setIsEditingProfile(true);
  }

  function selectTab(tab: Customer360Tab): void {
    void useInboxStore.getState().load360TabData(tab);
  }

  function setAttachmentFilter(fileType: string): void {
    useInboxStore.setState({ attachmentFilter: fileType });
    void useInboxStore.getState().load360TabData('attachments');
  }

  function submitContact(e: FormEvent): void {
    e.preventDefault();
    if (!editable) return;
    if (!hasCountryCode(form.phone_number)) {
      setPhoneInvalid(true);
      return;
    }
    const tags = tagsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onSaveContact({
      name: form.name.trim(),
      email: form.email.trim() || null,
      phone_number: form.phone_number.trim() || null,
      gender: form.gender.trim() || null,
      age: form.age.trim() || null,
      preferred_language: form.preferred_language.trim() || null,
      country: form.country.trim() || null,
      tags,
      ...(customAttrsTouched ? { custom_attributes: customAttrsDraft } : {}),
    });
    setIsEditingProfile(false);
  }

  return (
    <aside
      data-testid="inbox-customer360-panel"
      className={clsx(
        'border-s border-[var(--omni-border)] bg-white flex flex-col min-h-0 shrink-0 transition-all duration-150',
        panelCollapsed ? 'w-10 items-center' : 'w-[320px] max-lg:w-full max-lg:flex-1'
      )}
    >
      {panelCollapsed ? (
        <div className="flex-1 flex flex-col items-center justify-center py-3">
          <button
            type="button"
            data-testid="btn-expand-360"
            title={t('inbox.expandCustomerPanel')}
            className="py-3 px-1.5 rounded-s-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white inline-flex flex-col items-center gap-2 cursor-pointer shadow-xs"
            onClick={() => useInboxStore.setState({ panelCollapsed: false })}
          >
            <PanelRightOpen className="h-3.5 w-3.5 shrink-0" />
            <span className="text-[11px] font-semibold tracking-wide [writing-mode:vertical-rl] rotate-180">
              {t('inbox.customer360Title')}
            </span>
          </button>
        </div>
      ) : (
        <>
          <div className="px-3.5 py-2.5 border-b border-[var(--omni-border)] flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-bold uppercase tracking-wide text-[var(--omni-text-secondary)]">
              {t('inbox.customer360Title')}
            </span>
            <button
              aria-label={t('inbox.collapseCustomerPanel')}
              type="button"
              data-testid="btn-collapse-360"
              title={t('inbox.collapseCustomerPanel')}
              className="h-7 w-7 rounded-md hover:bg-gray-100 inline-flex max-lg:hidden items-center justify-center cursor-pointer text-[var(--omni-text-secondary)]"
              onClick={() => useInboxStore.setState({ panelCollapsed: true })}
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-4 border-b border-[var(--omni-border)] bg-[#F8FAFC] shrink-0">
            {(
              [
                { id: 'profile', Icon: User, label: t('inbox.tabs360.profile') },
                { id: 'sessions', Icon: History, label: t('inbox.tabs360.sessions') },
                { id: 'attachments', Icon: Paperclip, label: t('inbox.tabs360.attachments') },
                { id: 'tickets', Icon: Ticket, label: t('inbox.tabs360.tickets') },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`tab-360-${tab.id}`}
                className={clsx(
                  'py-2 text-[11px] font-semibold flex flex-col items-center gap-0.5 border-b-2 cursor-pointer',
                  active360Tab === tab.id
                    ? 'border-[var(--omni-primary)] text-[var(--omni-primary)] bg-white'
                    : 'border-transparent text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)]'
                )}
                onClick={() => selectTab(tab.id)}
              >
                <tab.Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5">
            {active360Tab === 'profile' ? (
              <div data-testid="panel-360-profile" className="space-y-3">
                {!isEditingProfile ? (
                  <div data-testid="profile-readonly-view" className="space-y-3">
                    <AdReferralCard referral={conv?.ad_referral} />
                    <div className="divide-y divide-[var(--omni-border)]/60 text-xs">
                      <CsatRating csat={conv.csat} />
                      <div className="py-2">
                        <div className="text-[11px] text-[var(--omni-text-muted)]">
                          {t('inbox.profileFields.name')}
                        </div>
                        <div className="font-semibold text-[var(--omni-text-primary)] mt-0.5">
                          {contact?.name || '—'}
                        </div>
                      </div>
                      <div className="py-2">
                        <div className="text-[11px] text-[var(--omni-text-muted)]">
                          {t('inbox.profileFields.email')}
                        </div>
                        <div className="font-medium text-[var(--omni-text-primary)] mt-0.5 break-all">
                          {contact?.email || '—'}
                        </div>
                      </div>
                      <div className="py-2">
                        <div className="text-[11px] text-[var(--omni-text-muted)]">
                          {t('inbox.profileFields.phone')}
                        </div>
                        <div
                          className="font-medium text-[var(--omni-text-primary)] mt-0.5 font-mono"
                        >
                          <bdi dir="ltr">{contact?.phone_number || '—'}</bdi>
                        </div>
                      </div>
                      <div className="py-2">
                        <div className="text-[11px] text-[var(--omni-text-muted)]">
                          {t('inbox.profileFields.tags')}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {(contact?.tags || []).map((tag) => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 rounded-full bg-[var(--omni-tint)] text-[var(--omni-primary)] text-[10.5px] font-medium"
                            >
                              {tag}
                            </span>
                          ))}
                          {(!contact?.tags || contact.tags.length === 0) && (
                            <span className="text-[var(--omni-text-muted)]">—</span>
                          )}
                        </div>
                      </div>
                      <div className="py-2 grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[11px] text-[var(--omni-text-muted)]">
                            {t('inbox.profileFields.gender')}
                          </div>
                          <div className="font-medium text-[var(--omni-text-primary)] mt-0.5">
                            {contact?.gender || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--omni-text-muted)]">
                            {t('inbox.profileFields.age')}
                          </div>
                          <div className="font-medium text-[var(--omni-text-primary)] mt-0.5">
                            {contact?.age ?? '—'}
                          </div>
                        </div>
                      </div>
                      <div className="py-2 grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[11px] text-[var(--omni-text-muted)]">
                            {t('inbox.profileFields.language')}
                          </div>
                          <div className="font-medium text-[var(--omni-text-primary)] mt-0.5">
                            {contact?.preferred_language || '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--omni-text-muted)]">
                            {t('inbox.profileFields.country')}
                          </div>
                          <div className="font-medium text-[var(--omni-text-primary)] mt-0.5">
                            {contact?.country || '—'}
                          </div>
                        </div>
                      </div>
                    </div>

                    {contact && <MarketingStop contactId={contact.id} />}

                    {contactTemplates.length > 0 && contact && (
                      <div className="pt-2 border-t border-[var(--omni-border)]/60">
                        <DynamicCustomFieldsSection
                          value={contact.custom_attributes || {}}
                          templates={contactTemplates}
                          readonly
                        />
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1">
                      {contact && (
                        <button
                          type="button"
                          data-testid="btn-360-view-profile"
                          className="h-8 px-2.5 rounded-lg text-xs font-medium text-[var(--omni-primary)] hover:bg-[var(--omni-tint)] inline-flex items-center gap-1 cursor-pointer"
                          onClick={() => void navigate(`/service-desk/contacts/${contact.id}`)}
                        >
                          <span>{t('contacts.viewProfile')}</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {editable && (
                        <button
                          type="button"
                          data-testid="btn-edit-contact"
                          className="h-8 px-3 rounded-lg border border-[var(--omni-border)] bg-white hover:bg-[var(--omni-tint)] text-xs font-medium text-[var(--omni-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                          onClick={startEditProfile}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>{t('inbox.editProfile')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <form
                    data-testid="profile-edit-form"
                    className="space-y-2.5"
                    onSubmit={submitContact}
                  >
                    <div>
                      <label htmlFor="inbox-customer360-name" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                        {t('inbox.profileFields.name')}
                      </label>
                      <input id="inbox-customer360-name"
                        value={form.name}
                        type="text"
                        className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                        onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label htmlFor="inbox-customer360-email" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                        {t('inbox.profileFields.email')}
                      </label>
                      <input id="inbox-customer360-email"
                        value={form.email}
                        type="email"
                        className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                        onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label htmlFor="inbox-customer360-phone" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                        {t('inbox.profileFields.phone')}
                      </label>
                      <input id="inbox-customer360-phone"
                        value={form.phone_number}
                        data-testid="profile-input-phone"
                        dir="ltr"
                        type="text"
                        className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                        onChange={(e) => {
                          setPhoneInvalid(false);
                          setForm((p) => ({ ...p, phone_number: e.target.value }));
                        }}
                      />
                      {phoneInvalid && (
                        <p role="alert" className="mt-1 text-[11px] text-red-700">
                          {t('contacts.phoneNeedsCountryCode')}
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="inbox-customer360-gender" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                          {t('inbox.profileFields.gender')}
                        </label>
                        <input id="inbox-customer360-gender"
                          value={form.gender}
                          type="text"
                          className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                          onChange={(e) => setForm((p) => ({ ...p, gender: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label htmlFor="inbox-customer360-age" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                          {t('inbox.profileFields.age')}
                        </label>
                        <input id="inbox-customer360-age"
                          value={form.age}
                          type="text"
                          className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                          onChange={(e) => setForm((p) => ({ ...p, age: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="inbox-customer360-language" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                          {t('inbox.profileFields.language')}
                        </label>
                        <input id="inbox-customer360-language"
                          value={form.preferred_language}
                          type="text"
                          className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                          onChange={(e) =>
                            setForm((p) => ({ ...p, preferred_language: e.target.value }))
                          }
                        />
                      </div>
                      <div>
                        <label htmlFor="inbox-customer360-country" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                          {t('inbox.profileFields.country')}
                        </label>
                        <input id="inbox-customer360-country"
                          value={form.country}
                          type="text"
                          className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                          onChange={(e) => setForm((p) => ({ ...p, country: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor="inbox-customer360-tags" className="block text-[11px] font-medium text-[var(--omni-text-secondary)] mb-0.5">
                        {t('inbox.profileFields.tags')}
                      </label>
                      <input id="inbox-customer360-tags"
                        value={tagsInput}
                        type="text"
                        placeholder="vip, retail"
                        className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                        onChange={(e) => setTagsInput(e.target.value)}
                      />
                    </div>

                    {contactTemplates.length > 0 && (
                      <div className="pt-2 border-t border-[var(--omni-border)]/60">
                        <DynamicCustomFieldsSection
                          value={customAttrsDraft}
                          templates={contactTemplates}
                          onChange={(next) => {
                            setCustomAttrsDraft(next);
                            setCustomAttrsTouched(true);
                          }}
                        />
                      </div>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        data-testid="btn-cancel-edit-contact"
                        className="flex-1 h-8 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                        onClick={() => setIsEditingProfile(false)}
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>{t('common.cancel')}</span>
                      </button>
                      <button
                        type="submit"
                        data-testid="btn-save-contact"
                        className="flex-1 h-8 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Save className="h-3.5 w-3.5" />
                        <span>{t('common.save')}</span>
                      </button>
                    </div>
                  </form>
                )}

                {showMetadata && contact && Object.keys(contact.metadata || {}).length > 0 && (
                  <div className="pt-3 border-t border-[var(--omni-border)] space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-[var(--omni-text-muted)]">
                      {t('inbox.metadataHeading')}
                    </div>
                    <div className="space-y-1 text-xs">
                      {Object.entries(contact.metadata).map(([key, val]) => (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-2 bg-[#F8FAFC] px-2 py-1 rounded"
                        >
                          <span className="text-[var(--omni-text-muted)] truncate">{key}</span>
                          <span className="font-medium text-[var(--omni-text-primary)] truncate">
                            {String(val)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : active360Tab === 'sessions' ? (
              <div data-testid="panel-360-sessions" className="space-y-2.5">
                {tabLoading ? (
                  <div className="py-6 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('common.loading')}
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('inbox.noSessions')}
                  </div>
                ) : (
                  sessions.map((s) => (
                    <button
                      key={s.conversation_id}
                      type="button"
                      className="w-full text-start rounded-xl border border-[var(--omni-border)] p-3 hover:border-[var(--omni-primary)] transition-colors cursor-pointer space-y-1.5"
                      onClick={() => onJumpConversation(s.conversation_id)}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[var(--omni-text-primary)]">
                          #{s.display_id}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--omni-tint)] text-[var(--omni-primary)]">
                          {t(`inbox.statuses.${s.status}`)}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--omni-text-secondary)]">
                        {s.workgroup_name || t('inbox.noWorkgroup')} · {s.messages_count}{' '}
                        {t('inbox.messagesCount')}
                      </div>
                      <div className="text-[10.5px] text-[var(--omni-text-muted)]">
                        {formatDateTime(s.started_at)}
                      </div>
                    </button>
                  ))
                )}
              </div>
            ) : active360Tab === 'attachments' ? (
              <div data-testid="panel-360-attachments" className="space-y-3">
                <div className="flex items-center gap-1 flex-wrap">
                  {(['all', 'image', 'audio', 'video', 'file'] as const).map((ft) => (
                    <button
                      key={ft}
                      type="button"
                      data-testid={`att-filter-${ft}`}
                      className={clsx(
                        'px-2 py-1 rounded-full text-[11px] font-medium border cursor-pointer',
                        attachmentFilter === ft
                          ? 'bg-[var(--omni-tint-strong)] text-[var(--omni-primary)] border-[var(--omni-primary)]/40'
                          : 'bg-white text-[var(--omni-text-secondary)] border-[var(--omni-border)]'
                      )}
                      onClick={() => setAttachmentFilter(ft)}
                    >
                      {t(`inbox.attachmentTypes.${ft}`)}
                    </button>
                  ))}
                </div>

                {tabLoading ? (
                  <div className="py-6 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('common.loading')}
                  </div>
                ) : attachments.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('inbox.noAttachments')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {attachments.map((att) => {
                      const safeHref = safeAttachmentHref(att.data_url);
                      const iconEl = (
                        <span className="h-8 w-8 rounded-lg bg-[var(--omni-tint)] text-[var(--omni-primary)] flex items-center justify-center shrink-0">
                          {att.file_type === 'image' ? (
                            <Image className="h-4 w-4" />
                          ) : att.file_type === 'audio' ? (
                            <Music className="h-4 w-4" />
                          ) : att.file_type === 'video' ? (
                            <Video className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                        </span>
                      );
                      const bodyEl = (
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[var(--omni-text-primary)] truncate">
                            {att.filename}
                          </div>
                          <div className="text-[10.5px] text-[var(--omni-text-muted)]">
                            {formatBytes(att.byte_size)}
                          </div>
                        </div>
                      );
                      return safeHref ? (
                        <a
                          key={att.id}
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-2.5 p-2.5 rounded-xl border border-[var(--omni-border)] hover:border-[var(--omni-primary)] transition-colors"
                        >
                          {iconEl}
                          {bodyEl}
                        </a>
                      ) : (
                        <div
                          key={att.id}
                          className="flex items-center gap-2.5 p-2.5 rounded-xl border border-[var(--omni-border)] opacity-75"
                        >
                          {iconEl}
                          {bodyEl}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div data-testid="panel-360-tickets" className="space-y-3">
                {editable && (
                  <button
                    type="button"
                    data-testid="btn-360-create-ticket"
                    className="w-full h-8 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    onClick={onOpenCreateTicket}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{t('inbox.createTicket')}</span>
                  </button>
                )}

                {tabLoading ? (
                  <div className="py-6 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('common.loading')}
                  </div>
                ) : tickets.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--omni-text-muted)]">
                    {t('inbox.noTickets')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {tickets.map((tkt) => (
                      <div
                        key={tkt.id}
                        data-testid={`ticket-card-${tkt.display_number}`}
                        className="rounded-xl border border-[var(--omni-border)] hover:border-[var(--omni-primary)] p-3 space-y-1.5 cursor-pointer transition-colors"
                        onClick={() => void navigate(`/service-desk/ticketing/${tkt.id}`)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-bold text-[var(--omni-primary)]">
                            #{tkt.display_number}
                          </span>
                          <span
                            className={clsx(
                              'px-2 py-0.5 rounded-full text-[10px] font-semibold border',
                              priorityBadge(tkt.priority)
                            )}
                          >
                            {tkt.priority}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-[var(--omni-text-primary)]">
                          {tkt.subject}
                        </div>
                        <div className="flex items-center justify-between text-[10.5px] text-[var(--omni-text-muted)]">
                          <span>{tkt.category || tkt.status}</span>
                          <span>{formatDate(tkt.created_at)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
