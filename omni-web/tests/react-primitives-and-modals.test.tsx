import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { i18n } from '@/app/i18n';
import { AuthProvider } from '@/app/AuthProvider';
import { getHelpKeyForPath, isFullBleedPath } from '@/app/routeMeta';
import { Modal } from '@/components/shared/Modal';
import { Tooltip } from '@/components/shared/Tooltip';
import { SafeHtml } from '@/components/shared/SafeHtml';
import { ModuleDirectoryView } from '@/modules/directory/ModuleDirectoryView';
import { CannedResponsesModal } from '@/modules/inbox/CannedResponsesModal';
import { TransferConversationModal } from '@/modules/inbox/TransferConversationModal';
import {
  TicketPropertiesSidebar,
  type TicketPropertiesModel,
} from '@/modules/tickets/TicketPropertiesSidebar';
import { CustomFieldsTemplatesView } from '@/modules/custom-fields/CustomFieldsTemplatesView';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';

describe('Shared React primitives, routeMeta, AuthProvider, and modal/view interactions', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    useAuthStore.setState({ role: 'admin', initialized: true, isAuthenticated: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves all routeMeta help keys and full-bleed checks', () => {
    expect(isFullBleedPath('/service-desk/inbox')).toBe(true);
    expect(isFullBleedPath('/home')).toBe(false);
    expect(getHelpKeyForPath('/workspaces')).toBe('help.workspaces');
    expect(getHelpKeyForPath('/home')).toBe('help.home');
    expect(getHelpKeyForPath('/setup/channels')).toBe('help.channels');
    expect(getHelpKeyForPath('/setup/language')).toBe('help.languageSettings');
    expect(getHelpKeyForPath('/supervisor/realtime-monitor')).toBe('help.realtimeMonitor');
    expect(getHelpKeyForPath('/supervisor/workgroups')).toBe('help.workgroups');
    expect(getHelpKeyForPath('/setup/livechat-settings')).toBe('help.livechatSettings');
    expect(getHelpKeyForPath('/service-desk/inbox')).toBe('help.unifiedInbox');
    expect(getHelpKeyForPath('/service-desk/ticketing')).toBe('help.ticketing');
    expect(getHelpKeyForPath('/service-desk/contacts')).toBe('help.contacts');
    expect(getHelpKeyForPath('/service-desk/faq')).toBe('help.faq');
    expect(getHelpKeyForPath('/setup/custom-fields')).toBe('help.customFields');
    expect(getHelpKeyForPath('/account-settings')).toBe('help.accountSettings');
    expect(getHelpKeyForPath('/system-health')).toBe('help.systemHealth');
    expect(getHelpKeyForPath('/unknown-path')).toBe('help.default');
  });

  it('handles Modal keyboard trap (Tab, Shift+Tab, Escape), backdrop click, and Tooltip hover/focus', () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} testId="demo-modal" ariaLabel="Demo">
        <button type="button">First</button>
        <button type="button">Last</button>
      </Modal>
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByTestId('demo-modal'));
    expect(onClose).toHaveBeenCalledTimes(2);

    render(<Tooltip content="Helpful info" testId="tip-btn" />);
    const tipBtn = screen.getByTestId('tip-btn');
    fireEvent.mouseEnter(tipBtn.parentElement!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Helpful info');
    fireEvent.mouseLeave(tipBtn.parentElement!);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.focus(tipBtn.parentElement!);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.blur(tipBtn.parentElement!);

    const { container } = render(
      <SafeHtml html={'<p>Safe <b>bold</b></p>'} testId="safe-html-box" />
    );
    expect(container.innerHTML).toContain('<b>bold</b>');
  });

  it('mounts AuthProvider and ModuleDirectoryView cleanly', async () => {
    vi.spyOn(useAuthStore.getState(), 'initialize').mockResolvedValue();
    await act(async () => {
      render(
        <AuthProvider>
          <div data-testid="auth-child">Ready</div>
        </AuthProvider>
      );
    });
    expect(screen.getByTestId('auth-child')).toBeInTheDocument();

    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ModuleDirectoryView
            parentLabelKey="nav.setup"
            labelKey="nav.channels"
            targetPhase={6}
          />
        </MemoryRouter>
      </I18nextProvider>
    );
    expect(screen.getByTestId('module-directory-view')).toBeInTheDocument();
  });

  it('exercises CannedResponsesModal search, insert, create, delete, and close', async () => {
    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'createCannedResponse').mockResolvedValue({
      canned_response: { id: 2, short_code: 'bye', content: 'Goodbye!', created_at: '', updated_at: '' },
    });
    vi.spyOn(api, 'deleteCannedResponse').mockResolvedValue(undefined);
    useInboxStore.setState({
      cannedResponses: [{ id: 1, short_code: 'hi', content: 'Hello there!', created_at: '', updated_at: '' }],
    });

    const onClose = vi.fn();
    const onInsert = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <CannedResponsesModal onClose={onClose} onInsert={onInsert} />
      </I18nextProvider>
    );

    const modal = screen.getByTestId('canned-responses-modal');
    const searchInput = screen.getByPlaceholderText(/search/i);
    fireEvent.change(searchInput, { target: { value: 'hi' } });
    fireEvent.click(screen.getByText('Hello there!'));
    expect(onInsert).toHaveBeenCalledWith('Hello there!');

    fireEvent.change(screen.getByPlaceholderText('short_code'), { target: { value: 'bye' } });
    const textInputs = modal.querySelectorAll('input[type="text"]');
    fireEvent.change(textInputs[1], { target: { value: 'Goodbye!' } });
    fireEvent.submit(modal.querySelector('form')!);
    await waitFor(() => expect(api.createCannedResponse).toHaveBeenCalled());

    const deleteBtns = modal.querySelectorAll('button.hover\\:text-red-600');
    if (deleteBtns[0]) fireEvent.click(deleteBtns[0]);
    await waitFor(() => expect(api.deleteCannedResponse).toHaveBeenCalled());
  });

  it('exercises TransferConversationModal agent/workgroup switching, search, note, and submit', async () => {
    // An agent opens it: only the list of this conversation's receivers may be asked for.
    const api = useAuthStore.getState().api;
    const members = vi.spyOn(api, 'listWorkspaceMembers').mockRejectedValue(new Error('403'));
    const receivers = vi.spyOn(api, 'listTransferAgents').mockResolvedValue({
      agents: [{ user_id: 10, name: 'Nadia Agent', role: 'agent', initials: 'NA' }],
    });
    vi.spyOn(api, 'listWorkgroups').mockRejectedValue(new Error('offline'));
    useInboxStore.setState({
      workgroups: [
        {
          id: 5,
          name: 'Tier 2',
          description: '',
          priority: 1,
          allow_agent_readiness: true,
          routing_strategy: 'least_busy',
          max_concurrent_conversations: 5,
          handover_timeout_sec: 60,
          chatwoot_team_id: 50,
          members_count: 2,
          inbox_ids: [1],
        },
      ],
    });

    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <TransferConversationModal conversationId={77} onClose={onClose} onSubmit={onSubmit} />
      </I18nextProvider>
    );

    fireEvent.click(screen.getByTestId('transfer-tab-workgroup'));
    fireEvent.click(screen.getByTestId('transfer-workgroup-5'));
    fireEvent.click(screen.getByTestId('transfer-tab-agent'));
    fireEvent.click(await screen.findByTestId('transfer-agent-10'));
    expect(receivers).toHaveBeenCalledWith(77);
    expect(members).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Handing over' } });
    fireEvent.click(screen.getByTestId('btn-confirm-transfer'));
    expect(onSubmit).toHaveBeenCalledWith({
      target_type: 'agent',
      target_id: 10,
      note: 'Handing over',
    });
  });

  it('exercises TicketPropertiesSidebar every field and CustomFieldsTemplatesView populated actions', async () => {
    const onChange = vi.fn();
    const value: TicketPropertiesModel = {
      ticket_type: 'problem',
      priority: 'medium',
      inbox_id: '',
      workgroup_id: '3',
      assignee_id: '',
      status: 'open',
      due_at: '',
      contact_id: '',
    };
    render(
      <I18nextProvider i18n={i18n}>
        <TicketPropertiesSidebar
          value={value}
          onChange={onChange}
          options={{
            types: ['problem', 'task'],
            priorities: ['low', 'medium', 'high', 'urgent'],
            statuses: ['open', 'resolved'],
            channels: [{ inbox_id: 1, name: 'Webchat', channel_kind: 'webchat' }],
            workgroups: [{ id: 3, name: 'Support', member_user_ids: [10] }],
            assignees: [{ id: 10, name: 'Admin', initials: 'AD', workgroup_ids: [3], inbox_ids: [1] }],
            custom_field_templates: [],
          }}
          contacts={[{ id: 55, name: 'Nadia', email: 'nadia@example.test' }]}
          requireWorkgroup
        />
      </I18nextProvider>
    );

    fireEvent.change(screen.getByTestId('ticket-prop-type'), { target: { value: 'task' } });
    fireEvent.change(screen.getByTestId('ticket-prop-priority'), { target: { value: 'urgent' } });
    fireEvent.change(screen.getByTestId('ticket-prop-channel'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('ticket-prop-workgroup'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('ticket-prop-assignee'), { target: { value: '10' } });
    fireEvent.change(screen.getByTestId('ticket-prop-status'), { target: { value: 'resolved' } });
    fireEvent.change(screen.getByTestId('ticket-prop-due-date'), {
      target: { value: '2026-12-20T12:00' },
    });
    fireEvent.change(screen.getByTestId('ticket-prop-contact'), { target: { value: '55' } });
    expect(onChange).toHaveBeenCalledTimes(8);

    const api = useAuthStore.getState().api;
    vi.spyOn(api, 'listCustomFieldTemplates').mockResolvedValue({
      templates: [
        {
          id: 1,
          name: 'VIP Profile',
          description: 'Customer tier',
          entity_type: 'contact',
          active: true,
          fields_count: 1,
          fields: [
            { field_key: 'tier', label: 'Tier', field_type: 'text', required: false, options: [], position: 0 },
          ],
          created_at: '',
          updated_at: '',
        },
      ],
    });
    const updSpy = vi.spyOn(api, 'updateCustomFieldTemplate').mockResolvedValue({
      template: {
        id: 1,
        name: 'VIP Profile',
        description: 'Customer tier',
        entity_type: 'contact',
        active: false,
        fields_count: 1,
        fields: [],
        created_at: '',
        updated_at: '',
      },
    });
    const delSpy = vi.spyOn(api, 'deleteCustomFieldTemplate').mockResolvedValue(undefined);

    render(
      <I18nextProvider i18n={i18n}>
        <CustomFieldsTemplatesView />
      </I18nextProvider>
    );
    await waitFor(() => expect(screen.getByTestId('cft-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cft-scope-contact'));
    await waitFor(() => expect(screen.getByTestId('cft-toggle-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cft-toggle-1'));
    await waitFor(() => expect(updSpy).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('cft-edit-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cft-edit-1'));
    fireEvent.click(screen.getByTestId('btn-save-cft'));
    await waitFor(() => expect(screen.getByTestId('cft-delete-1')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cft-delete-1'));
    fireEvent.click(screen.getByTestId('btn-confirm-delete-cft'));
    await waitFor(() => expect(delSpy).toHaveBeenCalledWith(1));
  });
});
