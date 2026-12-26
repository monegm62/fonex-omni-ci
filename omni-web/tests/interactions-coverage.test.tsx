import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { i18n } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';
import { useInboxStore } from '@/stores/inbox.store';
import { useContactsStore } from '@/stores/contacts.store';
import { useFaqStore } from '@/stores/faq.store';
import { ContactsListView } from '@/modules/contacts/ContactsListView';
import { ContactFormModal } from '@/modules/contacts/ContactFormModal';
import { TicketsListView } from '@/modules/tickets/TicketsListView';
import { CreateTicketModal } from '@/modules/inbox/CreateTicketModal';
import { InboxConversationHeader } from '@/modules/inbox/InboxConversationHeader';
import { InboxComposer } from '@/modules/inbox/InboxComposer';
import { InboxCustomer360Panel } from '@/modules/inbox/InboxCustomer360Panel';
import { ChannelCreateView } from '@/modules/channels/ChannelCreateView';
import { ChannelEditView } from '@/modules/channels/ChannelEditView';
import { ChannelsListView } from '@/modules/channels/ChannelsListView';
import { UnifiedInboxView } from '@/modules/inbox/UnifiedInboxView';
import { MonitorInteractionsTab } from '@/modules/monitor/MonitorInteractionsTab';
import { RealtimeMonitorView } from '@/modules/monitor/RealtimeMonitorView';
import { FaqListView } from '@/modules/faq/FaqListView';
import { HomeView } from '@/modules/home/HomeView';
import { WorkspacesHubView } from '@/modules/workspaces/WorkspacesHubView';
import { WhatsappTemplateModal } from '@/modules/inbox/WhatsappTemplateModal';
import { SendEmailModal } from '@/modules/inbox/SendEmailModal';
import { OmniToastContainer } from '@/design-system/OmniToastContainer';
import { AccessDeniedView } from '@/modules/auth/AccessDeniedView';
import { MonitorOverviewCards } from '@/modules/monitor/MonitorOverviewCards';
import { InboxLabelsBar } from '@/modules/inbox/InboxLabelsBar';
import { useUiStore } from '@/stores/ui.store';
import { OmniApiClient } from '@/app/api';

function renderWithRouter(initialPath: string, element: React.ReactElement) {
  const router = createMemoryRouter(
    [
      { path: initialPath, element },
      { path: '/service-desk/contacts/:id', element: <div data-testid="contact-detail-stub" /> },
      { path: '/service-desk/ticketing/new', element: <div data-testid="ticket-new-stub" /> },
      { path: '/service-desk/ticketing/:id', element: <div data-testid="ticket-edit-stub" /> },
      { path: '/service-desk/inbox', element: <div data-testid="inbox-stub" /> },
      { path: '/service-desk/inbox/investigate', element: <div data-testid="investigate-stub" /> },
      { path: '*', element: <div data-testid="catchall-stub" /> },
    ],
    { initialEntries: [initialPath] }
  );
  return render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>
  );
}

