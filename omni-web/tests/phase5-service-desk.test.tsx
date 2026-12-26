import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { i18n } from '@/app/i18n';
import { useAuthStore } from '@/stores/auth.store';
import { useMonitorStore } from '@/stores/monitor.store';
import { TicketsListView } from '@/modules/tickets/TicketsListView';
import { TicketFormView } from '@/modules/tickets/TicketFormView';
import { ContactsListView } from '@/modules/contacts/ContactsListView';
import { ContactDetailView } from '@/modules/contacts/ContactDetailView';
import { FaqListView } from '@/modules/faq/FaqListView';
import { CustomFieldsTemplatesView } from '@/modules/custom-fields/CustomFieldsTemplatesView';
import { DynamicCustomFieldsSection } from '@/modules/custom-fields/DynamicCustomFieldsSection';
import { MonitorWorkgroupsTab } from '@/modules/monitor/MonitorWorkgroupsTab';
import { OmniApiClient } from '@/app/api';

function renderRoute(initialPath: string) {
  const router = createMemoryRouter(
    [
      { path: '/service-desk/ticketing', element: <TicketsListView /> },
      { path: '/service-desk/ticketing/new', element: <TicketFormView /> },
      { path: '/service-desk/ticketing/:id', element: <TicketFormView /> },
      { path: '/service-desk/contacts', element: <ContactsListView /> },
      { path: '/service-desk/contacts/:id', element: <ContactDetailView /> },
      { path: '/service-desk/faq', element: <FaqListView /> },
      { path: '/setup/custom-fields', element: <CustomFieldsTemplatesView /> },
      { path: '/service-desk/inbox', element: <div data-testid="inbox-stub" /> },
    ],
    { initialEntries: [initialPath] }
  );

  return {
    router,
    ...render(
      <I18nextProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nextProvider>
    ),
  };
}

