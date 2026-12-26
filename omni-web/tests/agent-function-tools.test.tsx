import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OmniAiClient, type AiAgentTool } from '@/app/aiApi';
import { i18n, setAppLocale } from '@/app/i18n';
import { AgentToolsSection } from '@/modules/agentic-ai/AgentToolsSection';
import { useAuthStore } from '@/stores/auth.store';

const fnTool = (id: number, name: string): AiAgentTool => ({
  kind: 'function',
  mcp_tool_id: null,
  builtin_key: null,
  function_id: id,
  name,
  server_id: null,
  server_name: null,
  hitl: false,
  terminal: false,
  available: true,
});
let functions: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  setAppLocale('en');
  await i18n.changeLanguage('en');
  functions = vi.fn().mockResolvedValue([{ id: 3, name: 'lookup_order' }, { id: 4, name: 'refund' }]);
  Object.assign(useAuthStore.getState().api as unknown as Record<string, unknown>, { listAutomationFunctions: functions });
  vi.spyOn(OmniAiClient.prototype, 'listMcps').mockResolvedValue({ items: [] });
  vi.spyOn(OmniAiClient.prototype, 'listCustomTools').mockResolvedValue({ items: [] });
});
afterEach(() => vi.restoreAllMocks());

function open(tools: AiAgentTool[]) {
  const onChange = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <AgentToolsSection product="Fonex Omni" tools={tools} onChange={onChange} />
    </I18nextProvider>,
  );
  return { onChange, user: userEvent.setup() };
}

describe('workspace functions as agent tools', () => {
  it('attaches and detaches them in the picker, beside the other tools', async () => {
    const { user, onChange } = open([fnTool(3, 'lookup_order')]);
    await user.click(screen.getByRole('button', { name: 'Add tools' }));
    const group = await screen.findByRole('group', { name: 'Functions' });
    expect(within(group).getByRole('checkbox', { name: 'lookup_order' })).toBeChecked();
    await user.click(within(group).getByRole('checkbox', { name: 'refund' }));
    expect(onChange).toHaveBeenLastCalledWith([fnTool(3, 'lookup_order'), { ...fnTool(4, 'refund'), hitl: true }]);
    await user.click(within(group).getByRole('checkbox', { name: 'lookup_order' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('shows a deleted one plainly, and lets it be removed', async () => {
    const { user, onChange } = open([fnTool(3, 'lookup_order'), fnTool(9, 'old_one')]);
    const gone = screen.getByRole('group', { name: 'old_one' });
    expect(await within(gone).findByText('Deleted')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'lookup_order' })).queryByText('Deleted')).not.toBeInTheDocument();
    await user.click(within(gone).getByRole('button', { name: 'Remove old_one' }));
    expect(onChange).toHaveBeenCalledWith([fnTool(3, 'lookup_order')]);
  });

  it('calls nothing deleted when the functions cannot be read', async () => {
    functions.mockRejectedValue(new Error('403'));
    open([fnTool(9, 'old_one')]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText('Deleted')).not.toBeInTheDocument();
  });

  it('binds a parameter to the customer, one per value, and lets it go again', async () => {
    const tool = { ...fnTool(3, 'lookup_order'), parameters: ['phone', 'mail'], customer_params: { phone: 'phone' as const } };
    const { user, onChange } = open([tool]);
    await user.click(screen.getByRole('button', { name: 'Settings for lookup_order' }));
    expect(screen.getByLabelText('Customer Whatsapp')).toHaveValue('phone');
    await user.selectOptions(screen.getByLabelText('Customer Email'), 'mail');
    // The sender of an e-mail can be forged: approval turns on with it.
    expect(onChange).toHaveBeenLastCalledWith([{ ...tool, hitl: true, terminal: true, customer_params: { phone: 'phone', mail: 'email' } }]);
    await user.selectOptions(screen.getByLabelText('Customer Whatsapp'), '');
    expect(onChange).toHaveBeenLastCalledWith([{ ...tool, customer_params: {} }]);
  });

  it('offers no customer value for a tool without parameters', async () => {
    const { user } = open([fnTool(3, 'lookup_order')]);
    await user.click(screen.getByRole('button', { name: 'Settings for lookup_order' }));
    expect(screen.queryByLabelText('Customer Whatsapp')).not.toBeInTheDocument();
  });

  it('keeps approval On for a tool that takes the e-mail, unless it changes nothing', async () => {
    const tool = { ...fnTool(3, 'cancel_order'), parameters: ['mail'], customer_params: { mail: 'email' as const }, hitl: true, terminal: true };
    const { user } = open([tool, { ...tool, function_id: 4, name: 'read_order', read_only: true }]);
    await user.click(screen.getByRole('button', { name: 'Settings for cancel_order' }));
    expect(screen.getByRole('switch', { name: 'HITL' })).toBeDisabled();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Settings for read_order' }));
    expect(screen.getByRole('switch', { name: 'HITL' })).toBeEnabled();
  });

  it('shows a bound parameter that is gone from the tool, and takes it away', async () => {
    const tool = { ...fnTool(3, 'lookup_order'), parameters: ['order'], customer_params: { mobile: 'phone' as const } };
    const { user, onChange } = open([tool]);
    await user.click(screen.getByRole('button', { name: 'Settings for lookup_order' }));
    expect(screen.getByLabelText('Customer Whatsapp')).toHaveValue('mobile');
    await user.selectOptions(screen.getByLabelText('Customer Whatsapp'), '');
    expect(onChange).toHaveBeenLastCalledWith([{ ...tool, customer_params: {} }]);
    await user.selectOptions(screen.getByLabelText('Customer ID'), 'order');
    expect(onChange).toHaveBeenLastCalledWith([{ ...tool, customer_params: { mobile: 'phone', order: 'identifier' } }]);
  });
});