describe('Comprehensive UI interaction coverage across Contacts, Tickets, Inbox modals & Monitor', () => {
  let origCreateUrl: typeof URL.createObjectURL;
  let origRevokeUrl: typeof URL.revokeObjectURL;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    origCreateUrl = URL.createObjectURL;
    origRevokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    useAuthStore.setState({
      role: 'admin',
      user: {
        id: 10,
        chatwoot_user_id: 10,
        email: 'admin@demo.local',
        name: 'Admin Demo',
        initials: 'AD',
        role: 'admin',
        preferred_locale: 'en',
        pubsub_token: 'pub-demo',
      },
    });
  });

  afterEach(() => {
    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
    vi.restoreAllMocks();
  });

  it('exercises ContactsListView filters, sorting, export, edit, and pagination', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listContactTags').mockResolvedValue({
      tags: [{ id: 1, name: 'vip', title: 'VIP', slug: 'vip', color: '#0C646E', description: '', contacts_count: 1 }],
    });
    vi.spyOn(api, 'listContacts').mockResolvedValue({
      contacts: [
        {
          id: 55,
          name: 'Nadia Karim',
          initials: 'NK',
          email: 'nadia@example.test',
          phone_number: '+15550101055',
          location: 'Cairo',
          country: 'Egypt',
          gender: 'Female',
          age: 29,
          preferred_language: 'ar',
          tags: ['vip'],
          custom_attributes: {},
          last_activity_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      meta: { total: 50, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'exportContacts').mockResolvedValue({
      blob: new Blob(['csv']),
      filename: 'contacts.csv',
      contentType: 'text/csv',
      truncated: false,
      limit: 10000,
      total: 1,
    });
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    const updSpy = vi.spyOn(api, 'updateContact').mockResolvedValue({
      contact: {
        id: 55,
        name: 'Nadia Edited',
        initials: 'NE',
        email: 'nadia@example.test',
        phone_number: '+15550101055',
        location: 'Cairo',
        country: 'Egypt',
        gender: 'Female',
        age: 29,
        preferred_language: 'ar',
        tags: ['vip'],
        custom_attributes: {},
        last_activity_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });

    const { unmount } = renderWithRouter('/service-desk/contacts', <ContactsListView />);
    await waitFor(() => expect(screen.getByTestId('contact-row-55')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('btn-toggle-contact-filters'));
    fireEvent.change(screen.getByTestId('contact-filter-q'), { target: { value: 'Nadia' } });
    fireEvent.change(screen.getByTestId('contact-filter-tag'), { target: { value: 'vip' } });
    fireEvent.click(screen.getByTestId('btn-apply-contact-filters'));
    const resetBtn = screen.getByTestId('contact-filter-panel').querySelector('button[type="button"]');
    if (resetBtn) fireEvent.click(resetBtn);

    fireEvent.click(screen.getByTestId('contacts-sort-name'));
    fireEvent.click(screen.getByTestId('contacts-sort-phone'));
    fireEvent.click(screen.getByTestId('contacts-sort-last-seen'));

    fireEvent.click(screen.getByTestId('btn-contacts-more'));
    fireEvent.click(screen.getByTestId('btn-export-contacts-csv'));
    fireEvent.click(screen.getByTestId('btn-contacts-more'));
    fireEvent.click(screen.getByTestId('btn-export-contacts-xlsx'));

    fireEvent.click(screen.getByTestId('contact-edit-55'));
    await waitFor(() => expect(screen.getByTestId('contact-input-name')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('contact-input-name'), { target: { value: 'Nadia Edited' } });
    fireEvent.click(screen.getByTestId('btn-save-contact-modal'));
    await waitFor(() => expect(updSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByText('Next'));
    await waitFor(() => expect(useContactsStore.getState().page).toBe(1));
    unmount();
  });

  it('exercises ContactFormModal every input field and CreateTicketModal every input field', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    vi.spyOn(api, 'listConversationSessions').mockResolvedValue({ sessions: [] });
    vi.spyOn(api, 'listConversationAttachments').mockResolvedValue({ attachments: [] });
    vi.spyOn(api, 'listTickets').mockResolvedValue({ tickets: [], meta: { total: 0, page: 1, per_page: 25 } });
    vi.spyOn(api, 'listContactTags').mockResolvedValue({ tags: [] });

    const onContactSubmit = vi.fn();
    const onContactClose = vi.fn();
    const cf = render(
      <I18nextProvider i18n={i18n}>
        <ContactFormModal onClose={onContactClose} onSubmit={onContactSubmit} />
      </I18nextProvider>
    );
    const modal = screen.getByTestId('contact-form-modal');
    const allInputs = modal.querySelectorAll('input');
    allInputs.forEach((inp) => {
      const phone = inp.dataset.testid === 'contact-input-phone';
      fireEvent.change(inp, { target: { value: phone ? '+15550101055' : inp.type === 'email' ? 'a@b.test' : 'Val' } });
    });
    fireEvent.click(screen.getByTestId('btn-save-contact-modal'));
    expect(onContactSubmit).toHaveBeenCalled();
    cf.unmount();

    const onTicketSubmit = vi.fn();
    const onTicketClose = vi.fn();
    const ct = render(
      <I18nextProvider i18n={i18n}>
        <CreateTicketModal resolveOnSubmit onClose={onTicketClose} onSubmit={onTicketSubmit} />
      </I18nextProvider>
    );
    const tModal = screen.getByTestId('create-ticket-modal');
    fireEvent.change(screen.getByTestId('ticket-subject-input'), { target: { value: 'Refund' } });
    // The description is the formatted text editor now.
    const description = tModal.querySelector<HTMLElement>('[role="textbox"]')!;
    description.innerHTML = '<p>Detailed description</p>';
    fireEvent.input(description);
    tModal.querySelectorAll('select').forEach((sel) => {
      if (sel.options[0]) fireEvent.change(sel, { target: { value: sel.options[0].value } });
    });
    tModal.querySelectorAll('input[type="text"], input[type="datetime-local"]').forEach((inp) => {
      if ((inp as HTMLInputElement).dataset.testid !== 'ticket-subject-input') {
        fireEvent.change(inp, {
          target: { value: (inp as HTMLInputElement).type === 'datetime-local' ? '2026-12-20T10:00' : 'billing' },
        });
      }
    });
    tModal.querySelectorAll('button.h-6.w-6').forEach((b) => fireEvent.click(b));
    fireEvent.submit(tModal.querySelector('form')!);
    expect(onTicketSubmit).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Refund' }));
    ct.unmount();
  });

  it('exercises TicketsListView quick filter, drawer selects, delete saved filter, reset, export xlsx, and pagination', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockResolvedValue({
      types: ['problem', 'task'],
      priorities: ['low', 'medium', 'high', 'urgent'],
      statuses: ['open', 'in_progress', 'pending', 'resolved', 'closed'],
      channels: [{ inbox_id: 1, name: 'Webchat', channel_kind: 'webchat' }],
      workgroups: [{ id: 3, name: 'Support', member_user_ids: [10] }],
      assignees: [{ id: 10, name: 'Admin Demo', initials: 'AD', workgroup_ids: [3], inbox_ids: [1] }],
      custom_field_templates: [],
    });
    vi.spyOn(api, 'listTicketSavedFilters').mockResolvedValue({
      presets: [],
      saved_filters: [
        { id: 7, name: 'Urgent', is_shared: true, filters: { priority: 'urgent' }, created_by_user_id: 10, can_edit: true, created_at: '', updated_at: '' },
      ],
    });
    vi.spyOn(api, 'deleteTicketSavedFilter').mockResolvedValue(undefined);
    vi.spyOn(api, 'listTickets').mockResolvedValue({
      tickets: [],
      meta: { total: 50, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'exportTickets').mockResolvedValue({
      blob: new Blob(['xlsx']),
      filename: 'tickets.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      truncated: false,
      limit: 10000,
      total: 50,
    });

    const { unmount } = renderWithRouter('/service-desk/ticketing', <TicketsListView />);
    await waitFor(() => expect(screen.getByTestId('tickets-quick-filter-select')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('tickets-quick-filter-select'), {
      target: { value: 'preset:overdue' },
    });
    fireEvent.change(screen.getByTestId('tickets-quick-filter-select'), {
      target: { value: 'saved:7' },
    });

    fireEvent.click(screen.getByTestId('btn-open-ticket-filters'));
    fireEvent.change(screen.getByTestId('ticket-filter-q'), { target: { value: 'delay' } });
    fireEvent.change(screen.getByTestId('ticket-filter-type'), { target: { value: 'problem' } });
    fireEvent.change(screen.getByTestId('ticket-filter-priority'), { target: { value: 'urgent' } });
    fireEvent.change(screen.getByTestId('ticket-filter-status'), { target: { value: 'open' } });
    fireEvent.change(screen.getByTestId('ticket-filter-wg'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('ticket-filter-assignee'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('ticket-filter-channel'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('checkbox-share-filter'));
    fireEvent.click(screen.getByTestId('btn-delete-saved-filter-7'));
    fireEvent.click(screen.getByTestId('btn-apply-ticket-filters'));

    fireEvent.click(screen.getByTestId('btn-reset-ticket-filters'));
    fireEvent.click(screen.getByTestId('btn-export-tickets'));
    fireEvent.click(screen.getByTestId('btn-export-tickets-xlsx'));
    fireEvent.click(screen.getByText('Next'));
    unmount();
  });

  it('exercises MonitorInteractionsTab all filters, pagination, and store setters', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listMonitorInteractions').mockResolvedValue({
      interactions: [],
      meta: { total: 50, page: 1, per_page: 25, computed_at: new Date().toISOString(), filtered_by_assigned: false },
    });
    useMonitorStore.setState({
      channels: [{ id: 1, inbox_id: 1, channel_kind: 'webchat', name: 'Web', tag: 'Web', brand_label: '', enabled: true, connection_status: 'connected', last_error: null, banner_url: null, website_token: 'w', created_at: '', updated_at: '' }],
      labels: [{ id: 1, title: 'VIP', slug: 'vip', color: '#0C646E', position: 1 }],
      catalogWorkgroups: [{ id: 1, name: 'WG1', description: '', priority: 1, allow_agent_readiness: true, routing_strategy: 'least_busy', max_concurrent_conversations: 5, handover_timeout_sec: 60, chatwoot_team_id: 1, members_count: 1, inbox_ids: [1] }],
      catalogMembers: [{ user_id: 10, name: 'Admin', email: 'a@b.c', role: 'admin', initials: 'AD' }],
      interactionsTotal: 50,
      interactionsPage: 1,
      interactionsPerPage: 25,
    });

    const { unmount } = renderWithRouter(
      '/supervisor/realtime-monitor',
      <MonitorInteractionsTab onRequestResolve={vi.fn()} onRequestTransfer={vi.fn()} />
    );

    fireEvent.change(screen.getByTestId('int-filter-media'), { target: { value: 'webchat' } });
    fireEvent.change(screen.getByTestId('int-filter-channel'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('int-filter-group'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('int-filter-member'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('int-filter-status'), { target: { value: 'active' } });
    fireEvent.change(screen.getByTestId('int-filter-label'), { target: { value: 'vip' } });
    fireEvent.click(screen.getByTestId('int-sort-last_activity_at'));
    fireEvent.click(screen.getByTestId('int-page-next'));
    unmount();

    // Exercise store reset methods
    useInboxStore.getState().reset();
    useContactsStore.getState().reset();
    useFaqStore.getState().reset();
    useMonitorStore.getState().reset();
  });

  it('exercises InboxConversationHeader, InboxComposer, and InboxCustomer360Panel controls', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    vi.spyOn(api, 'listConversationSessions').mockResolvedValue({ sessions: [] });
    vi.spyOn(api, 'listConversationAttachments').mockResolvedValue({ attachments: [] });
    vi.spyOn(api, 'listTickets').mockResolvedValue({ tickets: [], meta: { total: 0, page: 1, per_page: 25 } });

    useInboxStore.setState({
      mode: 'live',
      cannedResponses: [{ id: 1, short_code: 'hi', content: 'Hello!', created_at: '', updated_at: '' }],
      labels: [{ id: 1, title: 'VIP', slug: 'vip', color: '#0C646E', position: 1 }],
      activeConversation: {
        id: 10,
        display_id: 1010,
        status: 'open',
        snoozed_until: null,
        channel_kind: 'webchat',
        channel: { id: 1, name: 'Webchat', kind: 'webchat', tag: 'Webchat' },
        inbox_id: 1,
        inbox_name: 'Webchat',
        unread_count: 0,
        assignee: { id: 10, name: 'Admin Demo', initials: 'AD', email: 'admin@demo.local' },
        workgroup: { id: 1, name: 'Support' },
        contact: {
          id: 55,
          name: 'Nadia Karim',
          email: 'nadia@example.test',
          phone_number: '+15550101055',
          initials: 'NK',
          gender: 'Female',
          age: '29',
          preferred_language: 'en',
          country: 'Egypt',
          tags: ['vip'],
          custom_attributes: {},
        },
        labels: ['vip'],
        social_comments: [],
        can_write: true,
        can_join: false,
        can_reply: true,
        can_whisper: true,
        can_internal_note: true,
        whatsapp_window_open: true,
        whatsapp_window_expires_at: null,
        last_activity_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        sessions: [{ id: 10, display_id: 1010, status: 'open', inbox_name: 'Webchat', created_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }],
        attachments: [{ id: 1, message_id: 1, file_type: 'file', data_url: '/files/a.pdf', filename: 'a.pdf', content_type: 'application/pdf', created_at: new Date().toISOString() }],
        tickets: [{ id: 1, display_number: 'TKT-1', subject: 'Help', description_html: '<p>Hi</p>', status: 'open', priority: 'high', category: null, tags: [], conversation_id: 10, contact_id: 55, contact_name: 'Nadia', assignee_id: null, assignee_name: null, workgroup_id: null, attachments: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() }],
      } as never,
    });

    const headerCallbacks = {
      onJoin: vi.fn(),
      onOpenTransfer: vi.fn(),
      onSnooze: vi.fn(),
      onUnsnooze: vi.fn(),
      onResolve: vi.fn(),
      onResolveWithTicket: vi.fn(),
      onReopen: vi.fn(),
      onExport: vi.fn(),
      onOpenTroubleshoot: vi.fn(),
      onOpenFlowsAudit: vi.fn(),
      onOpenCreateTicket: vi.fn(),
    };

    const h = render(
      <I18nextProvider i18n={i18n}>
        <InboxConversationHeader {...headerCallbacks} />
      </I18nextProvider>
    );
    fireEvent.click(screen.getByTestId('btn-conv-more'));
    const moreMenu = screen.getByTestId('conv-more-menu');
    moreMenu.querySelectorAll('button').forEach((btn) => fireEvent.click(btn));
    fireEvent.click(screen.getByTestId('btn-resolve-dropdown'));
    const resMenu = screen.getByTestId('resolve-dropdown-menu');
    resMenu.querySelectorAll('button').forEach((btn) => fireEvent.click(btn));
    h.unmount();

    // Also cover snoozed (unsnooze), resolved (reopen), and unassigned (join) header states
    useInboxStore.setState({
      activeConversation: {
        ...useInboxStore.getState().activeConversation!,
        status: 'snoozed',
        can_join: true,
      },
    });
    const h2 = render(
      <I18nextProvider i18n={i18n}>
        <InboxConversationHeader {...headerCallbacks} />
      </I18nextProvider>
    );
    fireEvent.click(screen.getByTestId('btn-unsnooze'));
    fireEvent.click(screen.getByTestId('btn-join-conversation'));
    h2.unmount();

    useInboxStore.setState({
      activeConversation: {
        ...useInboxStore.getState().activeConversation!,
        status: 'resolved',
        can_join: false,
      },
    });
    const h3 = render(
      <I18nextProvider i18n={i18n}>
        <InboxConversationHeader {...headerCallbacks} />
      </I18nextProvider>
    );
    const reopenBtn = screen.queryByTestId('btn-reopen');
    if (reopenBtn) fireEvent.click(reopenBtn);
    h3.unmount();

    // Restore open conversation for composer + 360 tests
    useInboxStore.setState({
      activeConversation: {
        ...useInboxStore.getState().activeConversation!,
        status: 'open',
      },
    });

    const onSend = vi.fn();
    const comp = render(
      <I18nextProvider i18n={i18n}>
        <InboxComposer
          onSend={onSend}
          onJoin={vi.fn()}
          onUpdateLabels={vi.fn()}
          onOpenTemplate={vi.fn()}
          onOpenCannedManager={vi.fn()}
        />
      </I18nextProvider>
    );
    fireEvent.click(screen.getByTestId('composer-tab-whisper'));
    fireEvent.click(screen.getByTestId('composer-tab-note'));
    fireEvent.click(screen.getByTestId('composer-tab-message'));
    const textarea = screen.getByTestId('composer-textarea');
    fireEvent.change(textarea, { target: { value: '/hi' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.click(screen.getByTestId('composer-emoji-btn'));
    const emojiChoice = comp.container.querySelector('button[title="😊"], button');
    if (emojiChoice) {
      comp.container.querySelectorAll('button').forEach((b) => {
        if (b.textContent === '😊') fireEvent.click(b);
      });
    }
    const labelToggle = screen.queryByTestId('composer-labels-btn');
    if (labelToggle) {
      fireEvent.click(labelToggle);
      comp.container.querySelectorAll('button').forEach((b) => {
        if (b.textContent?.includes('VIP')) fireEvent.click(b);
      });
    }
    const fileInput = comp.container.querySelector('input[type="file"]');
    if (fileInput) {
      fireEvent.change(fileInput, {
        target: { files: [new File(['hello'], 'doc.txt', { type: 'text/plain' })] },
      });
      const removeBtns = comp.container.querySelectorAll('button');
      removeBtns.forEach((b) => {
        if (b.className.includes('hover:text-red')) fireEvent.click(b);
      });
    }
    fireEvent.click(screen.getByTestId('composer-canned-btn'));
    fireEvent.change(textarea, { target: { value: 'Hello customer' } });
    fireEvent.click(screen.getByTestId('composer-send-btn'));
    expect(onSend).toHaveBeenCalled();
    comp.unmount();

    const onSaveContact = vi.fn();
    const p360 = renderWithRouter(
      '/service-desk/inbox',
      <InboxCustomer360Panel
        onSaveContact={onSaveContact}
        onJumpConversation={vi.fn()}
        onOpenCreateTicket={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('btn-edit-contact'));
    const form = p360.container.querySelector('form');
    if (form) {
      form.querySelectorAll('input').forEach((inp) => {
        const phone = inp.dataset.testid === 'profile-input-phone';
        fireEvent.change(inp, { target: { value: phone ? '+15550101055' : inp.type === 'email' ? 'x@y.test' : 'Val' } });
      });
      fireEvent.submit(form);
    }
    expect(onSaveContact).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('tab-360-sessions'));
    fireEvent.click(screen.getByTestId('tab-360-attachments'));
    fireEvent.click(screen.getByTestId('tab-360-tickets'));
    fireEvent.click(screen.getByTestId('tab-360-profile'));
    fireEvent.click(screen.getByTestId('btn-collapse-360'));
    p360.unmount();
  });

  it('exercises ChannelCreateView and ChannelEditView form inputs across Webchat, WhatsApp, and Email', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'createChannel').mockResolvedValue({ channel: { id: 99 } as never });
    vi.spyOn(api, 'updateChannel').mockResolvedValue({ channel: { id: 1 } as never });

    for (const kind of ['whatsapp_cloud', 'email', 'facebook_messenger', 'instagram_dm', 'facebook_comments']) {
      const router = createMemoryRouter(
        [
          { path: '/setup/channels/new/:kind', element: <ChannelCreateView /> },
          { path: '/setup/channels/:id/edit', element: <div /> },
          { path: '/setup/channels', element: <div /> },
        ],
        { initialEntries: [`/setup/channels/new/${kind}`] }
      );
      const r = render(
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      );
      r.container.querySelectorAll('input').forEach((inp) => {
        if (inp.type === 'checkbox') fireEvent.click(inp);
        else if (inp.type === 'number') fireEvent.change(inp, { target: { value: '587' } });
        else fireEvent.change(inp, { target: { value: 'TestVal' } });
      });
      r.container.querySelectorAll('select').forEach((sel) => {
        if (sel.options[0]) fireEvent.change(sel, { target: { value: sel.options[0].value } });
      });
      r.unmount();
    }

    vi.spyOn(api, 'getChannel').mockResolvedValue({
      channel: {
        id: 1,
        inbox_id: 10,
        channel_kind: 'webchat',
        name: 'Acme Webchat',
        tag: 'Acme_Webchat',
        brand_label: 'Acme',
        enabled: true,
        connection_status: 'connected',
        last_error: null,
        banner_url: null,
        website_token: 'wt-1',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        settings: {
          theme_color: '#0C646E',
          header_title: 'Support',
          header_subtitle: 'Online',
          welcome_message: 'Hi!',
          allowed_domains: ['example.test'],
          prechat_enabled: true,
          prechat_fields: [],
          auto_open_sec: 0,
        },
        deploy: { script_tag: '<script></script>', preview_url: '/app/setup/channels/1/preview' },
      } as never,
    });

    const editRouter = createMemoryRouter(
      [
        { path: '/setup/channels/:id/edit', element: <ChannelEditView /> },
        { path: '/setup/channels', element: <div /> },
      ],
      { initialEntries: ['/setup/channels/1/edit'] }
    );
    const eView = render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={editRouter} />
      </I18nextProvider>
    );
    await waitFor(() => expect(eView.container.textContent).toContain('Acme Webchat'));
    fireEvent.click(screen.getByTestId('webchat-tab-settings'));
    for (const acc of [
      'accordion-appearance',
      'accordion-position',
      'accordion-security',
      'accordion-advanced',
      'accordion-deploy',
    ]) {
      const btn = screen.queryByTestId(acc);
      if (btn) fireEvent.click(btn);
      eView.container.querySelectorAll('input, textarea, select').forEach((el) => {
        if (el instanceof HTMLInputElement) {
          if (el.type === 'checkbox') fireEvent.click(el);
          else if (el.type === 'color') fireEvent.change(el, { target: { value: '#1AB296' } });
          else if (el.type === 'number') fireEvent.change(el, { target: { value: '5' } });
          else if (el.type !== 'file') fireEvent.change(el, { target: { value: 'Updated' } });
        } else if (el instanceof HTMLTextAreaElement) {
          fireEvent.change(el, { target: { value: 'Updated text' } });
        } else if (el instanceof HTMLSelectElement && el.options[0]) {
          fireEvent.change(el, { target: { value: el.options[0].value } });
        }
      });
    }
    fireEvent.click(screen.getByTestId('channel-edit-save'));
    eView.unmount();

    // Exercise remaining OmniApiClient methods
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: true, id: 1, ticket: { id: 1 }, canned_response: { id: 1 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    const client = new OmniApiClient({ getToken: () => 'tok', getWorkspaceId: () => 1 });
    await client.deleteChannel(1);
    await client.syncWhatsappTemplates(1);
    await client.replySocialComment(2, 'Thanks');
    await client.replySocialCommentDm(2, 'DM');
    await client.toggleHideSocialComment(2, true);
    await client.deleteSocialComment(2);
    await client.createRoutingRule({ match_field: 'channel', match_value: 'webchat' } as never);
    await client.deleteRoutingRule(2);
    await client.listQueueEntries();
    await client.transferConversation(1, { target_type: 'agent', target_id: 2 });
    await client.snoozeConversation(1, new Date().toISOString());
    await client.unsnoozeConversation(1);
    await client.reopenConversation(1);
    await client.updateConversationLabels(1, ['vip']);
    await client.startOutboundWhatsappTemplate({ inbox_id: 1, phone_number: '+15550101001', template_name: 'hi', language: 'en' } as never);
    await client.exportConversationTranscript(1, 'txt', false);
    await client.createTicket({ subject: 'Test', description_html: '<p>Hi</p>', priority: 'high' });
    await client.addTicketAttachments(1, [new File(['a'], 'a.txt', { type: 'text/plain' })]);
    await client.deleteTicketAttachment(1, 2);
    await client.createCannedResponse({ short_code: 'hi', content: 'Hello' });
    await client.updateCannedResponse(1, { short_code: 'hi2', content: 'Hello2' });
    await client.deleteCannedResponse(1);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('exercises UnifiedInboxView actions, ChannelsListView controls, and ChannelEditView non-webchat kinds', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    vi.spyOn(api, 'listWorkgroups').mockResolvedValue({
      workgroups: [{ id: 1, name: 'Support', description: '', priority: 1, allow_agent_readiness: true, routing_strategy: 'least_busy', max_concurrent_conversations: 5, handover_timeout_sec: 60, chatwoot_team_id: 1, members_count: 1, inbox_ids: [1] }],
      total: 1,
      filtered_by_assigned: false,
    });
    vi.spyOn(api, 'listTransferAgents').mockResolvedValue({
      agents: [{ user_id: 10, name: 'Admin Demo', role: 'admin', initials: 'AD' }],
    });
    vi.spyOn(api, 'listCannedResponses').mockResolvedValue({
      canned_responses: [{ id: 1, short_code: 'hi', content: 'Hello!', created_at: '', updated_at: '' }],
    });
    vi.spyOn(api, 'getLivechatSettings').mockResolvedValue({
      livechat_settings: {
        agent_disconnect_timeout_sec: 120,
        livechat_history_duration_min: 1440,
        filter_by_assigned_workgroup: false,
        show_all_filters: true,
        show_metadata: true,
        show_aggregated_sessions: true,
        default_handover_timeout_sec: 60,
      },
      not_ready_reasons: [],
      labels: [{ id: 1, title: 'VIP', slug: 'vip', color: '#0C646E', position: 1 }],
    });
    vi.spyOn(api, 'listChannels').mockResolvedValue({
      channels: [
        {
          id: 1,
          inbox_id: 10,
          channel_kind: 'webchat',
          name: 'Acme Webchat',
          tag: 'Acme_Webchat',
          brand_label: 'Acme',
          enabled: true,
          connection_status: 'connected',
          last_error: null,
          banner_url: null,
          website_token: 'wt-1',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      meta: { total: 1, page: 1, per_page: 25 },
      limits: {
        webchat: { current: 1, max: 5, available: true },
        whatsapp_cloud: { current: 0, max: 5, available: true },
        email_smtp_imap: { current: 0, max: 5, available: true },
      } as never,
    });
    vi.spyOn(api, 'listInboxConversations').mockResolvedValue({
      conversations: [
        {
          id: 10,
          display_id: 1010,
          status: 'open',
          snoozed_until: null,
          channel: { id: 1, name: 'Webchat', kind: 'webchat', tag: 'Webchat' },
          inbox_id: 10,
          unread_count: 0,
          assignee: { id: 10, name: 'Admin Demo', initials: 'AD', email: 'admin@demo.local' },
          workgroup: { id: 1, name: 'Support' },
          contact: { id: 55, name: 'Nadia Karim', email: 'nadia@example.test', phone_number: '+15550101055', initials: 'NK' },
          labels: [{ slug: 'vip', title: 'VIP', color: '#0C646E' }],
          last_message_preview: 'Hi',
          last_activity_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          can_write: true,
          can_join: false,
        } as never,
      ],
      meta: { total: 1, page: 1, per_page: 25, scope_counts: { my_assigned: 1, my_unassigned: 0, all: 1, snoozed: 0, resolved: 0 } },
    } as never);
    const fullConv = {
      id: 10,
      display_id: 1010,
      status: 'open',
      snoozed_until: null,
      channel: { id: 1, name: 'Webchat', kind: 'webchat', tag: 'Webchat' },
      inbox_id: 10,
      unread_count: 0,
      assignee: { id: 10, name: 'Admin Demo', initials: 'AD', email: 'admin@demo.local' },
      workgroup: { id: 1, name: 'Support' },
      contact: {
        id: 55,
        name: 'Nadia Karim',
        email: 'nadia@example.test',
        phone_number: '+15550101055',
        initials: 'NK',
        tags: ['vip'],
        custom_attributes: {},
      },
      labels: [{ slug: 'vip', title: 'VIP', color: '#0C646E' }],
      social_comments: [],
      can_write: true,
      can_join: false,
      can_reply: true,
      can_whisper: true,
      can_internal_note: true,
      whatsapp_window_open: true,
      whatsapp_window_expires_at: null,
      last_activity_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    };
    vi.spyOn(api, 'getInboxConversation').mockResolvedValue({
      conversation: fullConv as never,
      messages: [],
      events: [],
    });
    vi.spyOn(api, 'markConversationRead').mockResolvedValue(undefined as never);
    const sampleEv = { id: 91, event_type: 'transferred', occurred_at: new Date().toISOString(), actor_name: 'Admin', payload: {} };
    vi.spyOn(api, 'transferConversation').mockResolvedValue({ conversation: fullConv, event: sampleEv } as never);
    vi.spyOn(api, 'snoozeConversation').mockResolvedValue({ conversation: { ...fullConv, status: 'snoozed' }, event: sampleEv } as never);
    vi.spyOn(api, 'unsnoozeConversation').mockResolvedValue({ conversation: fullConv, event: sampleEv } as never);
    vi.spyOn(api, 'resolveConversation').mockResolvedValue({ conversation: { ...fullConv, status: 'resolved' }, event: sampleEv } as never);
    vi.spyOn(api, 'reopenConversation').mockResolvedValue({ conversation: fullConv, event: sampleEv } as never);
    vi.spyOn(api, 'exportConversationTranscript').mockResolvedValue({
      blob: new Blob(['transcript']),
      filename: 'transcript.txt',
      contentType: 'text/plain',
    } as never);
    vi.spyOn(api, 'updateConversationLabels').mockResolvedValue({ labels: ['vip'] } as never);

    const inboxRender = renderWithRouter('/service-desk/inbox', <UnifiedInboxView inboxMode="live" />);
    await waitFor(() => expect(screen.getByTestId('btn-open-transfer')).toBeInTheDocument());

    // Transfer modal open -> select -> submit
    fireEvent.click(screen.getByTestId('btn-open-transfer'));
    await waitFor(() => expect(screen.getByTestId('transfer-agent-10')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('transfer-agent-10'));
    fireEvent.click(screen.getByTestId('btn-confirm-transfer'));

    // Canned modal open -> insert -> close
    fireEvent.click(screen.getByTestId('composer-canned-btn'));
    await waitFor(() => expect(screen.getByTestId('canned-responses-modal')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Hello!'));

    // Snooze menu + export + resolve + create ticket modal + labels + search
    const snoozeBtn = screen.queryByTestId('btn-snooze-menu');
    if (snoozeBtn) {
      fireEvent.click(snoozeBtn);
      const snoozeMenu = screen.queryByTestId('snooze-dropdown-menu');
      if (snoozeMenu) {
        snoozeMenu.querySelectorAll('button').forEach((b) => fireEvent.click(b));
        const dt = snoozeMenu.querySelector('input[type="datetime-local"]');
        if (dt) fireEvent.change(dt, { target: { value: '2026-12-20T10:00' } });
      }
    }
    fireEvent.click(screen.getByTestId('btn-conv-more'));
    const more = screen.queryByTestId('conv-more-menu');
    if (more) {
      const cb = more.querySelector('input[type="checkbox"]');
      if (cb) fireEvent.click(cb);
      more.querySelectorAll('button').forEach((b) => fireEvent.click(b));
    }
    const resolveBtn = screen.queryByTestId('btn-resolve') ?? screen.queryByTestId('btn-resolve-dropdown');
    if (resolveBtn) fireEvent.click(resolveBtn);
    const searchInp = screen.queryByTestId('inbox-search-input');
    if (searchInp) fireEvent.change(searchInp, { target: { value: 'Nadia' } });
    inboxRender.container.querySelectorAll('aside select').forEach((sel) => {
      if (sel instanceof HTMLSelectElement && sel.options.length > 1) {
        fireEvent.change(sel, { target: { value: sel.options[1].value } });
      }
    });
    inboxRender.unmount();

    // HomeView & WorkspacesHubView buttons
    useAuthStore.setState({
      workspaces: [
        { id: 1, name: 'Acme Workspace', logo_url: null, website: null, default_locale: 'en', timezone: 'UTC' },
      ],
      activeWorkspace: { id: 1, name: 'Acme Workspace', logo_url: null, website: null, default_locale: 'en', timezone: 'UTC' },
    });
    const homeR = renderWithRouter('/home', <HomeView />);
    homeR.container.querySelectorAll('button').forEach((b) => fireEvent.click(b));
    homeR.unmount();

    const wsR = renderWithRouter('/workspaces', <WorkspacesHubView />);
    wsR.container.querySelectorAll('button').forEach((b) => fireEvent.click(b));
    wsR.unmount();

    // FaqListView search, reset, modals close, pagination
    vi.spyOn(api, 'listFaqs').mockResolvedValue({
      faqs: [{ id: 9, language: 'en', title: 'Hours', answer: '9-5', category: '', position: 0, active: true, created_at: '', updated_at: '' }],
      languages: ['en', 'ar'],
      counts_by_language: { en: 1, ar: 0 },
      meta: { total: 50, page: 1, per_page: 25 },
    });
    const faqR = renderWithRouter('/service-desk/faq', <FaqListView />);
    await waitFor(() => expect(screen.getByTestId('faq-filter-title')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('faq-filter-title'), { target: { value: 'Hours' } });
    fireEvent.click(screen.getByTestId('btn-faq-apply'));
    fireEvent.click(screen.getByTestId('btn-faq-reset'));
    fireEvent.click(screen.getByTestId('btn-new-faq'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('btn-import-faqs'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('faq-delete-9'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByText('Next'));
    faqR.unmount();

    // RealtimeMonitorView live tooltip hover/focus + modal cancel paths
    vi.spyOn(api, 'getMonitorOverview').mockResolvedValue({
      overview: { all: 1, with_operator: 0, queued: 0, pending: 0, active: 1, snoozed: 0, resolved: 0 },
      meta: { computed_at: new Date().toISOString(), day_start_at: '', timezone: 'UTC', cached: false, filtered_by_assigned: false, cadence: { cron_poll_interval_sec: 5, sweeper_queue: 'monitors_live', sweepers: {} } },
    });
    vi.spyOn(api, 'listMonitorWorkgroups').mockResolvedValue({
      workgroups: [],
      meta: { total: 0, computed_at: new Date().toISOString(), filtered_by_assigned: false },
    });
    vi.spyOn(api, 'listMonitorMembers').mockResolvedValue({
      members: [],
      meta: { total: 0, computed_at: new Date().toISOString(), filtered_by_assigned: false },
    });
    vi.spyOn(api, 'listMonitorInteractions').mockResolvedValue({
      interactions: [],
      meta: { total: 0, page: 1, per_page: 25, computed_at: new Date().toISOString(), filtered_by_assigned: false },
    });
    const monR = renderWithRouter('/supervisor/realtime-monitor', <RealtimeMonitorView />);
    await waitFor(() => expect(screen.getByTestId('monitor-live-indicator')).toBeInTheDocument());
    const liveInd = screen.getByTestId('monitor-live-indicator');
    fireEvent.mouseEnter(liveInd.parentElement!);
    fireEvent.mouseLeave(liveInd.parentElement!);
    fireEvent.focus(liveInd);
    fireEvent.blur(liveInd);
    fireEvent.click(screen.getByTestId('monitor-tab-interactions'));
    monR.unmount();

    // ChannelsListView buttons & deploy modal
    const chRender = renderWithRouter('/setup/channels', <ChannelsListView />);
    await waitFor(() => expect(chRender.container.textContent).toContain('Acme Webchat'));
    chRender.container.querySelectorAll('input').forEach((inp) => {
      if (inp.type !== 'checkbox') fireEvent.change(inp, { target: { value: 'Acme' } });
    });
    chRender.container.querySelectorAll('select').forEach((sel) => {
      if (sel.options[0]) fireEvent.change(sel, { target: { value: sel.options[0].value } });
    });
    chRender.unmount();

    // ChannelEditView for whatsapp_cloud & email & facebook_comments (with comment moderation)
    for (const chKind of ['whatsapp_cloud', 'email', 'facebook_comments'] as const) {
      vi.spyOn(api, 'getChannel').mockResolvedValue({
        channel: {
          id: 2,
          inbox_id: 20,
          channel_kind: chKind,
          name: `Test ${chKind}`,
          tag: `Test_${chKind}`,
          brand_label: 'Acme',
          enabled: true,
          connection_status: 'connected',
          last_error: null,
          banner_url: 'https://example.test/b.png',
          website_token: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          channel_details: { website_url: 'https://example.test' },
        } as never,
      });
      vi.spyOn(api, 'listChannelComments').mockResolvedValue({
        comments: [
          {
            id: 50,
            author_name: 'Ali',
            body: 'Great product!',
            post_url: 'https://example.test/post/1',
            hidden: false,
            replied: false,
            created_at: new Date().toISOString(),
          } as never,
        ],
      });
      vi.spyOn(api, 'replySocialComment').mockResolvedValue({ comment: { id: 50 } } as never);
      vi.spyOn(api, 'replySocialCommentDm').mockResolvedValue({ comment: { id: 50 } } as never);
      vi.spyOn(api, 'toggleHideSocialComment').mockResolvedValue({ comment: { id: 50, hidden: true } } as never);
      vi.spyOn(api, 'deleteSocialComment').mockResolvedValue(undefined as never);
      vi.spyOn(api, 'syncWhatsappTemplates').mockResolvedValue({ synced: 2 } as never);
      vi.spyOn(api, 'deleteChannel').mockResolvedValue(undefined as never);

      const editR = createMemoryRouter(
        [
          { path: '/setup/channels/:id/edit', element: <ChannelEditView /> },
          { path: '/setup/channels', element: <div /> },
        ],
        { initialEntries: ['/setup/channels/2/edit'] }
      );
      const ev = render(
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={editR} />
        </I18nextProvider>
      );
      await waitFor(() => expect(ev.container.textContent).toContain(`Test ${chKind}`));
      ev.container.querySelectorAll('input').forEach((inp) => {
        if (inp.type === 'checkbox') fireEvent.click(inp);
        else if (inp.type !== 'file') fireEvent.change(inp, { target: { value: 'NewVal' } });
      });
      const removeBanner = screen.queryByTestId('remove-banner-btn');
      if (removeBanner) fireEvent.click(removeBanner);
      const syncBtn = screen.queryByTestId('sync-wa-templates-btn');
      if (syncBtn) fireEvent.click(syncBtn);
      const commentsPanel = screen.queryByTestId('social-comments-panel');
      if (commentsPanel) {
        commentsPanel.querySelectorAll('input').forEach((inp) =>
          fireEvent.change(inp, { target: { value: 'Thanks!' } })
        );
        commentsPanel.querySelectorAll('button').forEach((btn) => fireEvent.click(btn));
      }
      const discardBtn = screen.queryByTestId('channel-edit-discard');
      if (discardBtn) fireEvent.click(discardBtn);
      const delBtn = screen.queryByTestId('delete-channel-btn');
      if (delBtn) fireEvent.click(delBtn);
      ev.unmount();
    }

    // WhatsappTemplateModal, SendEmailModal, OmniToastContainer, AccessDeniedView
    vi.spyOn(api, 'listChannelTemplates').mockResolvedValue({
      templates: [{ id: '1', name: 'order_update', language: 'en', status: 'APPROVED', category: 'UTILITY', body_text: 'Hello {{1}}', variable_count: 1 } as never],
    });
    const waR = render(
      <I18nextProvider i18n={i18n}>
        <WhatsappTemplateModal mode="outbound" channelId={1} onClose={vi.fn()} onSubmitInThread={vi.fn()} onSubmitOutbound={vi.fn()} />
      </I18nextProvider>
    );
    await waitFor(() => expect(screen.getByTestId('whatsapp-template-modal').textContent).toContain('order_update'));
    const waModal = screen.getByTestId('whatsapp-template-modal');
    waModal.querySelectorAll('input').forEach((inp) =>
      fireEvent.change(inp, { target: { value: '+15550101001' } })
    );
    waModal.querySelectorAll('select').forEach((sel) => {
      if (sel.options[0]) fireEvent.change(sel, { target: { value: sel.options[0].value } });
    });
    const waSubmitBtn = screen.queryByTestId('btn-send-wa-template');
    if (waSubmitBtn) fireEvent.click(waSubmitBtn);
    waR.unmount();

    const emR = render(
      <I18nextProvider i18n={i18n}>
        <SendEmailModal onClose={vi.fn()} onSubmit={vi.fn()} />
      </I18nextProvider>
    );
    const emModal = screen.getByTestId('send-email-modal');
    emModal.querySelectorAll('input, textarea').forEach((el) =>
      fireEvent.change(el, { target: { value: 'Hello' } })
    );
    const emForm = emModal.querySelector('form');
    if (emForm) fireEvent.submit(emForm);
    emR.unmount();

    useUiStore.getState().pushToast({ type: 'info', title: 'Test toast' });
    const toastR = render(<OmniToastContainer />);
    toastR.container.querySelectorAll('button').forEach((b) => fireEvent.click(b));
    toastR.unmount();

    const adR = renderWithRouter('/access-denied', <AccessDeniedView />);
    adR.container.querySelectorAll('button').forEach((b) => fireEvent.click(b));
    adR.unmount();

    const cardsR = render(
      <I18nextProvider i18n={i18n}>
        <MonitorOverviewCards
          overview={{ all: 5, with_operator: 1, queued: 1, pending: 1, active: 1, snoozed: 0, resolved: 1 }}
          onSelectStatus={vi.fn()}
        />
      </I18nextProvider>
    );
    const infoBtn = screen.getByTestId('overview-info-all');
    fireEvent.mouseEnter(infoBtn);
    fireEvent.mouseLeave(infoBtn);
    fireEvent.focus(infoBtn);
    fireEvent.blur(infoBtn);
    fireEvent.click(screen.getByTestId('overview-link-all'));
    cardsR.unmount();

    useInboxStore.setState({
      labels: [{ id: 1, title: 'VIP', slug: 'vip', color: '#0C646E', position: 1 }],
    });
    const lbR = render(
      <I18nextProvider i18n={i18n}>
        <InboxLabelsBar onSelectLabel={vi.fn()} />
      </I18nextProvider>
    );
    fireEvent.click(screen.getByTestId('label-filter-vip'));
    fireEvent.click(screen.getByTestId('label-filter-all'));
    lbR.unmount();
  });
});