describe('Phase 5 — Ticketing, Contacts, FAQ, Custom Fields & Phase 4 Carry-Over', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('moves Workgroups sum note from table footer into Groups header (i) tooltip (Phase 4 carry-over)', () => {
    useMonitorStore.setState({
      workgroups: [
        {
          id: 1,
          name: 'Acme Support',
          priority: 1,
          ready_members: 2,
          total_members: 3,
          with_operator: 0,
          queued: 1,
          pending: 0,
          active: 2,
          snoozed: 0,
          resolved: 1,
          longest_handle_sec: 120,
          longest_handle_since: null,
          longest_wait_sec: 30,
          longest_wait_since: null,
        },
      ],
      workgroupsTotal: 1,
    });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MonitorWorkgroupsTab />
      </I18nextProvider>
    );

    expect(container.querySelectorAll('p')).toHaveLength(0);
    expect(screen.queryByTestId('wg-groups-info-tooltip')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('wg-groups-info-btn'));
    expect(screen.getByTestId('wg-groups-info-tooltip').textContent).toContain('Workgroup totals');
  });

  it('renders Ticketing list [08], filters, saves quick filter, and surfaces export cap notice', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockResolvedValue({
      types: ['problem', 'task', 'inquiry'],
      priorities: ['low', 'medium', 'high', 'urgent'],
      statuses: ['open', 'in_progress', 'pending', 'resolved', 'closed'],
      channels: [{ inbox_id: 1, name: 'Acme Webchat', channel_kind: 'webchat' }],
      workgroups: [{ id: 5, name: 'Tier 1 Support', member_user_ids: [10] }],
      assignees: [{ id: 10, name: 'Admin Demo', initials: 'AD', workgroup_ids: [5], inbox_ids: [1] }],
      custom_field_templates: [],
    });
    vi.spyOn(api, 'listTicketSavedFilters').mockResolvedValue({
      presets: [{ key: 'overdue', filters: { overdue: true } }],
      saved_filters: [
        {
          id: 7,
          name: 'Urgent Escalations',
          is_shared: true,
          filters: { priority: 'urgent' },
          created_by_user_id: 10,
          can_edit: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    });
    const listSpy = vi.spyOn(api, 'listTickets').mockResolvedValue({
      tickets: [
        {
          id: 101,
          ticket_number: 1001,
          display_number: 'TKT-1001',
          subject: 'Checkout invoice error',
          description_html: '<p>Details</p>',
          ticket_type: 'problem',
          status: 'open',
          priority: 'urgent',
          category: null,
          tags: [],
          conversation_id: null,
          contact_id: 1,
          contact_name: 'Rami Khaled',
          assignee_id: 10,
          assignee_name: 'Admin Demo',
          workgroup_id: 5,
          workgroup_name: 'Tier 1 Support',
          created_by_name: 'Admin Demo',
          created_by_initials: 'AD',
          attachments: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      meta: { total: 1, page: 1, per_page: 25 },
    });
    const createFilterSpy = vi.spyOn(api, 'createTicketSavedFilter').mockResolvedValue({
      saved_filter: {
        id: 8,
        name: 'My Open Filter',
        is_shared: false,
        filters: { status: 'open' },
        created_by_user_id: 10,
        can_edit: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
    vi.spyOn(api, 'exportTickets').mockResolvedValue({
      blob: new Blob(['ticket_number\nTKT-1001\n'], { type: 'text/csv' }),
      filename: 'tickets.csv',
      contentType: 'text/csv',
      truncated: true,
      limit: 10000,
      total: 12500,
    });
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();

    renderRoute('/service-desk/ticketing');
    await waitFor(() => expect(screen.getByText('Checkout invoice error')).toBeInTheDocument());
    expect(screen.getByText('Tier 1 Support')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-open-ticket-filters'));
    fireEvent.change(screen.getByTestId('ticket-filter-status'), { target: { value: 'open' } });
    fireEvent.change(screen.getByTestId('input-saved-filter-name'), {
      target: { value: 'My Open Filter' },
    });
    fireEvent.click(screen.getByTestId('btn-save-quick-filter'));
    await waitFor(() =>
      expect(createFilterSpy).toHaveBeenCalledWith(expect.objectContaining({ name: 'My Open Filter' }))
    );

    fireEvent.click(screen.getByTestId('btn-apply-ticket-filters'));
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'open' }))
    );

    fireEvent.click(screen.getByTestId('btn-export-tickets'));
    fireEvent.click(screen.getByTestId('btn-export-tickets-csv'));
    await waitFor(() =>
      expect(screen.getByTestId('tickets-export-notice').textContent).toContain('10,000')
    );

    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  });

  it('creates Ticket from [40] form with dynamic custom fields and clipboard image paste', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'getTicketOptions').mockResolvedValue({
      types: ['problem', 'task'],
      priorities: ['low', 'medium', 'high', 'urgent'],
      statuses: ['open', 'in_progress', 'resolved'],
      channels: [{ inbox_id: 2, name: 'Support Email', channel_kind: 'email' }],
      workgroups: [{ id: 3, name: 'Billing Team', member_user_ids: [10] }],
      assignees: [{ id: 10, name: 'Admin Demo', initials: 'AD', workgroup_ids: [3], inbox_ids: [2] }],
      custom_field_templates: [
        {
          id: 1,
          name: 'Order Details',
          description: '',
          entity_type: 'ticket',
          active: true,
          fields_count: 1,
          fields: [
            {
              field_key: 'order_ref',
              label: 'Order Reference',
              field_type: 'text',
              required: true,
              options: [],
              position: 0,
            },
          ],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    });
    vi.spyOn(api, 'listContacts').mockResolvedValue({
      contacts: [],
      meta: { total: 0, page: 1, per_page: 50 },
    });
    const uploadSpy = vi.spyOn(api, 'uploadTicketImage').mockResolvedValue({
      upload: {
        signed_id: 'signed-img-1',
        filename: 'clip.png',
        content_type: 'image/png',
        byte_size: 120,
        url: '/rails/active_storage/blobs/redirect/signed-img-1/clip.png',
      },
    });
    const createSpy = vi.spyOn(api, 'createTicket').mockResolvedValue({
      ticket: {
        id: 200,
        display_number: 'TKT-1002',
        subject: 'Pasted Ticket',
        description_html: '<p>See image</p>',
        status: 'open',
        priority: 'high',
        category: null,
        tags: [],
        conversation_id: null,
        contact_id: null,
        contact_name: null,
        assignee_id: null,
        assignee_name: null,
        workgroup_id: 3,
        attachments: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
    vi.spyOn(api, 'listTickets').mockResolvedValue({
      tickets: [],
      meta: { total: 0, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'listTicketSavedFilters').mockResolvedValue({ presets: [], saved_filters: [] });

    renderRoute('/service-desk/ticketing/new');
    await waitFor(() => expect(screen.getByTestId('ticket-form-subject')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('ticket-form-subject'), {
      target: { value: 'Pasted Ticket' },
    });
    fireEvent.change(screen.getByTestId('cf-input-order_ref'), { target: { value: 'ORD-900' } });

    const pngFile = new File(['png'], 'clip.png', { type: 'image/png' });
    fireEvent.paste(screen.getByTestId('ticket-form-description'), {
      clipboardData: {
        items: [{ type: 'image/png', getAsFile: () => pngFile }],
      },
    });
    await waitFor(() => expect(uploadSpy).toHaveBeenCalled());
    // Saving waits until the picture is there.
    await waitFor(() => expect(screen.getByTestId('btn-ticket-form-submit')).toBeEnabled());

    fireEvent.click(screen.getByTestId('btn-ticket-form-submit'));
    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Pasted Ticket',
          workgroup_id: 3,
          custom_attributes: { order_ref: 'ORD-900' },
          pending_blob_signed_ids: ['signed-img-1'],
        })
      )
    );
  });

  it('renders Contacts [09], Contact Tags modal, safe delete impact summary, and Contact Detail notes', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listContactTags').mockResolvedValue({
      tags: [
        {
          id: 1,
          name: 'vip',
          title: 'vip',
          slug: 'vip',
          color: '#0C646E',
          description: '',
          contacts_count: 1,
        },
      ],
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
      meta: { total: 1, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'getContact').mockResolvedValue({
      contact: {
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
        delete_preview: {
          conversations_count: 2,
          messages_count: 14,
          tickets_count: 1,
          is_online: false,
          has_open_conversations: true,
          has_open_tickets: false,
        },
      },
      conversations: [],
      tickets: [],
      notes: [],
    });

    renderRoute('/service-desk/contacts');
    await waitFor(() => expect(screen.getByText('Nadia Karim')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('contact-delete-55'));
    await waitFor(() => expect(screen.getByTestId('contact-delete-confirm')).toBeInTheDocument());
    expect(screen.getByTestId('contact-delete-confirm').textContent).toContain('2');
    expect(screen.getByTestId('contact-delete-blocked')).toBeInTheDocument();
    expect(screen.getByTestId('btn-confirm-delete-contact')).toBeDisabled();
  });

  it('renders FAQ [10] language tabs + title filter and Custom Fields [11] empty state + builder', async () => {
    const api = useAuthStore.getState().api;
    const listFaqsSpy = vi.spyOn(api, 'listFaqs').mockResolvedValue({
      faqs: [
        {
          id: 9,
          language: 'ar',
          title: 'ساعات العمل',
          answer: 'من 9 صباحاً حتى 6 مساءً',
          category: '',
          position: 0,
          active: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      languages: ['en', 'ar'],
      counts_by_language: { en: 0, ar: 1 },
      meta: { total: 1, page: 1, per_page: 25 },
    });

    const faqRender = renderRoute('/service-desk/faq');
    await waitFor(() => expect(screen.getByTestId('faq-lang-tab-ar')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('faq-lang-tab-ar'));
    await waitFor(() => {
      expect(listFaqsSpy).toHaveBeenLastCalledWith(expect.objectContaining({ language: 'ar' }));
      expect(screen.getByText('ساعات العمل')).toBeInTheDocument();
    });
    faqRender.unmount();

    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    const createTplSpy = vi.spyOn(api, 'createCustomFieldTemplate').mockResolvedValue({
      template: {
        id: 1,
        name: 'VIP Profile',
        description: '',
        entity_type: 'contact',
        active: true,
        fields_count: 1,
        fields: [
          {
            field_key: 'tier',
            label: 'Tier',
            field_type: 'text',
            required: false,
            options: [],
            position: 0,
          },
        ],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });

    renderRoute('/setup/custom-fields');
    await waitFor(() =>
      expect(screen.getByTestId('custom-fields-empty').textContent).toContain('No Templates Available')
    );

    fireEvent.click(screen.getByTestId('btn-create-cft'));
    fireEvent.change(screen.getByTestId('cft-name-input'), { target: { value: 'VIP Profile' } });
    fireEvent.change(screen.getByTestId('cft-field-label-0'), { target: { value: 'Tier' } });
    fireEvent.change(screen.getByTestId('cft-field-key-0'), { target: { value: 'tier' } });
    fireEvent.click(screen.getByTestId('btn-save-cft'));
    await waitFor(() =>
      expect(createTplSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'VIP Profile', entity_type: 'contact' })
      )
    );
  });

  it('exercises Phase 5 OmniApiClient endpoints and DynamicCustomFieldsSection types', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/export')) {
        return new Response('id,subject\n1,Test', {
          status: 200,
          headers: {
            'Content-Type': 'text/csv',
            'X-Omni-Export-Truncated': 'true',
            'X-Omni-Export-Limit': '10000',
            'X-Omni-Export-Total': '12500',
          },
        });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          tickets: [],
          contacts: [],
          faqs: [],
          templates: [],
          tags: [],
          saved_filters: [],
          presets: [],
          notes: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = new OmniApiClient({ getToken: () => 'tok', getWorkspaceId: () => 10 });
    await client.getTicketOptions();
    await client.listTickets({
      q: 'delay',
      status: 'open',
      priority: 'urgent',
      ticket_type: 'problem',
      workgroup_id: 1,
      assignee_id: 2,
      inbox_id: 3,
      contact_id: 4,
      quick_filter: 'overdue',
      saved_filter_id: 5,
      page: 1,
      per_page: 25,
    });
    await client.getTicket(10);
    await client.updateTicket(10, { subject: 'Updated', status: 'resolved' });
    await client.deleteTicket(10);
    await client.uploadTicketImage(new File(['a'], 'a.png', { type: 'image/png' }));
    const expT = await client.exportTickets({ status: 'open' }, 'xlsx');
    expect(expT.truncated).toBe(true);
    expect(expT.limit).toBe(10000);
    await client.listTicketSavedFilters();
    await client.createTicketSavedFilter({
      name: 'Mine',
      is_shared: true,
      filters: { status: 'open' },
    });
    await client.deleteTicketSavedFilter(1);

    await client.listContacts({
      q: 'nadia',
      tag: 'vip',
      country: 'Egypt',
      sort_by: 'name',
      sort_dir: 'asc',
      page: 1,
      per_page: 25,
    });
    await client.getContact(55);
    await client.createContact({ name: 'New C', email: 'n@example.test' });
    await client.updateContact(55, { name: 'Updated C' });
    await client.deleteContact(55);
    await client.createContactNote(55, 'VIP note');
    await client.deleteContactNote(55, 9);
    await client.dryRunContactImport(new File(['name\nA'], 'c.csv', { type: 'text/csv' }));
    await client.startContactImport(new File(['name\nA'], 'c.csv', { type: 'text/csv' }), 'Batch');
    await client.getContactImportStatus(77);
    await client.exportContacts({ q: 'nadia', tag: 'vip' }, 'csv');

    await client.listContactTags('vip');
    await client.createContactTag({ name: 'vip', color: '#0C646E', description: 'VIP' });
    await client.updateContactTag(1, { name: 'vip_plus' });
    await client.deleteContactTag(1);

    await client.listFaqs({ language: 'ar', q: 'فروع', page: 1, per_page: 25 });
    await client.createFaq({ language: 'en', title: 'Hours', answer: '9-5' });
    await client.updateFaq(1, { title: 'Updated Hours' });
    await client.deleteFaq(1);
    await client.importFaqs({
      file: new File(['title,answer\nA,B'], 'faq.csv', { type: 'text/csv' }),
      language: 'en',
      dry_run: true,
    });
    await client.exportFaqs({ language: 'en' }, 'xlsx');

    await client.listCustomFieldTemplates({ entity_type: 'contact', active: true, q: 'vip' });
    await client.createCustomFieldTemplate({ name: 'T1', entity_type: 'contact', fields: [] });
    await client.updateCustomFieldTemplate(1, { active: false });
    await client.deleteCustomFieldTemplate(1);
    expect(fetchMock).toHaveBeenCalled();
    fetchMock.mockRestore();

    const templates = [
      {
        id: 1,
        name: 'Full Set',
        description: '',
        entity_type: 'contact' as const,
        active: true,
        fields_count: 6,
        fields: [
          {
            field_key: 'bio',
            label: 'Bio',
            label_ar: 'نبذة',
            field_type: 'textarea' as const,
            required: false,
            options: [],
            position: 0,
          },
          {
            field_key: 'tier',
            label: 'Tier',
            field_type: 'select' as const,
            required: false,
            options: ['gold', 'silver'],
            position: 1,
          },
          {
            field_key: 'channels',
            label: 'Channels',
            field_type: 'multiselect' as const,
            required: false,
            options: ['sms', 'email'],
            position: 2,
          },
          {
            field_key: 'opted_in',
            label: 'Opted In',
            field_type: 'checkbox' as const,
            required: false,
            options: [],
            position: 3,
          },
          {
            field_key: 'score',
            label: 'Score',
            field_type: 'number' as const,
            required: false,
            options: [],
            position: 4,
          },
          {
            field_key: 'join_date',
            label: 'Join Date',
            field_type: 'date' as const,
            required: false,
            options: [],
            position: 5,
          },
        ],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    const emitted: Array<Record<string, unknown>> = [];
    const dyn = render(
      <I18nextProvider i18n={i18n}>
        <DynamicCustomFieldsSection
          templates={templates}
          value={{ channels: ['sms'], opted_in: true }}
          onChange={(v) => emitted.push(v)}
        />
      </I18nextProvider>
    );
    fireEvent.change(screen.getByTestId('cf-input-bio'), { target: { value: 'Hello' } });
    fireEvent.change(screen.getByTestId('cf-input-tier'), { target: { value: 'gold' } });
    const firstChannelBtn = within(screen.getByTestId('cf-input-channels')).getAllByRole('button')[0];
    fireEvent.click(firstChannelBtn);
    fireEvent.click(screen.getByTestId('cf-input-opted_in'));
    fireEvent.change(screen.getByTestId('cf-input-score'), { target: { value: '42' } });
    expect(emitted.length).toBeGreaterThanOrEqual(5);
    dyn.unmount();

    await i18n.changeLanguage('ar');
    const ro = render(
      <I18nextProvider i18n={i18n}>
        <DynamicCustomFieldsSection
          templates={templates}
          value={{ bio: 'مرحبا', channels: ['sms', 'email'], opted_in: true, score: 99 }}
          readonly
        />
      </I18nextProvider>
    );
    expect(ro.container.textContent).toContain('نبذة');
    expect(ro.container.textContent).toContain('sms, email');
    ro.unmount();
    await i18n.changeLanguage('en');
  });

  it('exercises ContactTagsModal CRUD, ContactDetailView tabs/notes/edit, FaqFormModal, FaqImportModal, and CustomFieldTemplateModal reorder', async () => {
    const api = useAuthStore.getState().api;
    const origCreateUrl = URL.createObjectURL;
    const origRevokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();

    vi.spyOn(api, 'listContactTags').mockResolvedValue({
      tags: [
        {
          id: 1,
          name: 'vip',
          title: 'vip',
          slug: 'vip',
          color: '#0C646E',
          description: '',
          contacts_count: 3,
        },
      ],
    });
    vi.spyOn(api, 'createContactTag').mockResolvedValue({
      tag: {
        id: 2,
        name: 'priority',
        title: 'priority',
        slug: 'priority',
        color: '#1AB296',
        description: '',
        contacts_count: 0,
      },
    });
    vi.spyOn(api, 'updateContactTag').mockResolvedValue({
      tag: {
        id: 1,
        name: 'vip_gold',
        title: 'vip_gold',
        slug: 'vip_gold',
        color: '#0C646E',
        description: '',
        contacts_count: 3,
      },
    });
    vi.spyOn(api, 'deleteContactTag').mockResolvedValue(undefined);
    vi.spyOn(api, 'listContacts').mockResolvedValue({
      contacts: [],
      meta: { total: 0, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'createContact').mockResolvedValue({
      contact: {
        id: 88,
        name: 'Tariq Demo',
        initials: 'TD',
        email: 'tariq@example.test',
        phone_number: null,
        location: null,
        country: null,
        gender: null,
        age: null,
        preferred_language: null,
        tags: [],
        custom_attributes: {},
        last_activity_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });

    const cRender = renderRoute('/service-desk/contacts');
    await waitFor(() => expect(screen.getByTestId('btn-contact-tags')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-contact-tags'));
    await waitFor(() => expect(screen.getByTestId('input-new-contact-tag')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('input-new-contact-tag'), {
      target: { value: 'priority' },
    });
    fireEvent.click(screen.getByTestId('btn-add-contact-tag'));
    await waitFor(() => expect(screen.getByTestId('btn-edit-tag-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-edit-tag-1'));
    const editInput = within(screen.getByTestId('contact-tag-row-1')).getByRole('textbox');
    fireEvent.change(editInput, { target: { value: 'vip_gold' } });
    fireEvent.click(within(screen.getByTestId('contact-tag-row-1')).getAllByRole('button')[0]);
    await waitFor(() => expect(screen.getByTestId('btn-delete-tag-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-delete-tag-1'));
    fireEvent.mouseDown(screen.getByTestId('contact-tags-modal'));

    fireEvent.click(screen.getByTestId('btn-new-contact'));
    await waitFor(() => expect(screen.getByTestId('contact-input-name')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('contact-input-name'), { target: { value: 'Tariq Demo' } });
    fireEvent.click(screen.getByTestId('btn-save-contact-modal'));
    await waitFor(() => expect(screen.queryByTestId('contact-form-modal')).not.toBeInTheDocument());
    cRender.unmount();

    vi.spyOn(api, 'getContact').mockResolvedValue({
      contact: {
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
      conversations: [
        {
          id: 10,
          display_id: 10,
          status: 'open',
          inbox_name: 'Webchat',
          assignee_name: 'Admin',
          created_at: new Date().toISOString(),
          last_activity_at: new Date().toISOString(),
        },
      ],
      tickets: [
        {
          id: 90,
          display_number: 'TKT-1090',
          subject: 'Billing',
          description_html: '<p>Billing</p>',
          status: 'open',
          priority: 'high',
          category: null,
          tags: [],
          conversation_id: null,
          contact_id: 55,
          contact_name: 'Nadia Karim',
          assignee_id: null,
          assignee_name: null,
          workgroup_id: null,
          attachments: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      notes: [
        {
          id: 7,
          content: 'Existing note',
          user_id: 10,
          user_name: 'Admin Demo',
          created_at: new Date().toISOString(),
        },
      ],
    });
    const addNoteSpy = vi.spyOn(api, 'createContactNote').mockResolvedValue({
      note: {
        id: 8,
        content: 'Follow up tomorrow',
        user_id: 10,
        user_name: 'Admin Demo',
        created_at: new Date().toISOString(),
      },
    });
    const delNoteSpy = vi.spyOn(api, 'deleteContactNote').mockResolvedValue(undefined);
    const updContactSpy = vi.spyOn(api, 'updateContact').mockResolvedValue({
      contact: {
        id: 55,
        name: 'Nadia Updated',
        initials: 'NU',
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

    const dRender = renderRoute('/service-desk/contacts/55');
    await waitFor(() => expect(screen.getByTestId('contact-tab-notes')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('contact-tab-tickets'));
    fireEvent.click(screen.getByTestId('contact-tab-notes'));
    fireEvent.change(screen.getByTestId('input-contact-note'), {
      target: { value: 'Follow up tomorrow' },
    });
    fireEvent.click(screen.getByTestId('btn-add-contact-note'));
    await waitFor(() => expect(addNoteSpy).toHaveBeenCalledWith(55, 'Follow up tomorrow'));

    const delNoteBtn = dRender.container.querySelector('button.text-red-600');
    if (delNoteBtn) fireEvent.click(delNoteBtn);
    await waitFor(() => expect(delNoteSpy).toHaveBeenCalledWith(55, 7));

    fireEvent.click(screen.getByTestId('btn-contact-detail-edit'));
    await waitFor(() => expect(screen.getByTestId('contact-input-name')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('contact-input-name'), {
      target: { value: 'Nadia Updated' },
    });
    fireEvent.click(screen.getByTestId('btn-save-contact-modal'));
    await waitFor(() => expect(updContactSpy).toHaveBeenCalled());
    dRender.unmount();

    vi.spyOn(api, 'listFaqs').mockResolvedValue({
      faqs: [
        {
          id: 9,
          language: 'en',
          title: 'Hours',
          answer: '9-5',
          category: 'General',
          position: 0,
          active: true,
          created_at: '',
          updated_at: '',
        },
      ],
      languages: ['en', 'ar'],
      counts_by_language: { en: 1, ar: 0 },
      meta: { total: 1, page: 1, per_page: 25 },
    });
    const createFaqSpy = vi.spyOn(api, 'createFaq').mockResolvedValue({
      faq: {
        id: 11,
        language: 'en',
        title: 'Warranty',
        answer: '2 years',
        category: 'Support',
        position: 1,
        active: true,
        created_at: '',
        updated_at: '',
      },
    });
    const updateFaqSpy = vi.spyOn(api, 'updateFaq').mockResolvedValue({
      faq: {
        id: 9,
        language: 'en',
        title: 'Updated Hours',
        answer: '9-6',
        category: 'General',
        position: 0,
        active: true,
        created_at: '',
        updated_at: '',
      },
    });
    const deleteFaqSpy = vi.spyOn(api, 'deleteFaq').mockResolvedValue(undefined);
    const importFaqSpy = vi.spyOn(api, 'importFaqs').mockResolvedValue({
      total_rows: 1,
      valid_rows: 1,
      imported_count: 1,
      updated_count: 0,
      skipped_count: 0,
      duration_ms: 12,
      preview: [],
      errors: [],
    });

    const fRender = renderRoute('/service-desk/faq');
    await waitFor(() => expect(screen.getByTestId('btn-new-faq')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-new-faq'));
    fireEvent.change(screen.getByTestId('faq-input-title'), { target: { value: 'Warranty' } });
    fireEvent.change(screen.getByTestId('faq-input-answer'), { target: { value: '2 years' } });
    fireEvent.click(screen.getByTestId('btn-save-faq'));
    await waitFor(() => expect(createFaqSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('faq-edit-9'));
    fireEvent.change(screen.getByTestId('faq-input-title'), { target: { value: 'Updated Hours' } });
    fireEvent.click(screen.getByTestId('btn-save-faq'));
    await waitFor(() => expect(updateFaqSpy).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('faq-delete-9'));
    fireEvent.click(screen.getByTestId('btn-confirm-delete-faq'));
    await waitFor(() => expect(deleteFaqSpy).toHaveBeenCalledWith(9));

    fireEvent.click(screen.getByTestId('btn-import-faqs'));
    const csvFile = new File(['title,answer\nQ1,A1'], 'faqs.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByTestId('faq-import-file-input'), {
      target: { files: [csvFile] },
    });
    fireEvent.click(screen.getByTestId('btn-faq-import-preview'));
    await waitFor(() => expect(importFaqSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('btn-faq-import-commit'));
    await waitFor(() => expect(importFaqSpy).toHaveBeenCalledTimes(2));
    fRender.unmount();

    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({ templates: [] });
    vi.spyOn(api, 'createCustomFieldTemplate').mockResolvedValue({
      template: {
        id: 5,
        name: 'Sales Info',
        description: 'Desc',
        entity_type: 'contact',
        active: true,
        fields_count: 1,
        fields: [
          {
            field_key: 'plan_tier',
            label: 'Plan Tier',
            field_type: 'select',
            required: true,
            options: ['gold', 'silver'],
            position: 0,
          },
        ],
        created_at: '',
        updated_at: '',
      },
    });
    const cfRender = renderRoute('/setup/custom-fields');
    await waitFor(() => expect(screen.getByTestId('btn-create-cft')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-create-cft'));
    fireEvent.change(screen.getByTestId('cft-name-input'), { target: { value: 'Sales Info' } });
    fireEvent.change(screen.getByTestId('cft-desc-input'), { target: { value: 'Desc' } });
    fireEvent.change(screen.getByTestId('cft-field-label-0'), { target: { value: 'Plan Tier' } });
    fireEvent.blur(screen.getByTestId('cft-field-label-0'));
    fireEvent.change(screen.getByTestId('cft-field-type-0'), { target: { value: 'select' } });
    fireEvent.change(screen.getByTestId('cft-field-options-0'), {
      target: { value: 'gold, silver' },
    });
    fireEvent.click(screen.getByTestId('cft-field-req-0'));
    fireEvent.click(screen.getByTestId('btn-add-field-def'));
    const row1Btns = within(screen.getByTestId('cft-field-row-1')).getAllByRole('button');
    fireEvent.click(row1Btns[0]);
    const row0Btns = within(screen.getByTestId('cft-field-row-0')).getAllByRole('button');
    fireEvent.click(row0Btns[2]);
    fireEvent.click(screen.getByTestId('btn-save-cft'));
    await waitFor(() =>
      expect(screen.queryByTestId('custom-field-template-modal')).not.toBeInTheDocument()
    );
    cfRender.unmount();

    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
  });

  it('exercises ContactImportModal async polling and TicketFormView toolbar, attachments, and delete confirm', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listContactTags').mockResolvedValue({ tags: [] });
    vi.spyOn(api, 'listContacts').mockResolvedValue({
      contacts: [],
      meta: { total: 0, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'dryRunContactImport').mockResolvedValue({
      total_rows: 2,
      valid_rows: 1,
      error_rows: 1,
      errors: [{ row: 2, message: 'Invalid email' }],
      preview: [],
    });
    vi.spyOn(api, 'startContactImport').mockResolvedValue({
      import: {
        id: 77,
        name: 'contacts.csv',
        status: 'processing',
        total_records: 2,
        processed_records: 0,
        errors_count: 0,
        stats: {},
        errors: [],
        failed_records_url: null,
        completed_at: null,
        created_at: new Date().toISOString(),
      },
    });
    vi.spyOn(api, 'getContactImportStatus').mockResolvedValue({
      import: {
        id: 77,
        name: 'contacts.csv',
        status: 'completed',
        total_records: 2,
        processed_records: 2,
        errors_count: 0,
        stats: { created: 2 },
        errors: [],
        failed_records_url: null,
        completed_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
    });

    const cRender = renderRoute('/service-desk/contacts');
    await waitFor(() => expect(screen.getByTestId('btn-contacts-more')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('btn-contacts-more'));
    fireEvent.click(screen.getByTestId('btn-import-contacts'));
    const csvFile = new File(['name,email\nA,a@example.test\nB,bad'], 'contacts.csv', {
      type: 'text/csv',
    });
    fireEvent.change(screen.getByTestId('contact-import-file-input'), {
      target: { files: [csvFile] },
    });
    fireEvent.click(screen.getByTestId('btn-contact-import-preview'));
    await waitFor(() =>
      expect(screen.getByTestId('contact-import-preview').textContent).toContain('Invalid email')
    );

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-contact-import-start'));
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(screen.getByTestId('contact-import-status').textContent).toContain('completed');
    vi.useRealTimers();
    cRender.unmount();

    vi.spyOn(api, 'getTicketOptions').mockResolvedValue({
      types: ['problem'],
      priorities: ['high'],
      statuses: ['open'],
      channels: [],
      workgroups: [{ id: 3, name: 'Support', member_user_ids: [10] }],
      assignees: [],
      custom_field_templates: [],
    });
    const getTicketSpy = vi.spyOn(api, 'getTicket').mockResolvedValue({
      ticket: {
        id: 300,
        display_number: 'TKT-1300',
        subject: 'Deletable Ticket',
        description_html: '<p>Hi</p>',
        ticket_type: 'problem',
        status: 'open',
        priority: 'high',
        category: null,
        tags: [],
        custom_attributes: {},
        inbox_id: null,
        workgroup_id: 3,
        assignee_id: null,
        contact_id: null,
        conversation_id: null,
        contact_name: null,
        assignee_name: null,
        can_edit: true,
        can_delete: true,
        attachments: [
          {
            id: 1,
            filename: 'doc.pdf',
            content_type: 'application/pdf',
            byte_size: 100,
            download_url: '/rails/active_storage/blobs/redirect/abc/doc.pdf',
          },
        ],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    });
    vi.spyOn(api, 'listTickets').mockResolvedValue({
      tickets: [],
      meta: { total: 0, page: 1, per_page: 25 },
    });
    vi.spyOn(api, 'listTicketSavedFilters').mockResolvedValue({ presets: [], saved_filters: [] });
    const delTicketSpy = vi.spyOn(api, 'deleteTicket').mockResolvedValue(undefined);

    const tRender = renderRoute('/service-desk/ticketing/300');
    await waitFor(() => expect(screen.getByTestId('btn-delete-ticket')).toBeInTheDocument());

    const toolbarBtns = tRender.container.querySelectorAll('button.h-7.w-7');
    toolbarBtns.forEach((btn) => fireEvent.click(btn));

    const attachInput = screen
      .getByTestId('btn-ticket-attach')
      .querySelector('input[type="file"]') as HTMLInputElement;
    const pdfFile = new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' });
    fireEvent.change(attachInput, { target: { files: [pdfFile] } });
    expect(tRender.container.textContent).toContain('invoice.pdf');

    fireEvent.click(screen.getByTestId('btn-delete-ticket'));
    fireEvent.mouseDown(screen.getByTestId('ticket-delete-confirm'));
    fireEvent.click(screen.getByTestId('btn-delete-ticket'));
    fireEvent.click(screen.getByTestId('btn-confirm-delete-ticket'));
    await waitFor(() => expect(delTicketSpy).toHaveBeenCalledWith('300'));
    tRender.unmount();

    // Whoever may edit a ticket may not always delete its files: the server says which.
    const { ticket } = await getTicketSpy.mock.results[0]!.value;
    for (const allowed of [true, false]) {
      getTicketSpy.mockResolvedValue({ ticket: { ...ticket, can_delete_attachments: allowed } });
      const again = renderRoute('/service-desk/ticketing/300');
      await waitFor(() => expect(screen.getByText('doc.pdf')).toBeInTheDocument());
      expect(screen.queryAllByTestId('btn-remove-attachment-1')).toHaveLength(allowed ? 1 : 0);
      again.unmount();
    }
  });
});
